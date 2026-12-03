// Configuration from environment variables. Secrets have no default: a missing one
// stops the server at startup instead of running with a shared value.

function required(name) {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `Missing required environment variable ${name}. ` +
      `Refusing to start on a default - see .env.example.`
    );
  }
  return v;
}

export const config = {
  port: Number(process.env.PORT || 3000),

  db: {
    host: process.env.PGHOST || '10.20.30.30',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'plutus',
    // plutus_app, never postgres. The role has no DDL and no blanket grant;
    // see app/db/migrations/003-app-role.sql.
    user: required('PGUSER'),
    password: required('PGPASSWORD'),
    max: 10,
    idleTimeoutMillis: 30000,
  },

  jwt: {
    secret: required('JWT_SECRET'),
    issuer: 'plutus-lab',
    audience: 'plutus-lab-api',
    // Short access token, long refresh.
    accessTtlSeconds: 300,
    refreshTtlSeconds: 60 * 60 * 24 * 14,
  },

  storage: {
    // Profile pictures (avatars) and pictures/GIFs attached to Hub posts and DMs (media).
    dir: process.env.STORAGE_DIR || '/data/storage',
    // Buckets are an ALLOWLIST, not a free-form namespace. The client sends
    // the bucket name, and an unknown one is rejected rather than created.
    buckets: ['avatars', 'media'],
    // 5 MB: room for a short animated GIF. nginx allows 6m on /api/ to match.
    maxBytes: 5 * 1024 * 1024,
  },

  // SIEM feed.
  siem: {
    host: process.env.SIEM_HOST || '10.20.40.10',  // mon-01
    port: Number(process.env.SIEM_PORT || 514),
    // Off by default so a dev run without a sensor does not spray UDP; the lab deploy sets
    // SIEM_ENABLED=1.
    enabled: process.env.SIEM_ENABLED === '1',
  },

  // Argon2id. Defaults from the library are already sensible; these are
  // written out because a reviewer should not have to know them.
  argon2: {
    memoryCost: 19456,   // 19 MiB - OWASP minimum for Argon2id
    timeCost: 2,
    parallelism: 1,
  },
};
