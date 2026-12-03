# Scans files git would commit for real secret values (from lab-secrets.local.ps1) and
# key-shaped patterns. Prints file and line, never the value. Exits 1 if anything is found.

$ErrorActionPreference = 'Stop'
Set-Location D:\plutus
$T = "$PWD\scripts"

$secrets = @{}
. "$T\lab-secrets.local.ps1"
foreach ($n in 'PG_BOOTSTRAP_PASSWORD','PLUTUS_APP_PASSWORD','SEED_USER_PASSWORD','JWT_SECRET','FINNHUB_API_KEY','R1_API_KEY','GROQ_API_KEY','FRED_API_KEY') {
    $v = (Get-Variable -Name $n -Scope Script -ValueOnly -ErrorAction SilentlyContinue)
    if ($v) { $secrets[$n] = "$v" }
}
foreach ($l in Get-Content "$T\lab-secrets.local.bat") {
    if ($l -match '^\s*set\s+"?(\w+)=([^"]*)"?\s*$') { $secrets["bat:" + $matches[1]] = $matches[2] }
}
if (Test-Path "$PWD\.env") {
    foreach ($l in Get-Content "$PWD\.env") {
        if ($l -match '^\s*(R1_API_KEY|GROQ_API_KEY|FINNHUB_API_KEY|FRED_API_KEY|CONTAIN_KEY|RESPONDER_CONSOLE_KEY|FW1_API_KEY|FW1_API_SECRET)\s*=\s*(.+?)\s*$') { $secrets[$matches[1]] = $matches[2].Trim('"') }
    }
}
$ini = Join-Path $env:APPDATA 'GNS3\2.2\gns3_server.ini'
foreach ($l in Get-Content $ini) { if ($l -match '^\s*password\s*=\s*(.+)$') { $secrets['gns3_server.ini:password'] = $matches[1].Trim() } }
# Short or generic values (usernames, IPs, host keys) would match everywhere.
# (GNS3_VMPASS is GNS3's public default 'gns3' - under the floor, by design.)
$names = @($secrets.Keys | Where-Object { $secrets[$_].Length -ge 8 -and $_ -notmatch '^bat:.*(USER|HOST)' })
Write-Host ("checking {0} secret values: {1}" -f $names.Count, ($names -join ', '))

$patterns = [ordered]@{
  'JWT-shaped token'       = 'eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}'
  'quoted api key'         = '(?i)(api[_-]?key|apikey|token|secret)\s*[:=]\s*[''"][A-Za-z0-9_\-]{16,}[''"]'
  'password assignment'    = '(?i)password\s*[:=]\s*[''"][^''"\s$<{]{6,}[''"]'
  'private key block'      = '-----BEGIN [A-Z ]*PRIVATE KEY-----'
}

$files = @(git ls-files -o -m --exclude-standard) | Where-Object { Test-Path $_ -PathType Leaf }
$binary = '\.(png|jpe?g|gif|pdf|ppm|ico|woff2?|ttf|zip|gz|tgz)$'
$hits = 0; $soft = 0
foreach ($f in $files) {
    if ($f -match $binary) { continue }
    $lines = @(Get-Content -LiteralPath $f -ErrorAction SilentlyContinue)   # @(): a 1-line file is a string, not an array
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $ln = $lines[$i]
        foreach ($n in $names) {
            if ($ln.Contains($secrets[$n])) { Write-Host ("  SECRET  {0}:{1}  value of {2}" -f $f, ($i+1), $n); $hits++ }
        }
        foreach ($p in $patterns.Keys) {
            if ($ln -match $patterns[$p]) { Write-Host ("  check   {0}:{1}  {2}" -f $f, ($i+1), $p); $soft++ }
        }
    }
}
Write-Host ("scanned {0} files: {1} real secret value(s), {2} pattern hit(s) to review" -f $files.Count, $hits, $soft)
if ($hits) { exit 1 }
