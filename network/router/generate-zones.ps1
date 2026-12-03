# Generates R1's zone firewall (VyOS) into zone-firewall.conf.
# Every zone pair gets its own rule set with default drop and logging; rule 1 in each drops
# addresses on the BLOCKLIST group used by the responder.

$ErrorActionPreference = 'Stop'
$WEB = '10.20.10.10'; $API = '10.20.20.20'; $DB = '10.20.30.30'
$MON = '10.20.40.10'     # Mon-01, reserved for (syslog/SNMP traps, SOC page)

$zones = [ordered]@{ DMZ = 'eth1.10'; APP = 'eth1.20'; DATA = 'eth1.30'; MGMT = 'eth1.40'; WAN = 'eth0'; LOCAL = $null }

# Permits: from, to, list of rule hashtables. Anything not listed is dropped.
$permits = @{
  'DMZ-TO-APP'   = @(@{ d='web-01 -> api-01, HTTP + WebSocket'; p='tcp'; s=$WEB; a=$API; port='3000' })
  'APP-TO-DATA'  = @(@{ d='api-01 -> db-01, Postgres only';     p='tcp'; s=$API; a=$DB;  port='5432' })
  'WAN-TO-DMZ'   = @(@{ d='internet (via FW1) -> web-01 only';  p='tcp';          a=$WEB; port='80,443' })
  'APP-TO-MGMT'  = @(@{ d='api-01 -> mon-01 SOC feed';          p='tcp'; s=$API; a=$MON; port='8080' })
}
foreach ($t in 'DMZ','APP','DATA') {
  $permits["MGMT-TO-$t"] = @(
    @{ d='admin SSH from management';  p='tcp';  port='22' },
    @{ d='SNMP polling from mon-01';   p='udp';  s=$MON; port='161' },
    @{ d='ping from management';       p='icmp' })
  $key = "$t-TO-MGMT"
  $permits[$key] = @($permits[$key]) + @(
    @{ d='syslog inward to mon-01';    p='udp';  a=$MON; port='514' },
    @{ d='SNMP traps inward to mon-01'; p='udp'; a=$MON; port='162' }) | Where-Object { $_ }
}
# The responder on mon-01 calls the app's containment endpoint.
$permits['MGMT-TO-APP'] += @(@{ d='responder -> app /internal/contain'; p='tcp'; s=$MON; a=$API; port='3000' })
# The lab's browser path: the GNS3 VM (10.20.40.5, MGMT) forwards the Windows host's
# localhost:8080 to web-01:80.
$permits['MGMT-TO-DMZ'] += @(@{ d='lab browser tunnel -> web-01 HTTP (out of band)'; p='tcp'; s='10.20.40.5'; a=$WEB; port='80' })
# The analyst's tunnel has its own source (open-soc-tunnel.bat).
$permits['MGMT-TO-DMZ'] += @(@{ d='analyst tunnel -> web-01 HTTP (out of band)'; p='tcp'; s='10.20.40.6'; a=$WEB; port='80' })
# Same out-of-band idea for administering FW1: the GNS3 VM reaches FW1's web GUI at 10.20.0.1:443
# (on the transit link, WAN zone) so the firewall can be configured.
$permits['MGMT-TO-WAN'] = @(@{ d='FW1 admin GUI tunnel -> FW1 HTTPS (out of band)'; p='tcp'; s='10.20.40.5'; a='10.20.0.1'; port='443' })
# Outsiders are blocked at FW1, so the responder on mon-01 drives FW1's API (alias-only API user),
# and FW1 sends its packet-filter log to mon-01, because an outsider's dropped scan never reaches
# R1's mirror port.
$permits['MGMT-TO-WAN'] += @(@{ d='responder -> FW1 API, mon-01 only'; p='tcp'; s=$MON; a='10.20.0.1'; port='443' })
$permits['WAN-TO-MGMT'] = @(@{ d='FW1 filterlog -> mon-01 syslog'; p='udp'; s='10.20.0.1'; a=$MON; port='514' })
# FW1's WAN is the simulated internet, so it takes its time from mon-01.
$permits['WAN-TO-MGMT'] += @(@{ d='FW1 NTP -> mon-01 time server'; p='udp'; s='10.20.0.1'; a=$MON; port='123' })

# Traffic TO the router itself: ping from anywhere, SSH only from MGMT.
foreach ($z in 'DMZ','APP','DATA','MGMT','WAN') {
  $permits["$z-TO-LOCAL"] = @(@{ d='ping the gateway'; p='icmp' })
}
$permits['MGMT-TO-LOCAL'] += @(@{ d='router SSH from management only'; p='tcp'; port='22' })
# The responder on mon-01 drives R1's HTTPS API (rule 30). mon-01 only.
$permits['MGMT-TO-LOCAL'] += @(@{ d='responder API, mon-01 only'; p='tcp'; s=$MON; port='443' })

$out = New-Object System.Collections.Generic.List[string]
$out.Add('configure')
$out.Add('set firewall global-options state-policy established action accept')
$out.Add('set firewall global-options state-policy related action accept')
$out.Add('set firewall global-options state-policy invalid action drop')
# The responder's blocklist.
$out.Add("set firewall group address-group BLOCKLIST description 'responder - entries expire, reconciled every 60 s'")
$out.Add('set firewall group address-group BLOCKLIST address 192.0.2.1')

foreach ($from in $zones.Keys) {
  foreach ($to in $zones.Keys) {
    if ($from -eq $to) { continue }
    $name = "$from-TO-$to"
    # The router's own outbound traffic (NTP, pings it sends) is allowed.
    $def = if ($from -eq 'LOCAL') { 'accept' } else { 'drop' }
    $out.Add("set firewall ipv4 name $name default-action $def")
    if ($def -eq 'drop') { $out.Add("set firewall ipv4 name $name default-log") }
    # Rule 1 drops anything from a blocklisted source, before any permit.
    if ($from -ne 'LOCAL') {
      $out.Add("set firewall ipv4 name $name rule 1 action drop")
      $out.Add("set firewall ipv4 name $name rule 1 description 'responder blocklist'")
      $out.Add("set firewall ipv4 name $name rule 1 source group address-group BLOCKLIST")
      $out.Add("set firewall ipv4 name $name rule 1 log")
    }
    $n = 10
    foreach ($r in @($permits[$name] | Where-Object { $_ })) {
      $base = "set firewall ipv4 name $name rule $n"
      $out.Add("$base action accept")
      $out.Add("$base description '$($r.d)'")
      $out.Add("$base protocol $($r.p)")
      if ($r.s)    { $out.Add("$base source address $($r.s)") }
      if ($r.a)    { $out.Add("$base destination address $($r.a)") }
      if ($r.port) { $out.Add("$base destination port $($r.port)") }
      $n += 10
    }
  }
}
foreach ($z in $zones.Keys) {
  if ($zones[$z]) { $out.Add("set firewall zone $z member interface $($zones[$z])") }
  else            { $out.Add("set firewall zone $z local-zone") }
  $out.Add("set firewall zone $z default-action drop")
  foreach ($from in $zones.Keys) {
    if ($from -ne $z) { $out.Add("set firewall zone $z from $from firewall name $from-TO-$z") }
  }
}
# Hardening: SSH on R1 listens on the MGMT address only.
$out.Add("set service ssh listen-address 10.20.40.1")
$out.Add("set service ssh port 22")
# R1's HTTPS API, MGMT address only (and MGMT-TO-LOCAL rule 30 lets only mon-01 reach it).
$out.Add("set service https listen-address 10.20.40.1")
$out.Add("set service https api rest")

$path = Join-Path $PSScriptRoot 'zone-firewall.conf'
[IO.File]::WriteAllLines($path, $out)
"wrote $path ($($out.Count) lines)"
