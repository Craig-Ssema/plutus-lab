# Builds the front end for the lab (VITE_BACKEND=lab) and copies it to web-01.
# The API URL is left empty so the site calls same-origin /api, proxied by nginx.

$ErrorActionPreference = 'Stop'

# The lab's front end lives IN the lab, not in a Downloads folder.
$app = 'D:\plutus\app\web'
Set-Location $app

if (-not (Test-Path (Join-Path $app 'node_modules'))) {
    Write-Host '=== node_modules missing, installing ==='
    & npm.cmd install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
}

$env:VITE_BACKEND = 'lab'
$env:VITE_LAB_API = ''

# Make sure no Supabase credentials get baked into a LAB build. If these are
# set in the shell they would be inlined even though the shim ignores them.
Remove-Item Env:\VITE_SUPABASE_URL      -ErrorAction SilentlyContinue
Remove-Item Env:\VITE_SUPABASE_ANON_KEY -ErrorAction SilentlyContinue

Write-Host '=== building (VITE_BACKEND=lab) ==='
# Call vite directly rather than `npm run build`.
& node.exe (Join-Path $app 'node_modules\vite\bin\vite.js') build --mode lab
if ($LASTEXITCODE -ne 0) { throw 'vite build failed' }

$dist = Join-Path $app 'dist'
if (-not (Test-Path $dist)) { throw "build reported success but $dist does not exist" }

Write-Host ''
Write-Host '=== bundle ==='
Get-ChildItem $dist -Recurse -File |
    Sort-Object Length -Descending | Select-Object -First 12 |
    ForEach-Object {
        Write-Host ("  " + ("{0,8:N0}" -f $_.Length) + "  " + $_.FullName.Substring($dist.Length + 1))
    }
$total = (Get-ChildItem $dist -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("  total: " + ("{0:N0}" -f $total) + " bytes")

Write-Host ''
Write-Host '=== safety check: did any Supabase URL or key get bundled? ==='
# This FAILS the build rather than warning.
$bad = @()
foreach ($f in (Get-ChildItem $dist -Recurse -Include *.js,*.css,*.html)) {
    $t = Get-Content $f.FullName -Raw
    if ($t -match 'https://[a-z0-9]{15,}\.supabase\.co') {
        $bad += ($f.Name + ' : concrete Supabase project URL')
    }
    if ($t -match 'eyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}') {
        $bad += ($f.Name + ' : JWT-shaped literal (anon/service key)')
    }
}
if ($bad.Count) {
    Write-Host '  FAIL - the lab bundle carries managed-project credentials:'
    $bad | ForEach-Object { Write-Host ("    " + $_) }
    Write-Host ''
    Write-Host '  The lab DMZ is a red-team target. Shipping a working key to the'
    Write-Host '  out-of-scope Supabase project there makes the lab a path into it.'
    Write-Host '  Check that .env.lab exists and that --mode lab was used.'
    exit 1
}
Write-Host '  clean - no project URL and no JWT-shaped literal in the bundle'
