import pg from 'pg';
import { DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES, PROFILE, type COUNT_ROLES, type OTHER_TAG_COLUMNS, type DeckSummary, type Discovery, type Mappings, type ScoringRules, type Settings, type Snapshot, type TrackedDeck } from './types';
import { discoveryScope, sourceStatus } from './source';

const globalDb = globalThis as typeof globalThis & { mtgPool?: pg.Pool };
export function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  return globalDb.mtgPool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8, connectionTimeoutMillis: 5000 });
}

export const isDeckId = (id: string) => /^[A-Za-z0-9_-]{22}$/.test(id);

export function parseDeckUrl(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('Paste a full Moxfield deck URL.'); }
  const match = /^\/decks\/([A-Za-z0-9_-]{22})\/?$/.exec(url.pathname);
  if (!['https:', 'http:'].includes(url.protocol) || !['moxfield.com', 'www.moxfield.com'].includes(url.host) || url.username || url.password || !match) {
    throw new Error('Paste a Moxfield link like https://moxfield.com/decks/<deck ID>.');
  }
  return match[1];
}

export function parseProfile(value: string) {
  let profile = value.trim();
  if (/^https?:\/\//i.test(profile)) {
    let url: URL;
    try { url = new URL(profile); } catch { throw new Error('Enter a Moxfield username or profile URL.'); }
    const match = /^\/users\/([^/]+)\/?$/.exec(url.pathname);
    if (!['moxfield.com', 'www.moxfield.com'].includes(url.host) || url.username || url.password || !match) {
      throw new Error('Use a Moxfield profile URL like https://moxfield.com/users/<username>.');
    }
    profile = match[1];
  }
  try { profile = decodeURIComponent(profile); } catch { throw new Error('The profile username contains invalid encoding.'); }
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(profile) || !/[A-Za-z0-9]/.test(profile)) {
    throw new Error('Enter a valid Moxfield username (letters, numbers, dots, underscores or hyphens).');
  }
  return profile;
}

export async function saveProfile(value: string) {
  const profile = parseProfile(value);
  const result = await db().query(`UPDATE dashboard_settings SET profile = $1, profile_token = gen_random_uuid(),
    discovered_decks = '[]'::jsonb, discovery_checked_at = NULL, discovery_attempt_clock = NULL, discovery_error = NULL
    WHERE profile <> $1`, [profile]);
  return result.rowCount === 1;
}

type DeckRecord = Omit<TrackedDeck, 'importedAt' | 'lastSuccess' | 'lastAttempt'> & { importedAt: Date | null; lastSuccess: Date | null; lastAttempt: Date | null };
const deckFields = `id, display_name AS "displayName", strategy, paused, is_favorite AS "isFavorite",
  remote_snapshot AS "remoteSnapshot", imported_snapshot AS "importedSnapshot", imported_at AS "importedAt",
  last_success AS "lastSuccess", last_error AS "lastError", last_attempt AS "lastAttempt"`;

function serializeDeck(row: DeckRecord): TrackedDeck {
  return { ...row, importedAt: row.importedAt?.toISOString() ?? null, lastSuccess: row.lastSuccess?.toISOString() ?? null, lastAttempt: row.lastAttempt?.toISOString() ?? null };
}

export async function listTracked() {
  const result = await db().query<DeckRecord>(`SELECT ${deckFields} FROM tracked_decks ORDER BY added_at, id`);
  return result.rows.map(serializeDeck);
}

export async function getTracked(id: string) {
  const result = await db().query<DeckRecord>(`SELECT ${deckFields} FROM tracked_decks WHERE id = $1`, [id]);
  return result.rows[0] ? serializeDeck(result.rows[0]) : null;
}

export async function trackDeck(url: string) {
  const id = parseDeckUrl(url);
  const result = await db().query(`INSERT INTO tracked_decks (id, display_name, is_favorite)
    VALUES ($1, (SELECT deck->>'name' FROM dashboard_settings, jsonb_array_elements(discovered_decks) AS deck
      WHERE lower(profile) = lower($2) AND deck->>'id' = $1 LIMIT 1), true)
    ON CONFLICT (id) DO NOTHING`, [id, PROFILE]);
  return { id, added: result.rowCount === 1 };
}

export function parseFavoriteUrls(value: string) {
  const ids = new Set<string>();
  for (const [index, line] of value.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try { ids.add(parseDeckUrl(line)); }
    catch (cause) { throw new Error(`Line ${index + 1}: ${cause instanceof Error ? cause.message : 'Invalid deck URL.'}`); }
  }
  if (!ids.size) throw new Error('Paste at least one Moxfield Favorites URL.');
  return [...ids];
}

export async function importFavorites(value: string) {
  const ids = parseFavoriteUrls(value);
  const result = await db().query(`INSERT INTO tracked_decks (id, display_name, is_favorite)
    SELECT wanted.id, listing.name, true FROM unnest($1::text[]) AS wanted(id)
    LEFT JOIN LATERAL (
      SELECT deck->>'name' AS name FROM dashboard_settings, jsonb_array_elements(discovered_decks) AS deck
      WHERE lower(profile) = lower($2) AND deck->>'id' = wanted.id LIMIT 1
    ) listing ON true
    ON CONFLICT (id) DO UPDATE SET is_favorite = true WHERE NOT tracked_decks.is_favorite`, [ids, PROFILE]);
  return { requested: ids.length, changed: result.rowCount ?? 0 };
}

export async function reconcileFavorites(client: Pick<pg.PoolClient, 'query'>, decks: DeckSummary[]) {
  const { rows: [counts] } = await client.query<{ added: number; removed: number }>(`WITH
    incoming AS MATERIALIZED (SELECT id, name FROM jsonb_to_recordset($1::jsonb) AS deck(id text, name text)),
    favorited AS (
      INSERT INTO tracked_decks (id, display_name, is_favorite)
      SELECT id, name, true FROM incoming
      ON CONFLICT (id) DO UPDATE SET is_favorite = true WHERE NOT tracked_decks.is_favorite
      RETURNING id
    ), unfavorited AS (
      UPDATE tracked_decks t SET is_favorite = false
      WHERE is_favorite AND NOT EXISTS (SELECT FROM incoming i WHERE i.id = t.id)
      RETURNING id
    ), checked AS (
      UPDATE dashboard_settings SET favorites_attempt_clock = now()
    )
    SELECT (SELECT count(*)::int FROM favorited) AS added, (SELECT count(*)::int FROM unfavorited) AS removed`,
  [JSON.stringify(decks)]);
  return counts;
}

export async function favoriteDiscoveredDeck(id: string) {
  const result = await db().query(`WITH current_profile AS MATERIALIZED (
    SELECT discovered_decks FROM dashboard_settings WHERE lower(profile) = lower($2) FOR SHARE
  )
  INSERT INTO tracked_decks (id, display_name, is_favorite)
    SELECT deck.id, deck.name, true FROM current_profile
    CROSS JOIN LATERAL jsonb_to_recordset(discovered_decks) AS deck(id text, name text)
    WHERE deck.id = $1
    ON CONFLICT (id) DO UPDATE SET is_favorite = true`, [id, PROFILE]);
  return result.rowCount === 1;
}

export async function setFavorite(id: string, favorite: boolean) {
  const result = await db().query('UPDATE tracked_decks SET is_favorite = $2 WHERE id = $1', [id, favorite]);
  return result.rowCount === 1;
}

export async function removeDeck(id: string) {
  const result = await db().query('DELETE FROM tracked_decks WHERE id = $1', [id]);
  return result.rowCount === 1;
}

export async function setPaused(id: string, paused: boolean) {
  const result = await db().query('UPDATE tracked_decks SET paused = $2 WHERE id = $1', [id, paused]);
  return result.rowCount === 1;
}

export async function saveStrategy(id: string, strategy: string | null) {
  const result = await db().query('UPDATE tracked_decks SET strategy = $2 WHERE id = $1', [id, strategy]);
  return result.rowCount === 1;
}

export async function saveImport(id: string, snapshot: Snapshot) {
  const result = await db().query('UPDATE tracked_decks SET imported_snapshot = $2, imported_at = now() WHERE id = $1', [id, JSON.stringify(snapshot)]);
  return result.rowCount === 1;
}

export async function saveSchedule(scheduled: boolean, intervalMinutes: number) {
  await db().query('UPDATE dashboard_settings SET scheduled = $1, interval_minutes = $2', [scheduled, intervalMinutes]);
}

export async function saveMappings(mappings: Pick<Mappings, (typeof OTHER_TAG_COLUMNS)[number]>) {
  await db().query('UPDATE dashboard_settings SET mappings = coalesce(mappings, $1::jsonb) || $2::jsonb', [DEFAULT_MAPPINGS, mappings]);
}

// Called only by the owner-authorized settings action. Both editors save atomically.
export async function saveScoringRules(rules: ScoringRules, counts: Pick<Mappings, (typeof COUNT_ROLES)[number]>) {
  await db().query('UPDATE dashboard_settings SET scoring_rules = $1, mappings = coalesce(mappings, $2::jsonb) || $3::jsonb', [rules, DEFAULT_MAPPINGS, counts]);
}

export async function getSettings(profileEnabled = true, refreshEnabled = sourceStatus().refresh): Promise<{ settings: Settings; discovery: Discovery }> {
  const discovery = discoveryScope();
  const { rows: [row] } = await db().query<{
    profile: string; interval_minutes: number; scheduled: boolean; mappings: Mappings | null; last_run: Date | null; last_success: Date | null;
    scoring_rules?: Partial<ScoringRules> | null;
    discovered_decks: DeckSummary[]; discovery_checked_at: Date | null; discovery_error: string | null; next_run: Date | null;
  }>(`SELECT s.*,
    CASE WHEN scheduled AND next_target IS NOT NULL THEN greatest(next_target, upstream_blocked_until) END AS next_run
    FROM dashboard_settings s CROSS JOIN LATERAL (
      SELECT min(due) AS next_target FROM (
        SELECT coalesce(attempt_clock + interval_minutes * interval '1 minute', now()) AS due FROM tracked_decks WHERE is_favorite AND NOT paused AND $2
        UNION ALL
        SELECT coalesce(discovery_attempt_clock + interval_minutes * interval '1 minute', now())
          WHERE $1 AND ($3 OR ($4 AND lower(profile) = lower($5)) OR lower(profile) = lower($6))
        UNION ALL
        SELECT coalesce(favorites_attempt_clock + interval_minutes * interval '1 minute', now()) WHERE $7
      ) targets
    ) schedule`, [profileEnabled, refreshEnabled, discovery.anyProfile, discovery.defaultProfile, PROFILE, discovery.direct, sourceStatus().favorites]);
  return {
    settings: { profile: row.profile, intervalMinutes: row.interval_minutes, scheduled: row.scheduled, mappings: row.mappings ?? DEFAULT_MAPPINGS, scoringRules: { ...DEFAULT_SCORING_RULES, ...row.scoring_rules }, lastRun: row.last_run?.toISOString() ?? null, lastSuccess: row.last_success?.toISOString() ?? null, nextRun: row.next_run?.toISOString() ?? null },
    discovery: { decks: row.discovered_decks, checkedAt: row.discovery_checked_at?.toISOString() ?? null, error: row.discovery_error },
  };
}
