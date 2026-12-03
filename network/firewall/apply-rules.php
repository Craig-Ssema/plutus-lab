<?php
// FW1 (OPNsense) edge policy as code.
//   php apply-rules.php --dry-run   show the plan
//   php apply-rules.php             apply it (OPNsense keeps a backup of the old config)
// Rules it manages are tagged "P4:" and recreated on each run.

require_once('/usr/local/opnsense/mvc/script/load_phalcon.php');
use OPNsense\Core\Config;

$dry = in_array('--dry-run', $argv);
$TAG = 'P4:';
$cfg = Config::getInstance()->object();

// ---- 0. LAN: the /30 transit link to R1 eth0, no DHCP on it --------------
// A fresh nano image comes up as 192.168.1.1/24 with dnsmasq handing out leases.
$lan = $cfg->interfaces->lan;
$lan->ipaddr = '10.20.0.1';
$lan->subnet = '30';
if (isset($cfg->dnsmasq->enable)) { $cfg->dnsmasq->enable = '0'; }
echo "LAN  " . $lan->if . " -> 10.20.0.1/30, dnsmasq (DHCP) off\n";

// ---- 1. WAN: the simulated internet (TEST-NET-3), no upstream gateway ----
$wan = $cfg->interfaces->wan;
$wan->ipaddr = '203.0.113.1';
$wan->subnet = '24';
// 203.0.113.0/24 is on the bogon list (reserved for documentation), so the bogon filter would drop
// every packet ext-01 sends.
unset($wan->blockbogons);
$wan->blockpriv = '1';
unset($wan->gateway);
echo "WAN  " . $wan->if . " -> 203.0.113.1/24, bogons off, private blocked\n";

// ---- 2. gateway + route: everything internal is behind R1 ----------------
// Two passes.
$gw = new OPNsense\Routing\Gateways();
$g = null;
foreach ($gw->gateway_item->iterateItems() as $u => $x) {
    if ((string)$x->name === 'R1_TRANSIT') { $g = $x; }
}
$gwSaved = ($g !== null);
if (!$gwSaved) { $g = $gw->gateway_item->Add(); }
$want = ['name' => 'R1_TRANSIT', 'interface' => 'lan', 'ipprotocol' => 'inet',
         'gateway' => '10.20.0.2', 'descr' => "$TAG R1 eth0, next hop for 10.20.0.0/16",
         'defaultgw' => '0', 'monitor_disable' => '1'];
$fields = array_keys($g->getNodes());
foreach ($want as $k => $v) { if (in_array($k, $fields)) { $g->$k = $v; } else { echo "  (gateway model has no field '$k' - skipped)\n"; } }

$rt = new OPNsense\Routes\Route();
foreach ($rt->route->iterateItems() as $u => $r) {
    if (strpos((string)$r->descr, $TAG) === 0) { $rt->route->del($u); }
}
if ($gwSaved) {
    $r = $rt->route->Add();
    $r->network = '10.20.0.0/16'; $r->gateway = 'R1_TRANSIT'; $r->disabled = '0';
    $r->descr = "$TAG internal space via R1";
    echo "ROUTE 10.20.0.0/16 via R1_TRANSIT (10.20.0.2)\n";
} else {
    echo "ROUTE deferred to the second pass (gateway R1_TRANSIT is new)\n";
}

// ---- 3. filter rules: the north-south half of the policy matrix ----------
// Rules are quick (first match wins) and evaluated in sequence order.
$rules = [
  // seq, action, iface, proto, source, dest, dport, description
  [10,  'pass',  'wan', 'TCP', 'any',            '10.20.10.10', '443', 'internet -> web-01 HTTPS (the ONLY inbound permit)'],
  [90,  'block', 'wan', 'any', 'any',            'any',         '',    'internet -> anything else (default deny, logged)'],
  [100, 'pass',  'lan', 'UDP', '10.20.30.0/24',  'any',         '53',  'DATA -> DNS (exfil exception 1 of 2, per matrix)'],
  [101, 'pass',  'lan', 'UDP', '10.20.30.0/24',  'any',         '123', 'DATA -> NTP (exfil exception 2 of 2, per matrix)'],
  [110, 'block', 'lan', 'any', '10.20.30.0/24',  'any',         '',    'DATA -> internet: NO EXFIL PATH (logged)'],
  [120, 'pass',  'lan', 'TCP', '10.20.20.0/24',  'any',         '443', 'APP -> internet HTTPS (market data, per matrix)'],
  [121, 'pass',  'lan', 'UDP', '10.20.20.0/24',  'any',         '53',  'APP -> DNS'],
  [130, 'block', 'lan', 'any', '10.20.20.0/24',  'any',         '',    'APP -> internet, anything else (logged)'],
  [140, 'block', 'lan', 'any', '10.20.10.0/24',  'any',         '',    'DMZ -> internet: no outbound from the DMZ (logged)'],
  [150, 'block', 'lan', 'any', '10.20.40.0/24',  'any',         '',    'MGMT -> internet (logged)'],
];
$f = new OPNsense\Firewall\Filter();
foreach ($f->rules->rule->iterateItems() as $u => $x) {
    if (strpos((string)$x->description, $TAG) === 0) { $f->rules->rule->del($u); }
}
foreach ($rules as [$seq, $act, $if, $proto, $src, $dst, $dport, $desc]) {
    $x = $f->rules->rule->Add();
    $set = ['enabled' => '1', 'sequence' => (string)$seq, 'action' => $act, 'quick' => '1',
            'interface' => $if, 'direction' => 'in', 'ipprotocol' => 'inet', 'protocol' => $proto,
            'source_net' => $src, 'destination_net' => $dst, 'log' => '1',
            'description' => "$TAG $desc"];
    if ($dport !== '') { $set['destination_port'] = $dport; }
    foreach ($set as $k => $v) { $x->$k = $v; }
    printf("RULE %3d %-5s %-3s %-4s %-15s -> %-12s %-4s %s\n", $seq, $act, $if, $proto, $src, $dst, $dport, $desc);
}

// ---- 4. validate everything, save only if clean --------------------------
$bad = 0;
foreach (['gateways' => $gw, 'routes' => $rt, 'filter' => $f] as $name => $m) {
    foreach ($m->performValidation() as $msg) { $bad++; echo "INVALID $name: " . $msg->getField() . ' - ' . $msg->getMessage() . "\n"; }
}
if ($bad) { echo "RESULT: $bad validation error(s) - nothing saved\n"; exit(1); }
if ($dry) { echo "RESULT: dry run OK - nothing saved\n"; exit(0); }
$gw->serializeToConfig(); $rt->serializeToConfig(); $f->serializeToConfig();
Config::getInstance()->save();
echo "RESULT: saved\n";
