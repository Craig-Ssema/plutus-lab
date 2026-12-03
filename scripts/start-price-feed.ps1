# Starts the price feed on the GNS3 VM, or confirms it's already running.
# The app servers have no internet access, so this is what keeps prices current.

$T = 'D:\plutus\scripts'
function Run($cmd) { & cmd /c $cmd 2>&1 | ForEach-Object { "$_" } }

# Finnhub key for stocks (optional - crypto is keyless). /tmp on the VM is
# wiped on reboot, so it is re-pushed every time. Never printed.
& powershell -ExecutionPolicy Bypass -File "$T\push-finnhub-key.ps1" | Select-Object -First 1 | ForEach-Object { Write-Host "  $_" }

Run "`"$T\gns3vm-push.bat`" `"$T\vm\price-feeder.sh`" /tmp/price-feeder.sh" | Out-Null

# Chart candles.
Run "`"$T\gns3vm-push.bat`" `"$T\vm\candles-backfill.sh`" /tmp/" | Out-Null
# Runs in the foreground so the charts are complete before the feed starts.
Write-Host '  chart candles: backfilling whatever period the lab was off (1-2 min)...'
$bf = Run "`"$T\gns3vm-run.bat`" `"$T\vm\candles-backfill.sh`""
$rows = ($bf | Select-String 'rows to upsert: (\d+)' | Select-Object -Last 1)
if ($rows) { Write-Host "  chart candles: $($rows.Matches[0].Groups[1].Value) candles upserted" }
else { Write-Host '  chart candles: BACKFILL DID NOT REPORT - charts may have gaps'; $bf | Select-Object -Last 5 | ForEach-Object { Write-Host "    $_" } }
$out = Run "`"$T\gns3vm-run.bat`" `"$T\vm\price-feeder-start.sh`""
$out | ForEach-Object { Write-Host "  $_" }
if (-not ($out -match 'feeder (started|already running)')) { throw 'price feeder did NOT start - see output above' }
