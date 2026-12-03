# Copy this file to lab-secrets.local.ps1 and fill in the real values.
# *.local.ps1 is gitignored; this template is tracked.
$script:PG_BOOTSTRAP_PASSWORD = "<POSTGRES_BOOTSTRAP_PASSWORD>"
$script:PLUTUS_APP_PASSWORD   = "<PLUTUS_APP_ROLE_PASSWORD>"
$script:SEED_USER_PASSWORD    = "<SHARED_PASSWORD_FOR_SEEDED_ACCOUNTS>"
$script:JWT_SECRET            = "<JWT_SIGNING_SECRET>"
