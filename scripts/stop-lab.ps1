# Shuts the lab down cleanly. Run this before turning the computer off:
# stops the nodes, saves the project, then powers off the GNS3 VM.

param([switch]$Full, [switch]$Quick)

$ErrorActionPreference = 'Continue'

# --- 1. stop the nodes so the guest has nothing in flight ------------------
# Now the DEFAULT (-Quick skips it).
if (-not $Quick) {
    try {
        . D:\plutus\scripts\gns3-api.ps1
        $P = '4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'
        Write-Host 'stopping nodes...'
        foreach ($n in (G3-Get "/v2/projects/$P/nodes")) {
            if ($n.status -eq 'started') {
                try { G3-Invoke -Path "/v2/projects/$P/nodes/$($n.node_id)/stop" -Method POST -Body @{} | Out-Null
                      Write-Host ("  stopped " + $n.name) } catch {}
            }
        }
        Start-Sleep -Seconds 5
        Write-Host 'closing project...'
        try { G3-Invoke -Path "/v2/projects/$P/close" -Method POST -Body @{} | Out-Null } catch {}
        Start-Sleep -Seconds 5
    } catch {
        Write-Host ("  controller not reachable, skipping node stop: " + $_.Exception.Message)
    }
}

# --- 2. close the browse tunnel -------------------------------------------
# open-app-tunnel.bat leaves a plink holding localhost:8080.
$tunnel = Get-Process plink -ErrorAction SilentlyContinue
if ($tunnel) {
    Write-Host 'closing the browse tunnel...'
    $tunnel | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

# --- 2a. close the GNS3 GUI if it is open ----------------------------------
# It holds an open connection to the controller.
$gui = Get-Process gns3 -ErrorAction SilentlyContinue
if ($gui) {
    Write-Host 'closing the GNS3 window...'
    $gui | ForEach-Object { $_.CloseMainWindow() | Out-Null }
    Start-Sleep -Seconds 5
    Get-Process gns3 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

# --- 2b. stop the headless controller --------------------------------------
$srv = Get-Process gns3server -ErrorAction SilentlyContinue
if ($srv) {
    Write-Host 'stopping gns3server...'
    $srv | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
}

# --- 3. shut the VM down cleanly --------------------------------------------
# CHANGED this used to SUSPEND.
$vmrun = @(
    'C:\Program Files (x86)\VMware\VMware Workstation\vmrun.exe',
    'C:\Program Files\VMware\VMware Workstation\vmrun.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $vmrun) {
    Write-Host 'vmrun.exe not found - suspend the GNS3 VM from the VMware window instead.'
    exit 1
}

# Find the running VM's .vmx rather than hard-coding a path.
$vmx = (& $vmrun list | Where-Object { $_ -like '*.vmx' } | Select-Object -First 1)
if (-not $vmx) {
    Write-Host 'no running VM found - nothing to suspend.'
    exit 0
}

Write-Host ("shutting down " + $vmx + " (clean guest shutdown, up to 2 minutes)")
& $vmrun stop "$vmx" soft
for ($i = 0; $i -lt 24 -and (Get-Process vmware-vmx -ErrorAction SilentlyContinue); $i++) {
    Start-Sleep -Seconds 5
}

if (Get-Process vmware-vmx -ErrorAction SilentlyContinue) {
    # Only if the guest ignored the shutdown request. Suspend is a better
    # last resort than a hard power-off.
    Write-Host 'guest did not shut down - suspending instead'
    & $vmrun suspend "$vmx" soft
    Start-Sleep -Seconds 10
}

if (Get-Process vmware-vmx -ErrorAction SilentlyContinue) {
    Write-Host 'WARNING: the VM is still running. Shut it down from VMware before closing the laptop.'
} else {
    Write-Host 'lab is down. Safe to close the laptop.'
    Write-Host 'Bring it back with:  LAB UP (start of session).bat'
}
