. D:\plutus\scripts\gns3-api.ps1
$ErrorActionPreference = 'Continue'
$P = '4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'

# A node start returning 404 means the COMPUTE (the GNS3 VM) has no record of that node, even
# though the controller still lists it as started.

Write-Host 'closing project...'
try { G3-Invoke -Path "/v2/projects/$P/close" -Method POST -Body @{} | Out-Null }
catch { Write-Host ("  close said: " + $_.Exception.Message) }
Start-Sleep -Seconds 8

Write-Host 'opening project...'
# Open answered 409 Conflict (the close was still finishing), the project stayed CLOSED, and every
# later node call got 403.
for ($try = 1; $try -le 6; $try++) {
    try { G3-Invoke -Path "/v2/projects/$P/open" -Method POST -Body @{} | Out-Null }
    catch { Write-Host ("  open said: " + $_.Exception.Message) }
    Start-Sleep -Seconds 8
    $st = (G3-Get '/v2/projects' | Where-Object { $_.project_id -eq $P }).status
    if ($st -eq 'opened') { Write-Host '  project opened'; break }
    Write-Host "  project is '$st' - trying again ($try/6)"
}

$nodes = G3-Get "/v2/projects/$P/nodes"
Write-Host ''
Write-Host 'after reopen:'
foreach ($n in ($nodes | Sort-Object name)) {
    Write-Host ("  " + $n.name.PadRight(12) + $n.status)
}

Write-Host ''
Write-Host 'starting nodes: the switch alone first, then the rest...'
# SW1 (vEOS) hung at "Completing EOS initialization" on every cold start where it booted alongside
# R1 and FW1 - three QEMU guests on two vCPUs.
$sw1 = G3-Node $P 'SW1'
if ($sw1 -and $sw1.status -ne 'started') {
    try { G3-Invoke -Path "/v2/projects/$P/nodes/$($sw1.node_id)/start" -Method POST -Body @{} | Out-Null
          Write-Host '  started SW1 - waiting for it to finish booting (up to 8 minutes)...' }
    catch { Write-Host ("  FAILED SW1: " + $_.Exception.Message) }
    $w = & cmd /c "`"D:\plutus\scripts\gns3vm-run.bat`" `"D:\plutus\scripts\vm\wait-sw1.sh`"" 2>&1
    Write-Host ("  " + (($w | Select-String 'SW1') -join ' '))
}
foreach ($name in @('R1','FW1','db-01','api-01','web-01','kali-01','ext-01','mon-01')) {
    $n = G3-Node $P $name
    if (-not $n) { continue }
    if ($n.status -eq 'started') { Write-Host ("  " + $name + " already started"); continue }
    try {
        G3-Invoke -Path "/v2/projects/$P/nodes/$($n.node_id)/start" -Method POST -Body @{} | Out-Null
        Write-Host ("  started " + $name)
    } catch {
        Write-Host ("  FAILED " + $name + ": " + $_.Exception.Message)
    }
    Start-Sleep -Seconds 2
}
