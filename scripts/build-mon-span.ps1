# Gives mon-01 a second adapter cabled to R1 eth2, which receives the mirrored traffic.

. "$PSScriptRoot\gns3.ps1"
$ErrorActionPreference = 'Stop'
$proj = (Get-Content D:\plutus-lab-vms\project_id.txt).Trim()
function Nodes { $h = @{}; foreach ($n in (G3-Get "/projects/$proj/nodes")) { $h[$n.name] = $n }; $h }
$nodes = Nodes
$mon = $nodes['mon-01']; $r1 = $nodes['R1']
$id = [string]$mon.node_id

if ([int]$mon.properties.adapters -lt 2) {
  G3-Post "/projects/$proj/nodes/$id/stop" $null 180 | Out-Null
  Write-Host '  mon-01 stopped'
  G3-Put "/projects/$proj/nodes/$id" @{ properties = @{ adapters = 2 } } | Out-Null
  Write-Host '  mon-01 adapters = 2'
} else { Write-Host '  mon-01 already has 2 adapters' }

$have = $false
foreach ($l in (G3-Get "/projects/$proj/links")) {
  $a = $l.nodes | Where-Object { $_.node_id -eq $id -and [int]$_.adapter_number -eq 1 }
  $b = $l.nodes | Where-Object { $_.node_id -eq $r1.node_id -and [int]$_.adapter_number -eq 2 }
  if ($a -and $b) { $have = $true }
  elseif ($a -or $b) { throw "mon-01 eth1 or R1 eth2 is already cabled elsewhere (link $($l.link_id)) - not touching it" }
}
if (-not $have) {
  G3-Post "/projects/$proj/links" @{ nodes = @(
    @{ node_id = $id; adapter_number = 1; port_number = 0 },
    @{ node_id = [string]$r1.node_id; adapter_number = 2; port_number = 0 }) } | Out-Null
  Write-Host '  cabled mon-01 eth1 <-> R1 eth2 (SPAN sink)'
} else { Write-Host '  mon-01 eth1 <-> R1 eth2 already cabled' }

if ((Nodes)['mon-01'].status -ne 'started') {
  G3-Post "/projects/$proj/nodes/$id/start" $null 180 | Out-Null
  Write-Host '  mon-01 started'
}
Write-Host 'SPAN-CABLE-OK'
