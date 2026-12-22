import type { PoolClient } from 'pg';
import { commitAccountWorkspace, getAccountWorkspace } from './account-store';
import { enrichCardMetadata } from './card-metadata';
import { fetchAccountDeck, fetchAccountFavorites, fetchAccountInventoryPage, SourceError } from './source';
import { db } from './store';
import type { Card } from './types';
import { recordBackoff, reserveRequest, withMoxfieldSyncLock } from './upstream-sync';

export type AccountSyncProgress = {
  status: 'running' | 'complete' | 'busy' | 'limited' | 'unavailable' | 'failed';
  refreshed: number; failed: number; total: number;
};
type Run = { profile: string; syncRun: string };
type State = Run & { pins: boolean; loaded: boolean; page: number; pages: number | null; results: number | null; ready: boolean };
const empty = (status: AccountSyncProgress['status']): AccountSyncProgress => ({ status, refreshed: 0, failed: 0, total: 0 });

function syncMinutes() {
  const value = Number(process.env.MOXFIELD_ACCOUNT_SYNC_MINUTES);
  return Number.isSafeInteger(value) && value >= 15 && value <= 10080 ? value : 1440;
}

async function progress(client: Pick<PoolClient, 'query'>, userId: string, run: Run, status: AccountSyncProgress['status']): Promise<AccountSyncProgress> {
  const { rows: [counts] } = await client.query<{ total: number; refreshed: number; failed: number }>(`SELECT
    count(d.id)::int AS total,
    count(d.id) FILTER (WHERE d.attempted_run = $3 AND d.last_error IS NULL)::int AS refreshed,
    count(d.id) FILTER (WHERE d.attempted_run = $3 AND d.last_error IS NOT NULL)::int AS failed
    FROM account_workspaces w LEFT JOIN account_decks d ON d.user_id = w.user_id AND d.profile = w.profile
      AND w.sync_roster_loaded AND (d.remote_present OR d.attempted_run = $3)
    WHERE w.user_id = $1 AND w.profile = $2 AND w.sync_run = $3 GROUP BY w.user_id`, [userId, run.profile, run.syncRun]);
  return counts ? { status, ...counts } : empty('unavailable');
}

function commit<T>(userId: string, run: Run, write: (client: PoolClient) => Promise<T>) {
  return commitAccountWorkspace(userId, run.profile, { syncRun: run.syncRun }, write);
}

export async function startAccountSync(userId: string): Promise<AccountSyncProgress> {
  const workspace = await getAccountWorkspace(userId);
  if (!workspace) return empty('unavailable');
  if (workspace.syncRun) return progress(db(), userId, { profile: workspace.profile, syncRun: workspace.syncRun }, workspace.retryWaiting ? 'limited' : 'running');
  const { rows: [run] } = await db().query<Run>(`UPDATE account_workspaces SET sync_run = gen_random_uuid(),
    sync_roster_loaded = false, sync_pins_loaded = false, sync_page = 1, sync_total_pages = NULL,
    sync_total_results = NULL, sync_failures = 0, sync_error = false, next_sync_at = NULL
    WHERE user_id = $1 AND profile = $2 AND sync_run IS NULL AND (next_sync_at IS NULL OR next_sync_at <= now())
    RETURNING profile, sync_run AS "syncRun"`, [userId, workspace.profile]);
  if (run) return empty('running');
  const current = await getAccountWorkspace(userId);
  return current?.syncRun ? progress(db(), userId, { profile: current.profile, syncRun: current.syncRun },
    current.retryWaiting ? 'limited' : 'running') : empty('limited');
}

async function checkpoint(client: PoolClient, userId: string, run: Run) {
  await client.query(`UPDATE account_workspaces SET next_sync_at = NULL
    WHERE user_id = $1 AND profile = $2 AND sync_run = $3`, [userId, run.profile, run.syncRun]);
}

async function retry(userId: string, run: Run, resetRoster: boolean) {
  return (await commit(userId, run, async client => {
    await client.query(`UPDATE account_workspaces SET sync_error = true,
      next_sync_at = now() + least(360, power(2, least(sync_failures, 8)) * 5) * interval '1 minute',
      sync_failures = least(sync_failures + 1, 9),
      sync_pins_loaded = CASE WHEN $4 THEN false ELSE sync_pins_loaded END,
      sync_page = CASE WHEN $4 THEN 1 ELSE sync_page END,
      sync_total_pages = CASE WHEN $4 THEN NULL ELSE sync_total_pages END,
      sync_total_results = CASE WHEN $4 THEN NULL ELSE sync_total_results END
      WHERE user_id = $1 AND profile = $2 AND sync_run = $3`, [userId, run.profile, run.syncRun, resetRoster]);
    return progress(client, userId, run, 'failed');
  })) ?? empty('unavailable');
}

async function reconcile(client: PoolClient, userId: string, run: Run, expectedResults: number) {
  const args = [userId, run.profile, run.syncRun];
  const { rows: [counts] } = await client.query<{ observed: number }>(`SELECT count(*) FILTER (WHERE observed)::int AS observed
    FROM account_sync_inventory WHERE user_id = $1 AND profile = $2 AND sync_run = $3`, args);
  if (counts.observed !== expectedResults) throw new SourceError('Inventory changed during pagination. The saved collection was retained.');
  await client.query(`INSERT INTO account_decks (user_id, profile, id, display_name, remote_present, remote_favorite, roster_revision)
    SELECT user_id, profile, id, name, true, pinned, revision FROM account_sync_inventory
      WHERE user_id = $1 AND profile = $2 AND sync_run = $3 AND name IS NOT NULL
    ON CONFLICT (user_id, profile, id) DO UPDATE SET display_name = EXCLUDED.display_name,
      remote_present = true, remote_favorite = EXCLUDED.remote_favorite, roster_revision = EXCLUDED.roster_revision
    WHERE (account_decks.display_name, account_decks.remote_present, account_decks.remote_favorite, account_decks.roster_revision)
      IS DISTINCT FROM (EXCLUDED.display_name, true, EXCLUDED.remote_favorite, EXCLUDED.roster_revision)`, args);
  await client.query(`UPDATE account_decks d SET remote_present = false, remote_favorite = false
    WHERE user_id = $1 AND profile = $2 AND (remote_present OR remote_favorite) AND NOT EXISTS (
      SELECT 1 FROM account_sync_inventory i WHERE i.user_id = $1 AND i.profile = $2 AND i.sync_run = $3
        AND i.id = d.id AND i.name IS NOT NULL)`, args);
  await client.query(`UPDATE account_workspaces SET sync_roster_loaded = true
    WHERE user_id = $1 AND profile = $2 AND sync_run = $3`, args);
}

export async function advanceAccountSync(userId: string): Promise<AccountSyncProgress> {
  return advance(userId);
}

async function advance(userId: string, expected?: Run, deadline?: number): Promise<AccountSyncProgress> {
  const result = await withMoxfieldSyncLock(async client => {
    const { rows: [state] } = await client.query<State>(`SELECT profile, sync_run AS "syncRun",
      sync_pins_loaded AS pins, sync_roster_loaded AS loaded, sync_page AS page,
      sync_total_pages AS pages, sync_total_results AS results,
      (next_sync_at IS NULL OR next_sync_at <= now()) AS ready FROM account_workspaces
      WHERE user_id = $1 AND sync_run IS NOT NULL`, [userId]);
    if (!state || (expected && (expected.profile !== state.profile || expected.syncRun !== state.syncRun))) return empty('unavailable');
    if (!state.ready) return progress(client, userId, state, 'limited');
    try {
      if (!state.pins) {
        if (!await reserveStep(client, deadline)) return progress(client, userId, state, 'limited');
        const pins = await fetchAccountFavorites(state.profile);
        return (await commit(userId, state, async transaction => {
          // Remove staging from previous generations only after the guarded row lock is acquired.
          await transaction.query(`DELETE FROM account_sync_inventory WHERE user_id = $1`, [userId]);
          await transaction.query(`INSERT INTO account_sync_inventory (user_id, profile, sync_run, id, name, pinned)
            SELECT $1, $2, $3, id, name, true FROM jsonb_to_recordset($4::jsonb) AS x(id text, name text)`,
          [userId, state.profile, state.syncRun, JSON.stringify(pins)]);
          await transaction.query(`UPDATE account_workspaces SET sync_pins_loaded = true
            WHERE user_id = $1 AND profile = $2 AND sync_run = $3`, [userId, state.profile, state.syncRun]);
          await checkpoint(transaction, userId, state);
          return progress(transaction, userId, state, 'running');
        })) ?? empty('unavailable');
      }
      if (!state.loaded) {
        if (!await reserveStep(client, deadline)) return progress(client, userId, state, 'limited');
        const page = await fetchAccountInventoryPage(state.profile, state.page);
        if ((state.pages !== null && (state.pages !== page.totalPages || state.results !== page.totalResults))
          || new Set(page.observedIds).size !== page.observedIds.length)
          throw new SourceError('Inventory pagination changed. The saved collection was retained.');
        return (await commit(userId, state, async transaction => {
          const args = [userId, state.profile, state.syncRun];
          const { rowCount } = await transaction.query(`SELECT 1 FROM account_sync_inventory
            WHERE user_id = $1 AND profile = $2 AND sync_run = $3 AND observed AND id = ANY($4::text[])`, [...args, page.observedIds]);
          if (rowCount) throw new SourceError('Inventory contains duplicate pages. The saved collection was retained.');
          const decks = new Map(page.decks.map(deck => [deck.id, deck]));
          const incoming = page.observedIds.map(id => ({ id, name: decks.get(id)?.name ?? null, revision: decks.get(id)?.revision ?? null }));
          await transaction.query(`INSERT INTO account_sync_inventory (user_id, profile, sync_run, id, name, revision, observed)
            SELECT $1, $2, $3, id, name, revision, true FROM jsonb_to_recordset($4::jsonb) AS x(id text, name text, revision text)
            ON CONFLICT (user_id, profile, sync_run, id) DO UPDATE SET
              name = EXCLUDED.name, revision = EXCLUDED.revision, observed = true,
              pinned = account_sync_inventory.pinned AND EXCLUDED.name IS NOT NULL`, [...args, JSON.stringify(incoming)]);
          await transaction.query(`UPDATE account_workspaces SET sync_page = sync_page + 1,
            sync_total_pages = $4, sync_total_results = $5 WHERE user_id = $1 AND profile = $2 AND sync_run = $3`,
          [...args, page.totalPages, page.totalResults]);
          if (state.page >= page.totalPages) await reconcile(transaction, userId, state, page.totalResults);
          await checkpoint(transaction, userId, state);
          return progress(transaction, userId, state, 'running');
        })) ?? empty('unavailable');
      }
      const { rows: [deck] } = await client.query<{ id: string; cached: Card[]; revision: string | null; reuse: boolean }>(`SELECT d.id,
        coalesce(d.remote_snapshot->'cards', d.imported_snapshot->'cards', '[]'::jsonb) AS cached,
        d.roster_revision AS revision, (d.remote_snapshot IS NOT NULL AND d.last_error IS NULL AND
          d.roster_revision IS NOT NULL AND d.roster_revision = d.remote_revision AND
          d.last_success > now() - interval '7 days') AS reuse
        FROM account_decks d WHERE d.user_id = $1 AND d.profile = $2 AND d.remote_present
          AND d.attempted_run IS DISTINCT FROM $3::uuid ORDER BY d.added_at, d.id LIMIT 1`,
      [userId, state.profile, state.syncRun]);
      if (!deck) return (await commit(userId, state, async transaction => {
        const complete = await progress(transaction, userId, state, 'complete');
        await transaction.query(`UPDATE account_workspaces SET sync_run = NULL, sync_roster_loaded = false,
          last_sync_at = now(), sync_error = $4, sync_failures = 0, next_sync_at = now() + interval '60 seconds',
          next_auto_sync_at = CASE WHEN $5::int >= 1440 THEN
            date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + $5 * interval '1 minute'
            ELSE now() + $5 * interval '1 minute' END
          WHERE user_id = $1 AND profile = $2 AND sync_run = $3`,
        [userId, state.profile, state.syncRun, complete.failed > 0, syncMinutes()]);
        await transaction.query(`DELETE FROM account_sync_inventory WHERE user_id = $1 AND profile = $2 AND sync_run = $3`,
          [userId, state.profile, state.syncRun]);
        return complete;
      })) ?? empty('unavailable');
      if (deck.reuse) return (await commit(userId, state, async transaction => {
        await transaction.query(`UPDATE account_decks SET attempted_run = $3 WHERE user_id = $1 AND profile = $2 AND id = $4`,
          [userId, state.profile, state.syncRun, deck.id]);
        return progress(transaction, userId, state, 'running');
      })) ?? empty('unavailable');
      if (!await reserveStep(client, deadline)) return progress(client, userId, state, 'limited');
      let fetched;
      try {
        fetched = await fetchAccountDeck(state.profile, deck.id);
      } catch (error) {
        if (!(error instanceof SourceError) || !/HTTP (?:403|404)\.|does not belong|requires a public deck|excludes packages/.test(error.message)) throw error;
        return (await commit(userId, state, async transaction => {
          await transaction.query(`UPDATE account_decks SET last_attempt = now(), last_error = $5, attempted_run = $3,
            remote_present = false, remote_favorite = false WHERE user_id = $1 AND profile = $2 AND id = $4`,
          [userId, state.profile, state.syncRun, deck.id, error.message]);
          return progress(transaction, userId, state, 'running');
        })) ?? empty('unavailable');
      }
      // CAS before enrichment prevents obsolete generations from doing metadata work.
      if (!await commit(userId, state, async () => true)) return empty('unavailable');
      const snapshot = await enrichCardMetadata(fetched, { cachedCards: deck.cached, maxLookups: 300 });
      return (await commit(userId, state, async transaction => {
        await transaction.query(`UPDATE account_decks SET last_attempt = now(), last_error = NULL, attempted_run = $3,
          remote_snapshot = CASE WHEN remote_snapshot IS DISTINCT FROM $5::jsonb THEN $5::jsonb ELSE remote_snapshot END,
          remote_revision = $6, last_success = now() WHERE user_id = $1 AND profile = $2 AND id = $4 AND remote_present`,
        [userId, state.profile, state.syncRun, deck.id, snapshot, deck.revision]);
        await checkpoint(transaction, userId, state);
        return progress(transaction, userId, state, 'running');
      })) ?? empty('unavailable');
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      if (await recordBackoff(client, error)) return progress(client, userId, state, 'limited');
      const invalidRoster = !state.loaded && !/HTTP 5\d\d\.|timed out|could not be read/.test(error.message);
      return retry(userId, state, invalidRoster);
    }
  });
  if (result) return result;
  const workspace = await getAccountWorkspace(userId);
  return workspace?.syncRun ? progress(db(), userId, { profile: workspace.profile, syncRun: workspace.syncRun }, 'busy') : empty('unavailable');
}

async function reserveStep(client: Pick<PoolClient, 'query'>, deadline?: number) {
  if (deadline !== undefined) {
    const { rows: [state] } = await client.query<{ ready: boolean }>(`SELECT
      coalesce(upstream_next_request_at <= clock_timestamp() + $1 * interval '1 millisecond', true) AS ready
      FROM dashboard_settings`, [Math.max(0, deadline - Date.now())]);
    if (!state?.ready || Date.now() >= deadline) return false;
  }
  return reserveRequest(client);
}

export type ScheduledAccountSyncResult = {
  status: 'disabled' | 'idle' | 'budget' | 'busy' | 'limited';
  steps: number; started: number; completed: number; failed: number;
};

/** Durable, bounded ticks; targeted kicks use precisely the same due/backoff guards. */
export async function runScheduledAccountSync(userId?: string): Promise<ScheduledAccountSyncResult> {
  const summary: ScheduledAccountSyncResult = { status: 'budget', steps: 0, started: 0, completed: 0, failed: 0 };
  const deadline = Date.now() + 30_000;
  const visited: string[] = [];
  while (summary.steps < 20 && Date.now() < deadline) {
    const { rows: [due] } = await db().query<{ userId: string; profile: string; syncRun: string | null }>(`SELECT
      user_id AS "userId", profile, sync_run AS "syncRun" FROM account_workspaces
      WHERE ($1::text IS NULL OR user_id = $1) AND NOT (user_id = ANY($2::text[]))
        AND profile ~ '^[A-Za-z0-9_.-]{1,100}$' AND profile ~ '[A-Za-z0-9]'
        AND (next_sync_at IS NULL OR next_sync_at <= now())
        AND (sync_run IS NOT NULL OR next_auto_sync_at IS NULL OR next_auto_sync_at <= now())
      ORDER BY next_auto_sync_at ASC NULLS FIRST, user_id LIMIT 1`, [userId ?? null, visited]);
    if (!due) { summary.status = 'idle'; break; }
    visited.push(due.userId);
    let syncRun = due.syncRun;
    if (!syncRun) {
      const { rows: [started] } = await db().query<{ syncRun: string }>(`UPDATE account_workspaces
        SET sync_run = gen_random_uuid(), sync_roster_loaded = false, sync_pins_loaded = false,
          sync_page = 1, sync_total_pages = NULL, sync_total_results = NULL, sync_failures = 0
        WHERE user_id = $1 AND profile = $2 AND sync_run IS NULL
          AND (next_sync_at IS NULL OR next_sync_at <= now())
          AND (next_auto_sync_at IS NULL OR next_auto_sync_at <= now())
        RETURNING sync_run AS "syncRun"`, [due.userId, due.profile]);
      if (!started) continue;
      syncRun = started.syncRun;
      summary.started++;
    }
    for (let step = 0; step < 7 && summary.steps < 20 && Date.now() < deadline; step++) {
      const result = await advance(due.userId, { profile: due.profile, syncRun }, deadline);
      summary.steps++;
      if (result.status === 'complete') summary.completed++;
      if (result.status === 'failed') summary.failed++;
      if (result.status === 'busy' || result.status === 'limited') {
        summary.status = result.status;
        return summary;
      }
      if (result.status !== 'running') break;
    }
  }
  return summary;
}
