import type { PoolClient } from 'pg';
import { analyzerCommanderCount, analyzerDeck } from './analyzer-deck';
import { analyzerProviders, type AnalyzerProvider } from './analyzer-providers';
import { ANALYZER_IDS, analyzerAccepts, type AnalyzerField, type AnalyzerId, type AnalyzerMode, type AnalyzerReport, type AnalyzerScope, type AnalyzerSetting, type AnalyzerSummary } from './analyzer-types';
import { db } from './store';
import type { Snapshot, TrackedDeck } from './types';

export function analyzerScopeKey(scope: AnalyzerScope) {
  return scope.kind === 'legacy' ? 'legacy' : `account:${scope.userId}:${scope.profile}`;
}

export async function analyzerTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

function byProvider<T>(project: (id: AnalyzerId) => T): Record<AnalyzerId, T> {
  return Object.fromEntries(ANALYZER_IDS.map(id => [id, project(id)])) as Record<AnalyzerId, T>;
}

// Account state is only readable for the still-connected profile. Legacy access is checked by its routes.
const activeScope = `($1 = 'legacy' OR EXISTS (SELECT 1 FROM account_workspaces w WHERE 'account:' || w.user_id || ':' || w.profile = $1))`;

async function consentedModes(scopeKey: string) {
  const { rows } = await db().query<{ provider: AnalyzerId; mode: AnalyzerMode }>(
    `SELECT provider, mode FROM analyzer_consents WHERE scope_key = $1 AND ${activeScope}`, [scopeKey],
  );
  return new Set(rows.map(row => `${row.provider}:${row.mode}`));
}

function currentSettings(providers: Record<AnalyzerId, AnalyzerProvider>, granted: Set<string>) {
  return byProvider<AnalyzerSetting>(id => {
    const provider = providers[id];
    return {
      mode: provider.mode,
      consented: provider.mode !== null && granted.has(`${id}:${provider.mode}`),
      hasConsent: granted.has(`${id}:live`) || granted.has(`${id}:mock`),
      message: provider.mode === null ? provider.message : null,
    };
  });
}

export async function readAnalyzerSettings(scope: AnalyzerScope) {
  return currentSettings(analyzerProviders(), await consentedModes(analyzerScopeKey(scope)));
}

export async function setAnalyzerConsent(scope: AnalyzerScope, provider: AnalyzerId, granted: boolean): Promise<boolean> {
  const key = analyzerScopeKey(scope);
  if (!granted) {
    const result = await db().query(`DELETE FROM analyzer_consents WHERE scope_key = $1 AND provider = $2 AND ${activeScope}`, [key, provider]);
    return !!result.rowCount;
  }
  const { mode } = analyzerProviders()[provider];
  if (!mode) return false;
  // Grant and publish existing work atomically. A duplicate grant must not repeat completed runs.
  const result = await db().query(`WITH grant_consent AS (
    INSERT INTO analyzer_consents (scope_key, provider, mode, account_user_id, profile)
    SELECT $1, $2, $3, $4, $5 WHERE ${activeScope}
    ON CONFLICT DO NOTHING RETURNING scope_key
  ), publish_changes AS (
    INSERT INTO analyzer_changes (scope_key, deck_id)
    SELECT d.scope_key, d.deck_id FROM analyzer_saved_decks d JOIN grant_consent c USING (scope_key)
    WHERE d.snapshot IS NOT NULL
    ON CONFLICT (scope_key, deck_id) DO UPDATE SET changed_at = now()
  )
  SELECT 1 FROM grant_consent UNION ALL
  SELECT 1 FROM analyzer_consents WHERE scope_key = $1 AND provider = $2 AND mode = $3 AND ${activeScope} LIMIT 1`,
  [key, provider, mode, scope.kind === 'account' ? scope.userId : null, scope.kind === 'account' ? scope.profile : null]);
  return !!result.rowCount;
}

export async function requestAnalyzerRefresh(scope: AnalyzerScope, deckId?: string): Promise<number> {
  const key = analyzerScopeKey(scope);
  const providers = Object.values(analyzerProviders()).filter(provider => provider.mode !== null);
  if (!providers.length) return 0;
  const granted = await consentedModes(key);
  const allowed = providers.filter(provider => granted.has(`${provider.id}:${provider.mode}`));
  if (!allowed.length) return 0;
  const { rows } = await db().query<{ deck_id: string; snapshot: Snapshot }>(`SELECT deck_id, snapshot FROM analyzer_saved_decks d
    WHERE d.scope_key = $1 AND d.snapshot IS NOT NULL AND ($2::text IS NULL OR d.deck_id = $2)`, [key, deckId ?? null]);
  const ids = rows.filter(row => {
    const deck = analyzerDeck(row.snapshot);
    if (!deck) return false;
    const commanders = analyzerCommanderCount(deck);
    return allowed.some(provider => analyzerAccepts(provider.mode, provider.id, commanders));
  }).map(row => row.deck_id);
  if (!ids.length) return 0;
  const result = await db().query(`INSERT INTO analyzer_changes (scope_key, deck_id, force)
    SELECT $1, id, true FROM unnest($2::text[]) id ORDER BY id
    ON CONFLICT (scope_key, deck_id) DO UPDATE SET changed_at = now(), force = true`, [key, ids]);
  return result.rowCount ?? 0;
}

type JobProjection = {
  deck_id: string;
  provider: AnalyzerId;
  status: 'pending' | 'analyzing' | 'completed' | 'failed' | null;
  score: number | null;
  old_score: number | null;
  completed_at: Date | null;
  old_completed_at: Date | null;
  updated_at: Date | null;
  next_attempt_at: Date | null;
  error: string | null;
  blocked: boolean;
  breakdown?: AnalyzerField[] | null;
  old_breakdown?: AnalyzerField[] | null;
  bracket?: number | null;
  old_bracket?: number | null;
  result_url?: string | null;
  old_result_url?: string | null;
};

function statusFor(setting: AnalyzerSetting, usable: boolean, row?: JobProjection): AnalyzerSummary {
  const visible = !!setting.mode && setting.consented;
  const oldResult = !!row && !row.completed_at && !!row.old_completed_at;
  const stale = visible && row?.status !== 'completed' && (!!row?.completed_at || oldResult);
  const status = !visible || !usable ? 'Unavailable' : row?.status === 'completed' ? 'Completed' :
    row?.blocked ? 'Unavailable' : row?.status === 'analyzing' ? 'Analyzing' :
    row?.status === 'failed' ? 'Failed' : oldResult ? 'Outdated' : 'Pending';
  return { status, score: visible ? (oldResult ? row?.old_score : row?.score) ?? null : null, mock: setting.mode === 'mock', stale };
}

async function loadViews(scope: AnalyzerScope, decks: TrackedDeck[], details: boolean) {
  const providers = analyzerProviders();
  const key = analyzerScopeKey(scope);
  const granted = Object.values(providers).some(provider => provider.mode) ? await consentedModes(key) : new Set<string>();
  const settings = currentSettings(providers, granted);
  const active = ANALYZER_IDS.filter(id => settings[id].mode !== null && settings[id].consented);
  const hashes = new Map<string, string | null>();
  const commanders = new Map<string, number>();
  if (active.length) {
    for (const deck of decks) {
      if (scope.kind === 'legacy' && !deck.isFavorite) continue;
      const input = analyzerDeck(deck.remoteSnapshot ?? deck.importedSnapshot);
      hashes.set(deck.id, input?.hash ?? null);
      if (input) commanders.set(deck.id, analyzerCommanderCount(input));
    }
  }
  const byDeck = new Map<string, Map<AnalyzerId, JobProjection>>();
  const ids = [...hashes.keys()];
  if (ids.length) {
    const { rows } = await db().query<JobProjection>(`SELECT d.deck_id, p.provider,
      CASE WHEN c.force AND j.status IS DISTINCT FROM 'analyzing' THEN 'pending' ELSE j.status END AS status,
      j.score, old.score AS old_score, j.error, rate.blocked_at IS NOT NULL AS blocked,
      j.completed_at, old.completed_at AS old_completed_at, j.updated_at, j.next_attempt_at${details
        ? ', j.breakdown, old.breakdown AS old_breakdown, j.bracket, old.bracket AS old_bracket, j.result_url, old.result_url AS old_result_url' : ''}
      FROM unnest($2::text[], $3::text[], $4::integer[]) d(deck_id, deck_hash, commanders)
      CROSS JOIN unnest($5::text[], $6::text[]) p(provider, mode)
      LEFT JOIN analyzer_provider_rate rate ON (rate.provider, rate.mode) = (p.provider, p.mode)
      LEFT JOIN analyzer_changes c ON (c.scope_key, c.deck_id) = ($1, d.deck_id)
      LEFT JOIN analyzer_jobs j ON (j.scope_key, j.provider, j.mode, j.deck_hash) = ($1, p.provider, p.mode, d.deck_hash)
        AND (p.mode = 'mock' OR (d.commanders > 0 AND (p.provider <> 'edhcheck' OR d.commanders = 1)))
      LEFT JOIN analyzer_targets t ON (t.scope_key, t.provider, t.mode, t.deck_id) = ($1, p.provider, p.mode, d.deck_id)
      LEFT JOIN LATERAL (
        SELECT j_old.* FROM analyzer_jobs j_old
        WHERE (j_old.scope_key, j_old.provider, j_old.mode) = ($1, p.provider, p.mode)
          AND j_old.completed_at IS NOT NULL
          AND (j_old.deck_hash = t.previous_hash OR (j_old.deck_hash = t.deck_hash
            AND (t.deck_hash IS DISTINCT FROM d.deck_hash OR j.deck_hash IS NULL)))
        ORDER BY (j_old.deck_hash = t.deck_hash) DESC LIMIT 1
      ) old ON true
      WHERE ${activeScope}`, [key, ids, ids.map(id => hashes.get(id)), ids.map(id => commanders.get(id) ?? 0), active, active.map(id => settings[id].mode)]);
    for (const row of rows) {
      let results = byDeck.get(row.deck_id);
      if (!results) byDeck.set(row.deck_id, results = new Map());
      results.set(row.provider, row);
    }
  }
  return { settings, hashes, commanders, byDeck };
}

export async function readAnalyzerSummaries(scope: AnalyzerScope, decks: TrackedDeck[]) {
  const { settings, hashes, commanders, byDeck } = await loadViews(scope, decks, false);
  return Object.fromEntries(decks.map(deck => [deck.id, byProvider(id => statusFor(settings[id],
    !!hashes.get(deck.id) && analyzerAccepts(settings[id].mode, id, commanders.get(deck.id) ?? 0), byDeck.get(deck.id)?.get(id)))]));
}

export async function readAnalyzerReport(scope: AnalyzerScope, deck: TrackedDeck) {
  const { settings, hashes, commanders, byDeck } = await loadViews(scope, [deck], true);
  const hash = hashes.get(deck.id) ?? null;
  return byProvider<AnalyzerReport>(id => {
    const setting = settings[id];
    const row = byDeck.get(deck.id)?.get(id);
    const count = commanders.get(deck.id) ?? 0;
    const usable = analyzerAccepts(setting.mode, id, count);
    const summary = statusFor(setting, !!hash && usable, row);
    const message = setting.message ?? (!setting.consented ? 'This workspace has not opted in.' : scope.kind === 'legacy' && !deck.isFavorite
      ? 'Only favorites can be analyzed in the legacy workspace.' : !hash ? 'A complete 100-copy Commander snapshot is required.' : !usable
        ? count === 0 ? 'Mark the commander on a separate board before using this browser analyzer.'
          : 'EDHcheck’s public input supports one explicitly marked commander.' : row?.blocked
          ? 'The provider rejected browser access. This integration is paused.' : row?.error ?? null);
    const useOld = !!row && !row.completed_at && !!row.old_completed_at;
    return {
      ...summary, message,
      completedAt: (useOld ? row?.old_completed_at : row?.completed_at)?.toISOString() ?? null,
      updatedAt: row?.updated_at?.toISOString() ?? null,
      nextAttemptAt: row?.status === 'pending' ? row.next_attempt_at?.toISOString() ?? null : null,
      breakdown: (useOld ? row?.old_breakdown : row?.breakdown) ?? [],
      bracket: (useOld ? row?.old_bracket : row?.bracket) ?? null,
      resultUrl: (useOld ? row?.old_result_url : row?.result_url) ?? null,
    };
  });
}
