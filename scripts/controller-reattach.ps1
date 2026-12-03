# If the GNS3 VM finished booting after gns3server.exe started, the controller gives up on it and
# never registers compute "vm".
$ErrorActionPreference = 'Continue'
. D:\plutus\scripts\gns3-api.ps1
$server = 'C:\Program Files\GNS3\gns3server.exe'

function Has-VmCompute {
    try { foreach ($c in (G3-Get '/v2/computes')) { if ($c.compute_id -ne 'local' -and $c.connected) { return $true } } } catch {}
    return $false
}

if (Has-VmCompute) { Write-Host 'controller already sees the GNS3 VM'; exit 0 }

Write-Host 'waiting for the GNS3 VM server to answer...'
$vmUp = $false
for ($i = 0; $i -lt 36; $i++) {
    try { Invoke-WebRequest 'http://192.168.31.128/v2/version' -UseBasicParsing -TimeoutSec 5 | Out-Null; $vmUp = $true; break } catch { Start-Sleep 5 }
}
if (-not $vmUp) { Write-Host 'GNS3 VM server never answered'; exit 1 }

Write-Host 'restarting the controller so it attaches to the VM'
Get-Process gns3server -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 3
Start-Process -FilePath $server -WindowStyle Hidden

for ($i = 0; $i -lt 36; $i++) {
    Start-Sleep 5
    if (Has-VmCompute) { Write-Host 'compute "vm" connected'; exit 0 }
}
Write-Host 'controller restarted but the VM compute still is not connected'
exit 1
