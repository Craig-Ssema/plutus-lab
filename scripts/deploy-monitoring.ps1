# Push the correlator to mon-01 and start it (re-run after any lab start).
# Powershell -ExecutionPolicy Bypass -File scripts\deploy-monitoring.ps1
$T = 'D:\plutus\scripts'
function Run($cmd) { & cmd /c $cmd 2>&1 | Where-Object { "$_".Trim() } | ForEach-Object { "$_" } }
$sh = Join-Path $env:TEMP 'mon-stage.sh'
'rm -rf /tmp/mon && mkdir -p /tmp/mon && echo STAGED-DIR-OK' | Set-Content $sh -Encoding ASCII -NoNewline
$out = Run "`"$T\gns3vm-run.bat`" `"$sh`""; Remove-Item $sh
if (-not ($out -match 'STAGED-DIR-OK')) { $out; throw 'could not reach the GNS3 VM' }
Run "`"$T\gns3vm-push.bat`" `"$T\..\monitoring\correlator.py`" /tmp/mon/" | Out-Null
Run "`"$T\gns3vm-push.bat`" `"$T\..\monitoring\plutus.rules`" /tmp/mon/" | Out-Null
Run "`"$T\gns3vm-push.bat`" `"$T\..\monitoring\responder.py`" /tmp/mon/" | Out-Null
Run "`"$T\gns3vm-push.bat`" `"$T\..\monitoring\timeserver.py`" /tmp/mon/" | Out-Null
$out = Run "`"$T\gns3vm-run.bat`" `"$T\vm\deploy-monitoring.sh`""
$out | ForEach-Object { Write-Host $_ }
# gns3vm-run.bat always exits 0, so success is the marker, not the exit code.
if (-not ($out -match 'MON-DEPLOY-DONE') -or ($out -match 'NOT RUNNING|NOTHING STAGED|NOT listening')) {
  throw 'mon-01 deploy FAILED - see output above'
}
Write-Host 'correlator up on mon-01 - status page http://10.20.40.10:8080/'

# Not monitoring, but the other VM-side service that must run after every lab
# start, and forgetting it froze prices for a week. See start-price-feed.ps1.
Write-Host '=== price feeder ==='
& "$PSScriptRoot\start-price-feed.ps1"

# The SOC page's exchange-latency panel (runs on the VM - the only place with internet).
Write-Host '=== exchange latency probe ==='
Run "`"$T\gns3vm-push.bat`" `"$T\vm\exchange-latency.py`" /tmp/exchange-latency.py" | Out-Null
Run "`"$T\gns3vm-run.bat`" `"$T\vm\exchange-latency-start.sh`"" | ForEach-Object { Write-Host $_ }
