# Helpers for the GNS3 controller API (G3-Get, G3-Post, G3-Delete).
# The controller credential is read from GNS3's own config, never stored here.
# Usage: . D:\plutus\scripts\gns3-api.ps1

$script:G3Base = 'http://127.0.0.1:3080'

function Get-G3Credential {
    $ini = Join-Path $env:APPDATA 'GNS3\2.2\gns3_server.ini'
    if (-not (Test-Path $ini)) { throw "gns3_server.ini not found at $ini" }

    $user = $null; $pass = $null; $auth = $false
    foreach ($line in Get-Content $ini) {
        $t = $line.Trim()
        if ($t -match '^auth\s*=\s*(.+)$')     { $auth = ($matches[1].Trim() -match '^(true|True|1|yes)$') }
        if ($t -match '^user\s*=\s*(.+)$')     { $user = $matches[1].Trim() }
        if ($t -match '^password\s*=\s*(.+)$') { $pass = $matches[1].Trim() }
    }
    if (-not $auth) { return $null }
    if (-not $user) { throw "auth is enabled in gns3_server.ini but no user= line was found" }

    $sec = ConvertTo-SecureString $pass -AsPlainText -Force
    return (New-Object System.Management.Automation.PSCredential($user, $sec))
}

function G3-Invoke {
    param(
        [string]$Path,
        [string]$Method = 'GET',
        $Body = $null,
        [int]$TimeoutSec = 30
    )
    $args = @{
        Uri         = ($script:G3Base + $Path)
        Method      = $Method
        TimeoutSec  = $TimeoutSec
        ContentType = 'application/json'
    }

    $cred = Get-G3Credential
    if ($cred) {
        # -Credential alone waits for a 401 challenge; GNS3 answers some
        # requests with 401 and no retry, so send the header pre-emptively.
        $pair  = $cred.UserName + ':' + $cred.GetNetworkCredential().Password
        $b64   = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($pair))
        $args['Headers'] = @{ Authorization = "Basic $b64" }
    }
    if ($null -ne $Body) { $args['Body'] = ($Body | ConvertTo-Json -Depth 10 -Compress) }

    Invoke-RestMethod @args
}

function G3-Get    { param([string]$Path) G3-Invoke -Path $Path -Method GET }
function G3-Post   { param([string]$Path, $Body) G3-Invoke -Path $Path -Method POST -Body $Body }
function G3-Delete { param([string]$Path) G3-Invoke -Path $Path -Method DELETE }

function G3-Project {
    param([string]$Name = 'plutus-lab')
    $projects = G3-Get '/v2/projects'
    foreach ($p in $projects) { if ($p.name -eq $Name) { return $p } }
    return $null
}

function G3-Node {
    param([string]$ProjectId, [string]$Name)
    # Explicit loop: `$nodes | Where-Object { $_.name -eq $Name }` on an
    # array compared a collection and returned every node.
    $nodes = G3-Get "/v2/projects/$ProjectId/nodes"
    foreach ($n in $nodes) { if ($n.name -eq $Name) { return $n } }
    return $null
}
