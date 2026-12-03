# Runs VyOS commands on R1 through its GNS3 telnet console, using R1_VYOS_USER and
# R1_VYOS_PASSWORD from D:\plutus\.env. It waits for each prompt before typing, and
# scrubs any secret it substituted from the output.
#   powershell -File network\router\r1-run.ps1 -CmdFile network\router\show-fwconfig.txt
param(
  [Parameter(Mandatory)][string]$CmdFile,
  [string]$VmHost = '192.168.31.128',
  [int]$Port = 5002,
  [int]$CmdTimeout = 90,
  # Which .env key holds the login password.
  [string]$PasswordKey = 'R1_VYOS_PASSWORD'
)
$ErrorActionPreference = 'Stop'

$cfg = @{}
Get-Content 'D:\plutus\.env' | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$') { $cfg[$matches[1]] = $matches[2].Trim().Trim('"') }
}
$user = $cfg['R1_VYOS_USER']; $pw = $cfg[$PasswordKey]
if (-not $user -or -not $pw) { throw "R1_VYOS_USER / $PasswordKey missing from .env" }
# {{KEY}} in a command file is replaced with that .env value at send time,
# so a secret never has to be written into a command file. Every value
# substituted this way is also scrubbed from the output below.
$script:secretVals = @($pw)
function Expand([string]$line) {
  [regex]::Replace($line, '\{\{([A-Za-z0-9_]+)\}\}', {
    param($m)
    $v = $cfg[$m.Groups[1].Value]
    if (-not $v) { throw "placeholder $($m.Value) has no value in .env" }
    $script:secretVals += $v
    $v
  })
}

$tcp = New-Object System.Net.Sockets.TcpClient
$tcp.Connect($VmHost, $Port)
$s = $tcp.GetStream()
$s.ReadTimeout = 300
$script:buf = New-Object System.Text.StringBuilder

function Pump([int]$ms) {
  # Read for up to $ms, answering telnet negotiation with refusals and
  # dropping IAC sequences from the text.
  $end = (Get-Date).AddMilliseconds($ms)
  $b = New-Object byte[] 4096
  while ((Get-Date) -lt $end) {
    if (-not $s.DataAvailable) { Start-Sleep -Milliseconds 50; continue }
    $n = $s.Read($b, 0, $b.Length)
    $i = 0
    while ($i -lt $n) {
      $c = $b[$i]
      if ($c -eq 255 -and $i + 1 -lt $n) {
        $cmd = $b[$i + 1]
        if ($cmd -ge 251 -and $cmd -le 254 -and $i + 2 -lt $n) {
          $opt = $b[$i + 2]
          $reply = if ($cmd -eq 251 -or $cmd -eq 252) { 254 } else { 252 }   # WILL->DONT, DO->WONT
          $s.Write([byte[]](255, $reply, $opt), 0, 3)
          $i += 3; continue
        }
        if ($cmd -eq 250) { while ($i -lt $n -and -not ($b[$i] -eq 255 -and $i + 1 -lt $n -and $b[$i + 1] -eq 240)) { $i++ }; $i += 2; continue }
        $i += 2; continue
      }
      if ($c -ne 0) { [void]$script:buf.Append([char]$c) }
      $i++
    }
  }
}
function Send([string]$line) { $d = [Text.Encoding]::ASCII.GetBytes($line + "`r"); $s.Write($d, 0, $d.Length) }
function Tail() { $t = $script:buf.ToString(); $t.Substring([Math]::Max(0, $t.Length - 200)) }
function WaitFor([string]$pattern, [int]$sec) {
  $end = (Get-Date).AddSeconds($sec)
  while ((Get-Date) -lt $end) { Pump 300; if ((Tail) -match $pattern) { return $true } }
  return $false
}

$PROMPT = '(?m)[\$#] ?$'
Send ''
Pump 1500
for ($try = 0; $try -lt 10; $try++) {
  $t = Tail
  if ($t -match '(?i)password:\s*$')      { Send ''; Pump 1500; continue }   # stray password prompt: abandon it
  if ($t -match '(?i)login:\s*$')         { break }
  # A question left open by an earlier session (e.g. commit-confirm's
  # "Proceed? [confirm]"): answer NO, never yes.
  if ($t -match '(?i)(\[confirm\]|\[y/N\]|\(yes/no\)|proceed\?)\s*$') { Send 'n'; Pump 1500; continue }
  # Configure mode ("user@R1#") with uncommitted changes refuses a plain
  # exit; "exit discard" drops the uncommitted edits (never committed ones).
  if ($t -match '(?m)#\s*$')              { Send 'exit discard'; Pump 1500; continue }
  if ($t -match $PROMPT)                  { Send 'exit'; Pump 1500; continue } # a session is open: close it
  Send ''; Pump 1500
}
if ((Tail) -notmatch '(?i)login:\s*$') { throw "R1 console not at a login prompt: $(Tail)" }

Send $user
if (-not (WaitFor '(?i)password:\s*$' 10)) { throw 'no Password: prompt' }
Send $pw
if (-not (WaitFor $PROMPT 20)) { throw 'login failed (no shell prompt)' }
[void]$script:buf.Clear()

foreach ($cmd in @('set terminal length 0', 'set terminal width 300') +
                 (Get-Content $CmdFile | Where-Object { $_.Trim() -and $_ -notmatch '^\s*#' })) {
  Send (Expand $cmd)
  if (-not (WaitFor $PROMPT $CmdTimeout)) { Write-Host "[timeout waiting after: $cmd]" }
  Pump 300
}
Send 'exit'; Pump 800
$tcp.Close()
# Scrub credential material from everything printed: the password itself,
# and any config line carrying a hash, key or secret (e.g. "authentication
# encrypted-password"). A "show configuration" must never put those on screen.
($script:buf.ToString() -replace "`r", '') -split "`n" |
  Where-Object { $l = $_; -not ($script:secretVals | Where-Object { $l.Contains($_) }) } |
  Where-Object { $_ -notmatch '(?i)authentication|encrypted-password|plaintext-password|pre-shared|private-key|secret|community' } |
  ForEach-Object { $_ -replace '\x1b\[[0-9;?]*[A-Za-z]', '' }
