# Starts the whole lab from any state, including after an unclean shutdown:
# VM and GNS3, Docker health, node registration, API, management route and website.
#   powershell -ExecutionPolicy Bypass -File D:\plutus\scripts\start-lab.ps1

$ErrorActionPreference = 'Continue'
$T = 'D:\plutus\scripts'
$P = '4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'

# Always record a run to a log, so a failure can be diagnosed afterwards
# instead of scrolling a console window. Transcript survives an `exit`.
try { Start-Transcript -Path "$T\last-labup.log" -Force | Out-Null } catch { }

function Say($m) { Write-Host ''; Write-Host ("=== " + $m); Write-Host ('-' * 64) }
function Run($cmd) { & cmd /c $cmd 2>&1 | ForEach-Object { Write-Host $_ } }

# --- 1. VM and controller --------------------------------------------------
Say '1/6  VM and GNS3 controller'
& powershell -NoProfile -ExecutionPolicy Bypass -File "$T\start-gns3.ps1" -SkipNodes

# --- 2. docker on the VM ---------------------------------------------------
Say '2/6  docker health on the GNS3 VM'
Run "`"$T\gns3vm-run.bat`" `"$T\vm\docker-recover.sh`""

# --- 3. reopen the project so the compute re-registers every node ----------
Say '3/6  re-registering nodes with the compute'

# Wait for the compute first.
. "$T\gns3-api.ps1"
# If the VM finished booting after the controller started, the controller never attaches it (only
# compute "local" exists, project stays closed). controller-reattach.ps1 restarts the controller
# in that case only.
& powershell -NoProfile -ExecutionPolicy Bypass -File "$T\controller-reattach.ps1"
Write-Host 'waiting for the GNS3 VM compute to register...'
$computeOk = $false
for ($i = 0; $i -lt 30; $i++) {
    try {
        $computes = G3-Get '/v2/computes'
        foreach ($c in $computes) {
            if ($c.connected -and $c.compute_id -ne 'local') { $computeOk = $true }
        }
    } catch { }
    if ($computeOk) { Write-Host '  compute connected'; break }
    Start-Sleep -Seconds 5
}
if (-not $computeOk) {
    Write-Host '  compute never connected - the VM may still be booting.'
    Write-Host '  Re-run this script in a minute.'
}

& powershell -NoProfile -ExecutionPolicy Bypass -File "$T\reopen-project.ps1"

Write-Host ''
Write-Host 'waiting for the routers to boot (VyOS takes about two minutes)...'
# Poll rather than sleep a fixed time: the switch and router decide when
# they are ready, and a fixed wait is either too short or wasteful.
$deadline = (Get-Date).AddMinutes(6)
$ready = $false
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 20
    $out = & cmd /c "`"$T\gns3vm-run.bat`" `"$T\vm\ping-gateways.sh`"" 2>&1
    if ($out -match 'GATEWAY UP') { $ready = $true; break }
    Write-Host '  still booting...'
}
if (-not $ready) {
    # Seen after a resume from suspend, SW1 (vEOS) hung at "Completing EOS initialization" for 20+
    # minutes with its NIC logging "Reset adapter".
    Write-Host '  no gateway after 6 minutes - rebooting SW1 (known vEOS hang)'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$T\node-reboot.ps1" SW1
    $deadline = (Get-Date).AddMinutes(9)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 20
        $out = & cmd /c "`"$T\gns3vm-run.bat`" `"$T\vm\ping-gateways.sh`"" 2>&1
        if ($out -match 'GATEWAY UP') { $ready = $true; Write-Host '  GATEWAY UP'; break }
        Write-Host '  SW1 still booting...'
    }
}
if (-not $ready) {
    Write-Host '  STILL no gateway. Check consoles:  scripts\node-consoles.ps1'
}

# --- 4. the API ------------------------------------------------------------
Say '4/6  API source and restart'
Run "`"$T\gns3vm-run.bat`" `"$T\vm\prep-api-src.sh`""
Run "`"$T\gns3vm-push.bat`" `"D:\plutus\app\api\src`" /tmp/api/"
Run "`"$T\gns3vm-push.bat`" `"D:\plutus\app\api\package.json`" /tmp/api/"
Run "`"$T\gns3vm-run.bat`" `"$T\vm\provision-api.sh`""
Run "`"$T\gns3vm-run.bat`" `"$T\vm\restart-api.local.sh`""

# Chart history: fetch finished exchange candles for the time the lab was
# off (upserts, so it is harmless to repeat). Runs on the VM, never api-01.
Write-Host ''
Write-Host 'refreshing chart candles for any period the lab was off...'
Run "`"$T\gns3vm-run.bat`" `"$T\vm\candles-backfill.sh`""

# The price feed's scripts live in the VM's /tmp, which a cold boot wipes.
# Put them back so start-price-feed.ps1 always runs the current versions.
Run "`"$T\gns3vm-push.bat`" `"$T\vm\price-feeder.sh`" /tmp/"
Run "`"$T\gns3vm-push.bat`" `"$T\vm\candles-backfill.sh`" /tmp/"

# --- 5. the management path ------------------------------------------------
Say '5/6  management route (bypasses FW1 - lab access only)'
Run "`"$T\gns3vm-run.bat`" `"$T\vm\mgmt-route.sh`""

# --- 6. the web tier -------------------------------------------------------
Say '6/6  front end on web-01'
if (-not (Test-Path 'D:\plutus\app\web\dist\index.html')) {
    Write-Host 'no dist/ found - building the UI first'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$T\build-web.ps1"
}
Run "`"$T\gns3vm-run.bat`" `"$T\vm\prep-ui.sh`""
Run "`"$T\gns3vm-push.bat`" `"D:\plutus\app\web\dist\*`" /tmp/ui/"
Run "`"$T\gns3vm-push.bat`" `"D:\plutus\app\web\nginx.conf`" /tmp/"
Run "`"$T\gns3vm-push.bat`" `"$T\vm\web01-egress.sh`" /tmp/"   # egress allow-list, applied by deploy-ui.sh
Run "`"$T\gns3vm-run.bat`" `"$T\vm\deploy-ui.sh`""

# --- final check: never claim "up" without proving it ----------------------
# A run where every node failed to start still ended in "Lab is
# up". The batch file now reads this script's exit code.
function Test-Health {
    $out = & cmd /c "`"$T\gns3vm-run.bat`" `"$T\vm\lab-health.sh`"" 2>&1
    $out | ForEach-Object { Write-Host $_ }
    return [bool]($out -match 'HEALTH OK')
}

Say 'health check'
$ok = Test-Health

# ONE automatic recovery pass. the usual failure is the controller-before-VM race leaving the
# project CLOSED with only compute "local" - the health check then fails even though nothing is
# actually broken.
if (-not $ok) {
    Say 'health check failed - running one automatic recovery pass'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$T\controller-reattach.ps1"
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$T\reopen-project.ps1"

    Write-Host ''
    Write-Host 'waiting for the routers to boot...'
    $deadline = (Get-Date).AddMinutes(6)
    $gw = $false
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 20
        $out = & cmd /c "`"$T\gns3vm-run.bat`" `"$T\vm\ping-gateways.sh`"" 2>&1
        if ($out -match 'GATEWAY UP') { $gw = $true; break }
        Write-Host '  still booting...'
    }
    if (-not $gw) {
        Write-Host '  no gateway - rebooting SW1 (known vEOS hang)'
        & powershell -NoProfile -ExecutionPolicy Bypass -File "$T\node-reboot.ps1" SW1
        $deadline = (Get-Date).AddMinutes(9)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 20
            $out = & cmd /c "`"$T\gns3vm-run.bat`" `"$T\vm\ping-gateways.sh`"" 2>&1
            if ($out -match 'GATEWAY UP') { break }
            Write-Host '  SW1 still booting...'
        }
    }

    # The volatile tiers (web-01 has no volume; api-01's source is pushed)
    # need redeploying after a reopen restarted them.
    Run "`"$T\gns3vm-run.bat`" `"$T\vm\restart-api.local.sh`""
    Run "`"$T\gns3vm-run.bat`" `"$T\vm\deploy-ui.sh`""
    Run "`"$T\gns3vm-run.bat`" `"$T\vm\mgmt-route.sh`""

    Say 'health check (after recovery)'
    $ok = Test-Health
}

if ($ok) {
    Say 'done'
    exit 0
} else {
    Write-Host ''
    Write-Host '  THE LAB IS NOT UP. See the FAIL lines above.'
    exit 1
}
