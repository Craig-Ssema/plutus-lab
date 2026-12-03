# Run a shell script INSIDE the GNS3 VM through VMware Tools - no SSH needed.
param(
  [Parameter(Mandatory)][string]$Script,
  [string]$Out = 'D:\plutus\scripts\guest-diag.txt',
  [string]$GuestOut = '/tmp/guest-diag.txt',
  [int]$WaitTools = 240
)
$ErrorActionPreference = 'Stop'
$b = Get-Content 'D:\plutus\scripts\lab-secrets.local.bat'
$u = ($b | Select-String 'set\s+GNS3_VMUSER=(.+)').Matches.Groups[1].Value.Trim()
$p = ($b | Select-String 'set\s+GNS3_VMPASS=(.+)').Matches.Groups[1].Value.Trim()
$vmx = 'D:\plutus-lab-vms\vmware\GNS3 VM\GNS3 VM.vmx'
$vmrun = 'C:\Program Files\VMware\VMware Workstation\vmrun.exe'

# CheckToolsState answers "installed" even when the VM is OFF, so this used to report "tools
# running", fail every guest command, and then print an old output file as if it were new.
if (-not (((& $vmrun list) -join "`n") -match [regex]::Escape($vmx))) { throw "the GNS3 VM is not powered on" }
Remove-Item $Out -Force -ErrorAction SilentlyContinue

# wait until VMware Tools in the guest answers
$end = (Get-Date).AddSeconds($WaitTools); $ok = $false
while ((Get-Date) -lt $end) {
  $s = & $vmrun checkToolsState $vmx 2>&1
  # open-vm-tools is "unmanaged": checkToolsState reports "installed" even
  # while it is up and answering guest operations. Accept either.
  if ("$s" -match 'running|installed') { $ok = $true; break }
  Start-Sleep 5
}
if (-not $ok) { throw "VMware Tools not running in the guest after $WaitTools s" }
Write-Host 'tools running in guest'

$name = Split-Path $Script -Leaf
# strip CR so bash inside the guest does not choke on Windows line endings
$tmp = Join-Path $env:TEMP $name
[IO.File]::WriteAllText($tmp, ([IO.File]::ReadAllText((Resolve-Path $Script)) -replace "`r", ''))
& $vmrun -gu $u -gp $p copyFileFromHostToGuest $vmx $tmp "/tmp/$name"
if ($LASTEXITCODE -ne 0) { throw "could not copy the script into the guest" }
& $vmrun -gu $u -gp $p runProgramInGuest $vmx /bin/bash "/tmp/$name"
& $vmrun -gu $u -gp $p copyFileFromGuestToHost $vmx $GuestOut $Out
if ($LASTEXITCODE -ne 0) { throw "could not copy the result out of the guest" }
Remove-Item $tmp -Force
Write-Host "output saved to $Out"
