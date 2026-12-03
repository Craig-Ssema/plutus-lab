# Adds a management route from the GNS3 VM into the lab (via VLAN 40), so the browser
# tunnels can reach web-01. Not persistent on purpose; start-lab.ps1 adds it each time.

. "$PSScriptRoot\gns3.ps1"
$proj = (Get-Content D:\plutus-lab-vms\project_id.txt).Trim()

function NodeByName([string]$want) {
  foreach ($n in (G3-Get "/projects/$proj/nodes")) { if ($n.name -eq $want) { return $n } }
  return $null
}

$existing = NodeByName "mgmt-bridge"
if ($existing) {
  Write-Host "  mgmt-bridge already exists"
} else {
  $cloud = G3-Post "/projects/$proj/nodes" @{
    name = "mgmt-bridge"; node_type = "cloud"; compute_id = $script:GNS3_COMPUTE
    x = 480; y = -260
    properties = @{ ports_mapping = @(
      @{ name = "virbr0"; type = "ethernet"; interface = "virbr0"; port_number = 0 }) }
  } 180
  Write-Host "  created mgmt-bridge on virbr0"
  $existing = $cloud
}

$sw1 = NodeByName "SW1"
$linked = $false
foreach ($l in (G3-Get "/projects/$proj/links")) {
  foreach ($e in $l.nodes) { if ($e.node_id -eq $existing.node_id) { $linked = $true } }
}
if ($linked) {
  Write-Host "  already cabled"
} else {
  G3-Post "/projects/$proj/links" @{ nodes = @(
    @{ node_id = [string]$existing.node_id; adapter_number = 0; port_number = 0 },
    @{ node_id = [string]$sw1.node_id;      adapter_number = 6; port_number = 0 }) } | Out-Null
  Write-Host "  cabled mgmt-bridge <-> SW1 Et6 (VLAN 40 MGMT)"
}

if ($existing.status -ne "started") {
  G3-Post "/projects/$proj/nodes/$($existing.node_id)/start" $null 120 | Out-Null
  Write-Host "  started"
}
Write-Host ""
Write-Host "Next: port-security must come OFF Et6."
