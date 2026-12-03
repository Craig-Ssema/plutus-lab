# Push the already-built front end (app\web\dist) to web-01.
$T = 'D:\plutus\scripts'
function Run($cmd) { & cmd /c $cmd 2>&1 | Where-Object { $_ -notmatch 'ETA:' -and "$_".Trim() } | ForEach-Object { Write-Host $_ } }
if (-not (Test-Path 'D:\plutus\app\web\dist\index.html')) { Write-Host 'no dist - build first'; exit 1 }
Run "`"$T\gns3vm-run.bat`" `"$T\vm\prep-ui.sh`""
Run "`"$T\gns3vm-push.bat`" `"D:\plutus\app\web\dist\*`" /tmp/ui/"
Run "`"$T\gns3vm-push.bat`" `"D:\plutus\app\web\nginx.conf`" /tmp/"
Run "`"$T\gns3vm-push.bat`" `"$T\vm\web01-egress.sh`" /tmp/"   # egress allow-list, applied by deploy-ui.sh
Run "`"$T\gns3vm-run.bat`" `"$T\vm\deploy-ui.sh`""
Write-Host 'UI DEPLOY DONE'
