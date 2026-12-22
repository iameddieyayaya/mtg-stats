import type { PoolClient } from 'pg';
import { db, parseProfile } from './store';
import type { Snapshot, TrackedDeck } from './types';

type Workspace = {
  profile: string; syncRun: string | null; syncRosterLoaded: boolean; lastSyncAt: string | null;
  syncError: boolean; retryWaiting: boolean;
};
type DeckRecord = Omit<TrackedDeck, 'importedAt' | 'lastSuccess' | 'lastAttempt'> & {
  importedAt: Date | null; lastSuccess: Date | null; lastAttempt: Date | null;
};

const favoriteDecks = `SELECT d.id, d.display_name AS "displayName", NULL AS strategy,
  false AS paused, (d.manual_favorite OR d.remote_favorite) AS "isFavorite",
  CASE WHEN d.remote_present THEN d.remote_snapshot ELSE NULL END AS "remoteSnapshot",
  d.imported_snapshot AS "importedSnapshot", d.imported_at AS "importedAt",
  d.last_success AS "lastSuccess", d.last_error AS "lastError", d.last_attempt AS "lastAttempt"
  FROM account_workspaces w JOIN account_decks d ON d.user_id = w.user_id AND d.profile = w.profile
  WHERE w.user_id = $1`;

function serializeDeck(row: DeckRecord): TrackedDeck {
  return { ...row, importedAt: row.importedAt?.toISOString() ?? null, lastSuccess: row.lastSuccess?.toISOString() ?? null,
    lastAttempt: row.lastAttempt?.toISOString() ?? null };
}

export async function connectAccountProfile(userId: string, profile: string) {
  profile = parseProfile(profile);
  await db().query(`INSERT INTO account_workspaces (user_id, profile, sync_run) VALUES ($1, lower($2), gen_random_uuid())
    ON CONFLICT (user_id) DO UPDATE SET profile = EXCLUDED.profile, sync_run = gen_random_uuid(),
      sync_roster_loaded = false, sync_pins_loaded = false, sync_page = 1,
      sync_total_pages = NULL, sync_total_results = NULL, sync_failures = 0, sync_error = false,
      last_sync_at = NULL, next_sync_at = NULL, next_auto_sync_at = NULL
    WHERE account_workspaces.profile <> EXCLUDED.profile`, [userId, profile]);
}

export async function getAccountWorkspace(userId: string): Promise<Workspace | null> {
  const { rows } = await db().query<Omit<Workspace, 'lastSyncAt'> & { lastSyncAt: Date | null }>(`SELECT profile,
    sync_run AS "syncRun", sync_roster_loaded AS "syncRosterLoaded", last_sync_at AS "lastSyncAt", sync_error AS "syncError",
    coalesce(sync_error AND sync_run IS NOT NULL AND next_sync_at > now(), false) AS "retryWaiting"
    FROM account_workspaces WHERE user_id = $1`, [userId]);
  return rows[0] ? { ...rows[0], lastSyncAt: rows[0].lastSyncAt?.toISOString() ?? null } : null;
}

export async function listAccountDecks(userId: string, expectedProfile?: string, view: 'favorites' | 'all' = 'favorites'): Promise<TrackedDeck[]> {
  const { rows } = await db().query<DeckRecord>(`${favoriteDecks}
    AND ${view === 'all' ? '(d.remote_present OR d.imported_snapshot IS NOT NULL)' : '(d.manual_favorite OR d.remote_favorite)'}
    AND ($2::text IS NULL OR w.profile = $2) ORDER BY d.added_at, d.id`, [userId, expectedProfile ?? null]);
  return rows.map(serializeDeck);
}

export async function getAccountCollectionCounts(userId: string, expectedProfile?: string): Promise<{ all: number; favorites: number }> {
  const { rows: [counts] } = await db().query<{ all: number; favorites: number }>(`SELECT
    count(*) FILTER (WHERE d.remote_present OR d.imported_snapshot IS NOT NULL)::int AS "all",
    count(*) FILTER (WHERE d.manual_favorite OR d.remote_favorite)::int AS favorites
    FROM account_workspaces w JOIN account_decks d ON d.user_id = w.user_id AND d.profile = w.profile
    WHERE w.user_id = $1 AND ($2::text IS NULL OR w.profile = $2)`, [userId, expectedProfile ?? null]);
  return counts;
}

export async function getAccountDeck(userId: string, id: string, expectedProfile?: string): Promise<TrackedDeck | null> {
  const { rows } = await db().query<DeckRecord>(`${favoriteDecks} AND (d.remote_present OR d.imported_snapshot IS NOT NULL)
    AND d.id = $2 AND ($3::text IS NULL OR w.profile = $3)`, [userId, id, expectedProfile ?? null]);
  return rows[0] ? serializeDeck(rows[0]) : null;
}

export async function claimAccountImport(userId: string, profile: string): Promise<string | null> {
  const { rows } = await db().query<{ token: string }>(`UPDATE account_workspaces
    SET next_import_at = now() + interval '10 seconds'
    WHERE user_id = $1 AND profile = $2 AND (next_import_at IS NULL OR next_import_at <= now())
    RETURNING next_import_at::text AS token`, [userId, profile]);
  return rows[0]?.token ?? null;
}

/** Recheck the captured workspace while holding its row lock; no upstream I/O in write. */
export async function commitAccountWorkspace<T>(userId: string, profile: string,
  guard: { importToken: string } | { syncRun: string }, write: (client: PoolClient) => Promise<T>): Promise<T | null> {
  const client = await db().connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const current = await client.query(`SELECT 1 FROM account_workspaces WHERE user_id = $1 AND profile = $2 AND
      ${'importToken' in guard ? 'next_import_at = $3::timestamptz' : 'sync_run = $3::uuid'} FOR UPDATE`,
    [userId, profile, 'importToken' in guard ? guard.importToken : guard.syncRun]);
    const result = current.rowCount ? await write(client) : null;
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function saveAccountImport(userId: string, profile: string, token: string, id: string, snapshot: Snapshot) {
  return (await commitAccountWorkspace(userId, profile, { importToken: token }, async client => {
    await client.query(`INSERT INTO account_decks (user_id, profile, id, manual_favorite, imported_snapshot, imported_at)
      VALUES ($1, $2, $3, true, $4, now()) ON CONFLICT (user_id, profile, id) DO UPDATE
      SET manual_favorite = true, imported_snapshot = EXCLUDED.imported_snapshot, imported_at = EXCLUDED.imported_at`,
    [userId, profile, id, snapshot]);
    return true;
  })) ?? false;
}
