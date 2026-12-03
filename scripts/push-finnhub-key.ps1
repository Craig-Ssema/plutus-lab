# Copies the Finnhub API key to the price feed on the GNS3 VM (/tmp/finnhub.key).
# The key is never put in the web bundle or any tracked file.

$ErrorActionPreference = 'Stop'

$secrets = 'D:\plutus\scripts\lab-secrets.local.ps1'
if (-not (Test-Path $secrets)) { throw "missing $secrets" }
. $secrets

if (-not $script:FINNHUB_API_KEY -or $script:FINNHUB_API_KEY -like '<*') {
    Write-Host 'No FINNHUB_API_KEY set in lab-secrets.local.ps1 - stocks will be skipped.'
    Write-Host 'Add this line to that file (gitignored) and re-run:'
    Write-Host '    $script:FINNHUB_API_KEY = "your-key-here"'
    exit 0
}

# Write it with a LF ending and no BOM.
$tmp = Join-Path $env:TEMP 'finnhub.key'
[System.IO.File]::WriteAllText($tmp, $script:FINNHUB_API_KEY.Trim(),
    (New-Object System.Text.UTF8Encoding $false))

& cmd /c "`"D:\plutus\scripts\gns3vm-push.bat`" `"$tmp`" /tmp/" | Out-Null
Remove-Item $tmp -Force -ErrorAction SilentlyContinue

Write-Host ("key delivered to the VM (" + $script:FINNHUB_API_KEY.Length + " characters)")
Write-Host 'Stocks will be fetched on the next feeder run.'
