# Helpers for the desktop GNS3 controller (localhost:3080), with nodes on the GNS3 VM.
# Usage: . D:\plutus\scripts\gns3.ps1

$script:GNS3_BASE = "http://localhost:3080/v2"
$script:GNS3_COMPUTE = "vm"

$script:GNS3_PASS = (Get-Content "$env:APPDATA\GNS3\2.2\gns3_server.ini" |
                     Where-Object { $_ -match "^password\s*=" }) -replace "^password\s*=\s*",""
$script:GNS3_CRED = New-Object System.Management.Automation.PSCredential(
                      "admin", (ConvertTo-SecureString $script:GNS3_PASS -AsPlainText -Force))

function G3-Get($path, $timeout = 60) {
  Invoke-RestMethod "$script:GNS3_BASE$path" -Credential $script:GNS3_CRED -TimeoutSec $timeout
}
function G3-Post($path, $body = $null, $timeout = 120) {
  if ($null -eq $body) {
    Invoke-RestMethod "$script:GNS3_BASE$path" -Method Post -Credential $script:GNS3_CRED -TimeoutSec $timeout
  } else {
    Invoke-RestMethod "$script:GNS3_BASE$path" -Method Post -Credential $script:GNS3_CRED `
      -Body ($body | ConvertTo-Json -Depth 8) -ContentType "application/json" -TimeoutSec $timeout
  }
}
function G3-Put($path, $body, $timeout = 60) {
  Invoke-RestMethod "$script:GNS3_BASE$path" -Method Put -Credential $script:GNS3_CRED `
    -Body ($body | ConvertTo-Json -Depth 8) -ContentType "application/json" -TimeoutSec $timeout
}
function G3-Delete($path, $timeout = 120) {
  Invoke-RestMethod "$script:GNS3_BASE$path" -Method Delete -Credential $script:GNS3_CRED -TimeoutSec $timeout
}

# The GNS3 VM's own address, for telnet consoles. GNS3 reports console_host
# per node, but the VM address is handy on its own.
function G3-VmHost {
  $c = G3-Get "/computes"
  ($c | Where-Object { $_.compute_id -eq $script:GNS3_COMPUTE }).host
}
