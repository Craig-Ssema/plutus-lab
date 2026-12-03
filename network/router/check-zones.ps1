# Does generate-zones.ps1 still describe R1?
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
& "$here\generate-zones.ps1" | Out-Null
$norm = { param($l) ($l -replace "'", '').Trim() }
$gen = Get-Content "$here\zone-firewall.conf" | Where-Object { $_ -like 'set *' } | ForEach-Object { & $norm $_ }
$raw = & powershell -ExecutionPolicy Bypass -File (Join-Path $here 'r1-run.ps1') -CmdFile "$here\show-fwconfig.txt" 2>&1 | ForEach-Object { "$_" }
$live = $raw | Where-Object { $_ -match '^\s*set (firewall|service (https|ssh))' } | ForEach-Object {
  $l = & $norm $_
  if ($l -match 'service https api keys id \S+ key ') { $l -replace '(key )\S+$', '$1<redacted>' } else { $l }
}
if (-not $live) { throw "no live config captured - R1 console output:`n$($raw | Select-Object -Last 8 | Out-String)" }
$onlyGen  = $gen  | Where-Object { $live -notcontains $_ }
$onlyLive = $live | Where-Object { $gen -notcontains $_ }
"generated: $($gen.Count) lines   live: $($live.Count) lines"
"--- in the generator but NOT on R1 ($(@($onlyGen).Count)):"
$onlyGen | ForEach-Object { "  + $_" }
"--- on R1 but NOT in the generator ($(@($onlyLive).Count)):"
$onlyLive | ForEach-Object { "  - $_" }
if (-not $onlyGen) { 'PARITY: every generated line is live on R1' } else { 'DRIFT: R1 is missing generated lines' }
