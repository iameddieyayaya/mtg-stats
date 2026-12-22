import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { SourceError } from './source';
import { db } from './store';

const LOCK_ID = 542801;
const LOCK_SCOPE = 1;

export async function withMoxfieldSyncLock<T>(run: (client: Pick<PoolClient, 'query'>) => Promise<T>): Promise<T | null> {
  const pool = db();
  const lockClient = await pool.connect();
  let broken = false;
  try {
    // Transaction poolers do not preserve session locks. Keep only the lock in
    // this transaction; request reservations and saved progress commit separately.
    await lockClient.query('BEGIN');
    const result = await lockClient.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock($1, $2) AS locked', [LOCK_ID, LOCK_SCOPE]);
    if (!result.rows[0].locked) return null;
    return await run(pool);
  } finally {
    try { await lockClient.query('ROLLBACK'); }
    catch { broken = true; }
    lockClient.release(broken);
  }
}

export async function reserveRequest(client: Pick<PoolClient, 'query'>) {
  const { rows: [state] } = await client.query<{ wait_ms: number; blocked: boolean }>(`SELECT
    greatest(0, extract(epoch FROM (upstream_next_request_at - clock_timestamp())) * 1000)::integer AS wait_ms,
    coalesce(upstream_blocked_until > clock_timestamp(), false) AS blocked FROM dashboard_settings`);
  if (state.blocked) return false;
  if (state.wait_ms > 0) await delay(state.wait_ms);
  const configured = Number(process.env.MOXFIELD_MIN_REQUEST_INTERVAL_MS);
  const spacing = Number.isSafeInteger(configured) && configured >= 100 && configured <= 60_000 ? configured : 1500;
  await client.query(`UPDATE dashboard_settings SET upstream_next_request_at = clock_timestamp() + $1 * interval '1 millisecond'`, [spacing]);
  return true;
}

export async function recordBackoff(client: Pick<PoolClient, 'query'>, error: unknown) {
  if (!(error instanceof SourceError) || !error.retryAt) return false;
  await client.query('UPDATE dashboard_settings SET upstream_blocked_until = greatest(upstream_blocked_until, $1)', [error.retryAt]);
  return true;
}
