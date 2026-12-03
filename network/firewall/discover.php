<?php
// Read-only: print what FW1 currently has, so the apply script is written
// against facts rather than assumptions. Never prints users or keys.
require_once('/usr/local/opnsense/mvc/script/load_phalcon.php');
use OPNsense\Core\Config;

$c = Config::getInstance()->object();
echo "version: " . trim(shell_exec('opnsense-version')) . "\n";
foreach ($c->interfaces->children() as $k => $i) {
    printf("iface %-6s if=%-5s ip=%s/%s bogons=%s priv=%s descr=%s\n", $k, $i->if, $i->ipaddr, $i->subnet,
        isset($i->blockbogons) ? (string)$i->blockbogons : '-', isset($i->blockpriv) ? (string)$i->blockpriv : '-', $i->descr);
}
echo "dhcpd(isc) lan enable: " . (isset($c->dhcpd->lan->enable) ? (string)$c->dhcpd->lan->enable : '-') . "\n";
echo "dnsmasq enable: " . (isset($c->dnsmasq->enable) ? (string)$c->dnsmasq->enable : '-') .
     "  dhcp ranges: " . (isset($c->dnsmasq->dhcp_ranges) ? count($c->dnsmasq->dhcp_ranges) : 0) . "\n";
echo "kea dhcp4 enabled: " . (isset($c->OPNsense->Kea->dhcp4->general->enabled) ? (string)$c->OPNsense->Kea->dhcp4->general->enabled : '-') . "\n";
foreach (['OPNsense\\Routing\\Gateways', 'OPNsense\\Routes\\Route', 'OPNsense\\Firewall\\Filter'] as $cls) {
    echo $cls . ': ' . (class_exists($cls) ? 'present' : 'MISSING') . "\n";
}
$gw = new OPNsense\Routing\Gateways();
foreach ($gw->gateway_item->iterateItems() as $u => $g) { echo "gateway $g->name if=$g->interface gw=$g->gateway\n"; }
$rt = new OPNsense\Routes\Route();
foreach ($rt->route->iterateItems() as $u => $r) { echo "route $r->network via $r->gateway disabled=$r->disabled\n"; }
$f = new OPNsense\Firewall\Filter();
$n = 0; foreach ($f->rules->rule->iterateItems() as $u => $r) { $n++; echo "mvc-rule $r->sequence $r->action $r->interface $r->source_net -> $r->destination_net:$r->destination_port $r->description\n"; }
echo "mvc rules: $n\n";
$legacy = isset($c->filter->rule) ? count($c->filter->rule) : 0;
echo "legacy filter rules: $legacy\n";
foreach ($c->filter->rule as $r) { echo "  legacy: " . $r->type . ' ' . $r->interface . ' ' . $r->descr . "\n"; }
// field names of the filter rule model, to build rules that validate
$proto = $f->rules->rule->Add();
echo "rule fields: " . implode(',', array_keys($proto->getNodes())) . "\n";
echo "protocol options: " . implode(',', array_keys($proto->protocol->getNodeData())) . "\n";
// Add() above is only in memory: nothing is saved by this script.
