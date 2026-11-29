import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { enrichCardMetadata } from './card-metadata';
import { db, reconcileFavorites } from './store';
import { fetchDeck, fetchFavorites, fetchProfile, SourceError, sourceStatus } from './source';
import type { Card } from './types';

type Mode = 'scheduled' | 'all' | 'deck' | 'discover';
export type SyncResult = {
  status: 'done' | 'busy' | 'disabled' | 'limited' | 'idle' | 'not-favorite' | 'favorites-unavailable';
  refreshed: number;
  failed: number;
  discovered: boolean;
  favorites?: { added: number; removed: number };
};
const LOCK_ID = 542801;
const LOCK_SCOPE = 1;

async function reserveRequest(client: PoolClient) {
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

async function recordBackoff(client: PoolClient, error: unknown) {
  if (!(error instanceof SourceError) || !error.retryAt) return false;
  await client.query('UPDATE dashboard_settings SET upstream_blocked_until = greatest(upstream_blocked_until, $1)', [error.retryAt]);
  return true;
}

export async function runSync(mode: Mode, id?: string): Promise<SyncResult> {
  const result: SyncResult = { status: 'idle', refreshed: 0, failed: 0, discovered: false };
  if (mode === 'deck' && !(await db().query('SELECT 1 FROM tracked_decks WHERE id = $1 AND is_favorite', [id])).rowCount) {
    return { ...result, status: 'not-favorite' };
  }
  const source = sourceStatus();
  const needsDecks = source.refresh && mode !== 'discover';
  const needsDiscovery = mode === 'scheduled' || mode === 'discover';
  if (!needsDecks && !needsDiscovery) return { ...result, status: 'disabled' };

  const client = await db().connect();
  let locked = false;
  let broken = false;
  try {
    const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS locked', [LOCK_ID, LOCK_SCOPE]);
    locked = lock.rows[0].locked;
    if (!locked) return { ...result, status: 'busy' };
    const { rows: [settings] } = await client.query<{
      profile: string; profile_token: string; scheduled: boolean; discovery_due: boolean; favorites_due: boolean;
    }>(`SELECT profile, profile_token, scheduled,
      coalesce(discovery_attempt_clock + interval_minutes * interval '1 minute' <= now(), true) AS discovery_due,
      coalesce(favorites_attempt_clock + interval_minutes * interval '1 minute' <= now(), true) AS favorites_due FROM dashboard_settings`);
    if (mode === 'scheduled' && !settings.scheduled) return result;
    const discoveryEnabled = needsDiscovery && sourceStatus(settings.profile).discovery;
    if (!needsDecks && !discoveryEnabled) return { ...result, status: 'disabled' };
    if (source.favorites && (mode === 'all' || (mode === 'scheduled' && settings.favorites_due))) {
      if (!await reserveRequest(client)) return { ...result, status: 'limited' };
      try {
        result.favorites = await reconcileFavorites(client, await fetchFavorites());
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        if (await recordBackoff(client, error)) return { ...result, status: 'limited' };
        await client.query('UPDATE dashboard_settings SET favorites_attempt_clock = now()');
        return { ...result, status: 'favorites-unavailable' };
      }
    }
    const targets = needsDecks ? (await client.query<{ id: string; tracking_token: string }>(`SELECT id, tracking_token FROM tracked_decks, dashboard_settings
      WHERE is_favorite AND CASE WHEN $1 = 'deck' THEN id = $2 ELSE NOT paused END
      AND ($1 <> 'scheduled' OR attempt_clock IS NULL OR attempt_clock + interval_minutes * interval '1 minute' <= now())
      ORDER BY attempt_clock NULLS FIRST, added_at, id`, [mode, id ?? null])).rows : [];
    const discover = discoveryEnabled && (mode === 'discover' || settings.discovery_due);
    if (!targets.length && !discover && !result.favorites) return result;

    for (const deck of targets) {
      if (!await reserveRequest(client)) { result.status = 'limited'; return result; }
      const started = await client.query<{ cached_cards: Card[] }>(`UPDATE tracked_decks SET last_attempt = now()
        WHERE tracking_token = $1 AND is_favorite AND ($2 OR NOT paused)
        RETURNING coalesce(remote_snapshot->'cards', imported_snapshot->'cards', '[]'::jsonb) AS cached_cards`, [deck.tracking_token, mode === 'deck']);
      if (!started.rowCount) continue;
      if (!result.refreshed && !result.failed) await client.query('UPDATE dashboard_settings SET last_run = now()');
      try {
        const snapshot = await enrichCardMetadata(await fetchDeck(deck.id), { cachedCards: started.rows[0].cached_cards });
        const saved = await client.query(`UPDATE tracked_decks SET remote_snapshot = $2, last_success = now(), last_error = NULL,
          attempt_clock = last_attempt WHERE tracking_token = $1`, [deck.tracking_token, JSON.stringify(snapshot)]);
        if (saved.rowCount) {
          result.refreshed++;
          await client.query('UPDATE dashboard_settings SET last_success = now()');
        }
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        const limited = await recordBackoff(client, error);
        await client.query(`UPDATE tracked_decks SET last_error = $2,
          attempt_clock = CASE WHEN $3 THEN attempt_clock ELSE last_attempt END WHERE tracking_token = $1`, [deck.tracking_token, error.message, limited]);
        result.failed++;
        if (limited) { result.status = 'limited'; return result; }
      }
    }

    if (discover) {
      if (!await reserveRequest(client)) { result.status = 'limited'; return result; }
      try {
        const decks = await fetchProfile(settings.profile, async () => {
          if (!await reserveRequest(client)) throw new SourceError('Moxfield discovery paused during the upstream retry window.');
        });
        const saved = await client.query(`UPDATE dashboard_settings SET discovered_decks = $1, discovery_checked_at = now(),
          discovery_attempt_clock = now(), discovery_error = NULL WHERE profile = $2 AND profile_token = $3`,
        [JSON.stringify(decks), settings.profile, settings.profile_token]);
        result.discovered = saved.rowCount === 1;
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        const limited = await recordBackoff(client, error);
        const saved = await client.query(`UPDATE dashboard_settings SET discovery_checked_at = now(), discovery_error = $1,
          discovery_attempt_clock = CASE WHEN $2 THEN discovery_attempt_clock ELSE now() END WHERE profile = $3 AND profile_token = $4`,
        [error.message, limited, settings.profile, settings.profile_token]);
        if (saved.rowCount) result.failed++;
        if (limited) { result.status = 'limited'; return result; }
      }
    }
    result.status = 'done';
    return result;
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock($1, $2)', [LOCK_ID, LOCK_SCOPE]); }
      catch { broken = true; }
    }
    client.release(broken);
  }
}
