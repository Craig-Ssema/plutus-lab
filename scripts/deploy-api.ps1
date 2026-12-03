# One command: push the API source, lay it out, restart, smoke test. powershell -ExecutionPolicy
# Bypass -File D:\plutus\scripts\deploy-api.ps1 powershell... deploy-api.ps1 -SkipSmoke
# powershell... deploy-api.ps1.

param([switch]$SkipSmoke, [switch]$SmokeOnly)

$ErrorActionPreference = 'Stop'
$T = 'D:\plutus\scripts'

function Step($label, $cmd) {
    Write-Host ''
    Write-Host ("### " + $label)
    Write-Host ('-' * 70)
    & cmd /c $cmd 2>&1 | ForEach-Object { Write-Host $_ }
}

# Syntax first. A parse error found here costs 2 seconds; found after the
# push it costs a restart and a confusing empty log.
Write-Host '### syntax'
foreach ($f in @('src\server.js','src\routes\social.js','src\routes\storage.js','src\lib\scope.js','src\lib\config.js','src\lib\orders.js','src\lib\washtrade.js')) {
    Push-Location 'D:\plutus\app\api'
    $out = & node --check $f 2>&1
    Pop-Location
    if ($LASTEXITCODE -ne 0) { Write-Host ("  FAIL " + $f); $out | ForEach-Object { Write-Host ("    " + $_) }; exit 1 }
    Write-Host ("  OK   " + $f)
}

if (-not $SmokeOnly) {
Step 'clear staging'  "`"$T\gns3vm-run.bat`" `"$T\vm\prep-api-src.sh`""
Step 'push src'       "`"$T\gns3vm-push.bat`" `"D:\plutus\app\api\src`" /tmp/api/"
Step 'push manifest'  "`"$T\gns3vm-push.bat`" `"D:\plutus\app\api\package.json`" /tmp/api/"
Step 'provision'      "`"$T\gns3vm-run.bat`" `"$T\vm\provision-api.sh`""
Step 'restart'        "`"$T\gns3vm-run.bat`" `"$T\vm\restart-api.local.sh`""
}

if (-not $SkipSmoke -and (Test-Path "$T\vm\api-smoke.local.sh")) {
    # Seed password -> temp file -> /tmp/smoke-pw on the VM; the smoke script reads and deletes it.
    . "$T\lab-secrets.local.ps1"
    $pw = Join-Path $env:TEMP 'smoke-pw.txt'
    [IO.File]::WriteAllText($pw, $script:SEED_USER_PASSWORD)
    try { & cmd /c "`"$T\gns3vm-push.bat`" `"$pw`" /tmp/smoke-pw" | Out-Null }
    finally { Remove-Item $pw -Force -ErrorAction SilentlyContinue }
    Step 'smoke test' "`"$T\gns3vm-run.bat`" `"$T\vm\api-smoke.local.sh`""
}
