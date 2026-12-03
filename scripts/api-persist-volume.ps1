# Keeps /opt/plutus-api on a persistent volume, so the API code survives a node restart
# (GNS3 recreates Docker nodes from their image on every start).

. D:\plutus\scripts\gns3-api.ps1
$ErrorActionPreference = 'Stop'

$P    = '4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'
$node = G3-Node $P 'api-01'
if (-not $node) { throw 'api-01 not found' }

# /data/storage is here for the same reason: uploaded avatars are written by routes/storage.js and
# would otherwise vanish with the container, leaving every profiles.avatar_url pointing at a 404.
$want = @('/opt/plutus-api', '/data/storage')
$have = @($node.properties.extra_volumes)

Write-Host ("api-01 current extra_volumes: " + $(if ($have.Count) { $have -join ', ' } else { '(none)' }))

if (($have -join ',') -eq ($want -join ',')) {
    Write-Host 'already set, nothing to do'
    exit 0
}

if ($node.status -eq 'started') {
    Write-Host 'stopping api-01...'
    G3-Post "/v2/projects/$P/nodes/$($node.node_id)/stop" @{} | Out-Null
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 2
        $n = G3-Node $P 'api-01'
        if ($n.status -ne 'started') { break }
    }
    Write-Host ("  status now: " + (G3-Node $P 'api-01').status)
}

Write-Host 'setting extra_volumes = /opt/plutus-api'
$body = @{ properties = @{ extra_volumes = $want } }
G3-Invoke -Path "/v2/projects/$P/nodes/$($node.node_id)" -Method PUT -Body $body | Out-Null

$after = G3-Node $P 'api-01'
Write-Host ("  now: " + (@($after.properties.extra_volumes) -join ', '))

Write-Host 'starting api-01...'
G3-Post "/v2/projects/$P/nodes/$($after.node_id)/start" @{} | Out-Null
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 2
    $n = G3-Node $P 'api-01'
    if ($n.status -eq 'started') { break }
}
Write-Host ("  status: " + (G3-Node $P 'api-01').status)
Write-Host ''
Write-Host 'NOTE: the container was recreated, so it is empty again.'
Write-Host 'Run scripts\vm\provision-api.sh next - from now on it should stick.'
