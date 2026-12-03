. D:\plutus\scripts\gns3-api.ps1
$ErrorActionPreference = 'Stop'
$P = '4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'

$nodes = G3-Get "/v2/projects/$P/nodes"
foreach ($n in ($nodes | Sort-Object name)) {
    Write-Host ("  " + $n.name.PadRight(12) + $n.status.PadRight(10) +
                "type=" + $n.node_type.PadRight(8) +
                "console=" + $n.console + " on " + $n.console_host +
                "  " + $n.console_type)
}
