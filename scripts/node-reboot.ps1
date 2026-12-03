# Stop and start one GNS3 node by name.  Usage: node-reboot.ps1 SW1
param([Parameter(Mandatory)][string]$Name)
. D:\plutus\scripts\gns3-api.ps1
$P = '4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'
$n = $null
foreach ($x in (G3-Get "/v2/projects/$P/nodes")) { if ($x.name -eq $Name) { $n = $x } }
if (-not $n) { Write-Host "no node $Name"; exit 1 }
G3-Post "/v2/projects/$P/nodes/$($n.node_id)/stop" $null 120 | Out-Null
Start-Sleep 5
G3-Post "/v2/projects/$P/nodes/$($n.node_id)/start" $null 300 | Out-Null
$n = G3-Get "/v2/projects/$P/nodes/$($n.node_id)"
Write-Host "$Name -> $($n.status)"
