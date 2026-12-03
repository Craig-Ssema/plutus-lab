# Demo beat 5 (mallory).
param([int]$Lead = 10)
$ErrorActionPreference = 'Stop'
. D:\plutus\scripts\lab-secrets.local.ps1
if (-not $script:SEED_USER_PASSWORD) { throw 'SEED_USER_PASSWORD not set' }
$src = 'D:\plutus\scripts\vm\insider-demo.sh'
$tmp = Join-Path $env:TEMP ("demo-mallory-{0}.sh" -f ([guid]::NewGuid().ToString('N').Substring(0, 8)))
try {
    $body = (Get-Content $src -Raw).Replace('__SEED_PASSWORD__', $script:SEED_USER_PASSWORD)
    $body = "LEAD=$Lead`n" + $body
    [IO.File]::WriteAllText($tmp, $body.Replace("`r`n", "`n"))
    & cmd /c "D:\plutus\scripts\gns3vm-run.bat `"$tmp`"" 2>&1 | Where-Object { "$_".Trim() }
} finally {
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}
