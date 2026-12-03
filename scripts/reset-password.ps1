# Admin password reset after an account lock.
#   powershell -ExecutionPolicy Bypass -File scripts\reset-password.ps1 -Email alice@plutus.invalid
#   add -UseSeed to reset a demo account to the seed password

param([Parameter(Mandatory)][string]$Email, [switch]$UseSeed)
$ErrorActionPreference = 'Stop'
if ($Email -notmatch '^[^\s@'']{1,64}@[^\s@'']{1,255}$') { throw 'not an email address' }
if ($UseSeed) {
    . D:\plutus\scripts\lab-secrets.local.ps1
    $pw = $script:SEED_USER_PASSWORD
    if (-not $pw) { throw 'SEED_USER_PASSWORD not set' }
} else {
    $a = Read-Host 'New password' -AsSecureString
    $b = Read-Host 'Again' -AsSecureString
    $pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($a))
    $pw2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($b))
    if ($pw -ne $pw2) { throw 'the two passwords differ' }
    if ($pw.Length -lt 12) { throw 'use at least 12 characters' }
}
if ($pw -match "['\r\n]") { throw 'password may not contain a quote or a line break' }
$src = 'D:\plutus\scripts\vm\reset-password.sh'
$tmp = Join-Path $env:TEMP ("reset-password-{0}.sh" -f ([guid]::NewGuid().ToString('N').Substring(0, 8)))
try {
    $body = (Get-Content $src -Raw).Replace('__EMAIL__', $Email).Replace('__NEWPW__', $pw)
    [IO.File]::WriteAllText($tmp, $body.Replace("`r`n", "`n"))
    & cmd /c "D:\plutus\scripts\gns3vm-run.bat `"$tmp`"" 2>&1 | Where-Object { "$_".Trim() }
} finally {
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}