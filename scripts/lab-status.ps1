. D:\plutus\scripts\gns3-api.ps1
$ErrorActionPreference = 'Stop'

try {
    $v = G3-Get '/v2/version'
    Write-Host ("controller UP, GNS3 " + $v.version + " (authenticated)")
} catch {
    Write-Host ("controller call FAILED: " + $_.Exception.Message)
    exit 1
}

$proj = G3-Project 'plutus-lab'
if (-not $proj) {
    Write-Host 'project "plutus-lab" not found. Projects present:'
    foreach ($p in (G3-Get '/v2/projects')) { Write-Host ("  " + $p.name + "  (" + $p.status + ")") }
    exit 1
}
Write-Host ("project: " + $proj.name + "  status=" + $proj.status)
Write-Host ("project_id: " + $proj.project_id)

if ($proj.status -ne 'opened') {
    Write-Host 'opening project...'
    G3-Post ("/v2/projects/" + $proj.project_id + "/open") @{} | Out-Null
    Start-Sleep -Seconds 3
}

Write-Host ''
Write-Host '=== nodes ==='
$nodes = G3-Get ("/v2/projects/" + $proj.project_id + "/nodes")
foreach ($n in ($nodes | Sort-Object name)) {
    Write-Host ("  " + $n.name.PadRight(12) + $n.status.PadRight(10) + $n.node_type)
}
