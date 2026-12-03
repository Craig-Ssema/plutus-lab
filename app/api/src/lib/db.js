// PostgreSQL access with the plain pg driver. All queries are written by hand so the
// access checks in each WHERE clause are easy to review.

import pg from 'pg';
import { config } from './config.js';

// Return numerics as strings rather than floats.
pg.types.setTypeParser(1700, (v) => v);

export const pool = new pg.Pool(config.db);

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

export function query(text, params) {
  return pool.query(text, params);
}

/** Exactly one row, or null. */
export async function one(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}

export async function many(text, params) {
  const r = await pool.query(text, params);
  return r.rows;
}

/**
 * Run fn inside a transaction.
 *
 * Competition order placement needs this: check the wallet, check holdings,
 * write the order, adjust cash, adjust the position - all or nothing. Doing
 * those as separate statements is how a rejected order still spends money.
 */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
