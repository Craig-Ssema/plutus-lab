# Starts the GNS3 VM and the GNS3 server, then the lab nodes.
# Runs gns3server.exe instead of the GUI, so closing the GNS3 window doesn't stop the lab.

param(
  [string]$VmHost = "192.168.31.128",
  [switch]$SkipVm,
  # Start-lab.ps1 passes this: it restarts docker and reopens the project afterwards, which stops
  # every node anyway - starting them here first only made every device boot twice.
  [switch]$SkipNodes
)

$ErrorActionPreference = "Stop"
$vmx    = "D:\plutus-lab-vms\vmware\GNS3 VM\GNS3 VM.vmx"
$vmrun  = "C:\Program Files\VMware\VMware Workstation\vmrun.exe"
$server = "C:\Program Files\GNS3\gns3server.exe"

function Wait-Port([string]$h, [int]$p, [int]$seconds, [string]$label) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-NetConnection $h -Port $p -InformationLevel Quiet -WarningAction SilentlyContinue) {
      Write-Host "  $label up"; return $true
    }
    Start-Sleep -Seconds 5
  }
  Write-Host "  $label DID NOT COME UP within ${seconds}s"; return $false
}

# --- 1. the GNS3 VM ----------------------------------------------------------
if (-not $SkipVm) {
  $running = (& $vmrun list) -join "`n"
  if ($running -notmatch [regex]::Escape($vmx)) {
    # A boot delay added during the 2026-10-02 recovery; it only slows boots.
    $cfg = Get-Content $vmx
    # WriteAllLines = UTF-8 without a BOM; Set-Content -Encoding UTF8 on
    # PowerShell 5.1 would prepend a BOM to the .vmx.
    if ($cfg -match '^bios\.bootDelay') { [IO.File]::WriteAllLines($vmx, [string[]]($cfg | Where-Object { $_ -notmatch '^bios\.bootDelay' })) }
    Write-Host "starting the GNS3 VM (headless)"
    # `vmrun start` failed silently (its output went to Out-Null) and the VM never powered on, so
    # every later step waited on a machine that was off.
    $started = $false
    foreach ($try in 1..3) {
      $msg = (& $vmrun start $vmx nogui 2>&1) -join ' '
      Start-Sleep -Seconds 5
      if (((& $vmrun list) -join "`n") -match [regex]::Escape($vmx)) { $started = $true; break }
      Write-Host "  start attempt $try did not power the VM on: $msg"
      Start-Sleep -Seconds 15
    }
    if (-not $started) { throw "GNS3 VM would not power on - open VMware Workstation and start it there to see the error" }
    Write-Host "  VM powered on"
  } else {
    Write-Host "GNS3 VM already running"
  }
  if (-not (Wait-Port $VmHost 22 150 "  VM ssh")) {
    # The VM can be booted (answers ping, VMware Tools running) while its services never started,
    # because an unclean shutdown left the data disk needing a repair the boot-time check will not do
    # on its own.
    Write-Host "  ssh not up - checking inside the VM through VMware Tools..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\guest-run.ps1" `
        -Script "$PSScriptRoot\vm\guest-repair-boot.sh" -Out "$PSScriptRoot\last-guest-repair.txt"
    Get-Content "$PSScriptRoot\last-guest-repair.txt" -ErrorAction SilentlyContinue | ForEach-Object { "    $_" }
    if (-not (Wait-Port $VmHost 22 90 "  VM ssh (after repair)")) { throw "GNS3 VM never came up" }
  }

  # SSH answering is NOT enough.
  Write-Host "  waiting for the GNS3 server inside the VM..."
  $vmReady = $false
  for ($i = 0; $i -lt 60; $i++) {
    try { Invoke-WebRequest "http://${VmHost}/v2/version" -UseBasicParsing -TimeoutSec 5 | Out-Null; $vmReady = $true; break }
    catch { Start-Sleep -Seconds 5 }
  }
  if (-not $vmReady) { throw "the GNS3 server inside the VM never answered (5 minutes)" }
  Write-Host "  VM GNS3 server up"
}

# --- 2. the controller, headless ---------------------------------------------
if (Test-NetConnection 127.0.0.1 -Port 3080 -InformationLevel Quiet -WarningAction SilentlyContinue) {
  Write-Host "controller already listening on 3080"
} else {
  Write-Host "starting gns3server.exe headless"
  Start-Process -FilePath $server -WindowStyle Hidden
  if (-not (Wait-Port 127.0.0.1 3080 120 "  controller")) { throw "controller never came up" }
}

. "$PSScriptRoot\gns3.ps1"
$proj = (Get-Content D:\plutus-lab-vms\project_id.txt).Trim()

# --- 3. open the project ------------------------------------------------------
# A CLOSED project answers every node start with 403 Forbidden, which reads like an authentication
# failure and is not one.
$p = $null
for ($i = 0; $i -lt 12; $i++) {
  try { $p = G3-Get "/projects/$proj" 30; break }
  catch { Start-Sleep -Seconds 5 }
}
if (-not $p) { throw "controller never registered project $proj" }
if ($p.status -ne "opened") {
  Write-Host "opening project '$($p.name)'"
  G3-Post "/projects/$proj/open" $null 300 | Out-Null
  Start-Sleep -Seconds 8
}

if ($SkipNodes) {
  Write-Host "project open; nodes are started later by reopen-project.ps1"
  return
}

# --- 4. start the nodes -------------------------------------------------------
# QEMU appliances first - they take minutes to boot, the containers take
# seconds, so this order gets everything ready at roughly the same moment.
$order  = @("SW1","R1","FW1","web-01","api-01","db-01","kali-01","mon-01")
$byName = @{}
foreach ($n in (G3-Get "/projects/$proj/nodes")) { $byName[$n.name] = $n }
foreach ($name in $order) {
  $n = $byName[$name]
  if (-not $n)                { Write-Host "  MISSING $name"; continue }
  if ($n.status -eq "started"){ Write-Host "  already up $name"; continue }
  try   { G3-Post "/projects/$proj/nodes/$($n.node_id)/start" $null 300 | Out-Null
          Write-Host "  started $name" }
  catch { Write-Host "  FAILED $name : $($_.Exception.Message)" }
  Start-Sleep -Seconds 3
}

Start-Sleep -Seconds 10
Write-Host ""
foreach ($n in (G3-Get "/projects/$proj/nodes")) {
  Write-Host ("  {0,-8} {1,-8} console {2}" -f $n.name, $n.status, $n.console)
}
Write-Host ""
Write-Host "lab up. The GUI is optional now - open it to look, close it freely."
