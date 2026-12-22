import { z } from 'zod';
import { analyzerCommanderCount, analyzerDeck } from './analyzer-deck';
import { analyzerProviders, type ActiveAnalyzerProvider, type AnalyzerOutcome } from './analyzer-providers';
import { analyzerTransaction } from './analyzer-store';
import { analyzerAccepts, analyzerResultUrl, type AnalyzerId, type AnalyzerMode } from './analyzer-types';
import { db } from './store';
import type { Snapshot } from './types';

const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 10_000;
const CLAIM_LEASE_MS = 75_000;
const DISPATCH_BATCH = 32;
const CLEANUP_RESERVE_MS = 4_000;

export type AnalyzerBatchOptions = {
  maxJobs: number;
  /** Absolute Date.now() epoch milliseconds, including database/cleanup time. */
  deadline: number;
  jobTimeoutMs: number;
};
const output = z.object({
  score: z.number().min(0).max(10).nullable(),
  bracket: z.number().int().min(1).max(5).optional(),
  resultUrl: z.string().max(1000).optional(),
  breakdown: z.array(z.object({ label: z.string().trim().min(1).max(150), value: z.string().trim().min(1).max(1000) })).max(40),
});

type Change = { scope_key: string; deck_id: string; changed_at: string; force: boolean; favorite: boolean; snapshot: Snapshot | null };

async function dispatch(enabled: ReadonlyMap<AnalyzerId, AnalyzerMode>) {
  return analyzerTransaction(async client => {
    const { rows: [guard] } = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_xact_lock(542801, 711) AS acquired');
    if (!guard.acquired) return 0;
    const { rows } = await client.query<Change>(`SELECT c.scope_key, c.deck_id, c.changed_at::text, c.force,
      d.deck_id IS NOT NULL AS favorite, d.snapshot
      FROM analyzer_changes c LEFT JOIN analyzer_saved_decks d USING (scope_key, deck_id)
      ORDER BY c.scope_key, c.deck_id LIMIT $1 FOR UPDATE OF c SKIP LOCKED`, [DISPATCH_BATCH]);
    for (const change of rows) {
      const { scope_key: scope, deck_id: id } = change;
      const deck = analyzerDeck(change.snapshot);
      if (!change.favorite) {
        await client.query('DELETE FROM analyzer_targets WHERE scope_key = $1 AND deck_id = $2', [scope, id]);
      } else if (!deck) {
        await client.query('UPDATE analyzer_targets SET runnable = false WHERE scope_key = $1 AND deck_id = $2 AND runnable', [scope, id]);
      } else {
        const { rows: consents } = await client.query<{ provider: AnalyzerId; mode: AnalyzerMode }>(
          'SELECT provider, mode FROM analyzer_consents WHERE scope_key = $1 FOR KEY SHARE', [scope],
        );
        const commanders = analyzerCommanderCount(deck);
        // Changes are shared across providers. Keep opted-in live queues in sync even while a provider is disabled.
        for (const { provider, mode } of consents) {
          if (mode === 'mock' && enabled.get(provider) !== mode) continue;
          if (!analyzerAccepts(mode, provider, commanders)) {
            await client.query(`UPDATE analyzer_targets SET runnable = false
              WHERE (scope_key, provider, mode, deck_id) = ($1, $2, $3, $4) AND runnable`, [scope, provider, mode, id]);
            continue;
          }
          const identity = [scope, provider, mode, deck.hash];
          await client.query(`INSERT INTO analyzer_jobs (scope_key, provider, mode, deck_hash)
            VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, identity);
          if (change.force && enabled.get(provider) === mode) await client.query(`UPDATE analyzer_jobs SET status = 'pending', attempts = 0, error = NULL,
            updated_at = now(), next_attempt_at = now()
            WHERE (scope_key, provider, mode, deck_hash) = ($1, $2, $3, $4)
              AND status IN ('completed', 'failed') AND updated_at <= $5::timestamptz`, [...identity, change.changed_at]);
          await client.query(`INSERT INTO analyzer_targets AS target (scope_key, provider, mode, deck_hash, deck_id)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (scope_key, provider, mode, deck_id) DO UPDATE SET deck_hash = excluded.deck_hash, runnable = true,
              previous_hash = CASE WHEN EXISTS (SELECT 1 FROM analyzer_jobs old
                WHERE (old.scope_key, old.provider, old.mode, old.deck_hash) = (target.scope_key, target.provider, target.mode, target.deck_hash)
                  AND old.completed_at IS NOT NULL) AND target.deck_hash <> excluded.deck_hash THEN target.deck_hash ELSE target.previous_hash END
            WHERE target.deck_hash <> excluded.deck_hash OR NOT target.runnable`, [...identity, id]);
        }
      }
      await client.query('DELETE FROM analyzer_changes WHERE scope_key = $1 AND deck_id = $2', [scope, id]);
    }
    return rows.length;
  });
}

// A job is runnable only while at least one subscriber still belongs to the opted-in active workspace.
const eligibleTarget = `FROM analyzer_targets t JOIN analyzer_saved_decks d USING (scope_key, deck_id)
  WHERE (t.scope_key, t.provider, t.mode, t.deck_hash) = (j.scope_key, j.provider, j.mode, j.deck_hash)
    AND t.runnable AND d.snapshot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM analyzer_changes c WHERE (c.scope_key, c.deck_id) = (t.scope_key, t.deck_id))`;

type Candidate = { scope_key: string; deck_hash: string; attempts: number; deck_id: string; snapshot: Snapshot };

async function claim(provider: ActiveAnalyzerProvider) {
  return analyzerTransaction(async client => {
    const providerKey = [provider.id, provider.mode];
    await client.query(`INSERT INTO analyzer_provider_rate (provider, mode) VALUES ($1, $2) ON CONFLICT DO NOTHING`, providerKey);
    const slot = await client.query(`SELECT 1 FROM analyzer_provider_rate WHERE (provider, mode) = ($1, $2)
      AND blocked_at IS NULL AND next_attempt_at <= now() FOR UPDATE SKIP LOCKED`, providerKey);
    if (!slot.rowCount) return null;
    await client.query(`UPDATE analyzer_jobs SET status = 'failed', lease_until = NULL, lease_token = NULL,
      updated_at = now(), error = 'Analysis worker stopped before recording the result.'
      WHERE (provider, mode) = ($1, $2) AND status = 'analyzing' AND lease_until <= now() AND attempts >= $3`,
    [...providerKey, MAX_ATTEMPTS]);
    const inFlight = await client.query(`SELECT 1 FROM analyzer_jobs WHERE (provider, mode) = ($1, $2)
      AND status = 'analyzing' AND lease_until > now() LIMIT 1`, providerKey);
    if (inFlight.rowCount) return null;
    const { rows: [job] } = await client.query<Candidate>(`SELECT j.scope_key, j.deck_hash, j.attempts, saved.deck_id, saved.snapshot
      FROM analyzer_jobs j JOIN LATERAL (SELECT t.deck_id, d.snapshot ${eligibleTarget} ORDER BY t.deck_id LIMIT 1) saved ON true
      WHERE (j.provider, j.mode) = ($1, $2) AND j.attempts < $3 AND
        ((j.status = 'pending' AND j.next_attempt_at <= now()) OR (j.status = 'analyzing' AND j.lease_until <= now()))
      ORDER BY j.next_attempt_at, j.scope_key, j.deck_hash LIMIT 1 FOR UPDATE OF j SKIP LOCKED`, [...providerKey, MAX_ATTEMPTS]);
    if (!job) return null;
    const deck = analyzerDeck(job.snapshot);
    if (!deck || deck.hash !== job.deck_hash) return null;
    const identity = [job.scope_key, provider.id, provider.mode, job.deck_hash];
    const { rows: [lease] } = await client.query<{ lease_token: string }>(`UPDATE analyzer_jobs SET status = 'analyzing', attempts = attempts + 1,
      started_at = now(), updated_at = now(), lease_token = gen_random_uuid(), lease_until = now() + $5::double precision * interval '1 millisecond'
      WHERE (scope_key, provider, mode, deck_hash) = ($1, $2, $3, $4) RETURNING lease_token`, [...identity, CLAIM_LEASE_MS]);
    await client.query(`UPDATE analyzer_provider_rate SET next_attempt_at = now() + $3::double precision * interval '1 millisecond'
      WHERE (provider, mode) = ($1, $2)`, [...providerKey, provider.intervalMs]);
    return { identity: [...identity, lease.lease_token], attempt: job.attempts + 1, deckId: job.deck_id, deck };
  });
}

type Claim = NonNullable<Awaited<ReturnType<typeof claim>>>;
const leased = '(scope_key, provider, mode, deck_hash, lease_token) = ($1, $2, $3, $4, $5)';

async function accepted(job: Claim) {
  const { rows: [row] } = await db().query<{ snapshot: Snapshot }>(`SELECT d.snapshot FROM analyzer_jobs j
    JOIN LATERAL (SELECT d.snapshot ${eligibleTarget} AND t.deck_id = $6) d ON true
    WHERE (j.scope_key, j.provider, j.mode, j.deck_hash, j.lease_token) = ($1, $2, $3, $4, $5)
      AND j.lease_until > now()`, [...job.identity, job.deckId]);
  return !!row && analyzerDeck(row.snapshot)?.hash === job.deck.hash;
}

function jobTimeout(provider: ActiveAnalyzerProvider, options?: AnalyzerBatchOptions) {
  return Math.min(provider.mode === 'live' ? 35_000 : REQUEST_TIMEOUT_MS,
    options?.jobTimeoutMs ?? Infinity, CLAIM_LEASE_MS - CLEANUP_RESERVE_MS);
}

async function invoke(provider: ActiveAnalyzerProvider, job: Claim, timeoutMs: number): Promise<AnalyzerOutcome> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    signal.throwIfAborted();
    // An adapter must also propagate `signal` to its transport; the race bounds the worker lease.
    const { promise, reject } = Promise.withResolvers<never>();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await Promise.race([provider.analyze(job.deck, signal), promise]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  } catch {
    // Never persist upstream error bodies, which can echo a deck or credential.
    return { kind: 'retry' };
  }
}

async function finish(provider: ActiveAnalyzerProvider, job: Claim, outcome: AnalyzerOutcome) {
  const success = outcome.kind === 'completed' && output.safeParse(outcome);
  if (success && success.success) {
    await db().query(`UPDATE analyzer_jobs SET status = 'completed', score = $6, breakdown = $7, bracket = $8, result_url = $9,
      lease_until = NULL, lease_token = NULL, completed_at = now(), updated_at = now(), error = NULL WHERE ${leased}`,
    [...job.identity, success.data.score, JSON.stringify(success.data.breakdown), success.data.bracket ?? null,
      provider.mode === 'live' ? analyzerResultUrl(provider.id, success.data.resultUrl) : null]);
    return;
  }
  const retry = outcome.kind === 'retry' && job.attempt < MAX_ATTEMPTS;
  const retryAfter = outcome.kind === 'retry' && Number.isSafeInteger(outcome.retryAfterMs) && outcome.retryAfterMs! > 0 ? outcome.retryAfterMs! : 0;
  const delay = retry ? Math.max(15_000 * 2 ** (job.attempt - 1), retryAfter) : 0;
  const message = outcome.kind === 'blocked' ? 'The provider rejected browser access. This integration is paused.'
    : outcome.kind === 'completed' ? 'The provider returned an invalid result.' : retry
      ? 'Analysis did not complete. A retry is scheduled.' : 'Analysis failed. Refresh the deck to try again.';
  await analyzerTransaction(async client => {
    if (outcome.kind === 'blocked') await client.query(`UPDATE analyzer_provider_rate SET blocked_at = now()
      WHERE (provider, mode) = ($1, $2)`, [provider.id, provider.mode]);
    if (retryAfter) await client.query(`UPDATE analyzer_provider_rate SET next_attempt_at = greatest(next_attempt_at, now() + $3::double precision * interval '1 millisecond')
      WHERE (provider, mode) = ($1, $2)`, [provider.id, provider.mode, retryAfter]);
    await client.query(`UPDATE analyzer_jobs SET status = $6, lease_until = NULL, lease_token = NULL,
      updated_at = now(), next_attempt_at = now() + $7::double precision * interval '1 millisecond', error = $8 WHERE ${leased}`,
    [...job.identity, retry ? 'pending' : 'failed', delay, message]);
  });
}

async function runOne(provider: ActiveAnalyzerProvider, options?: AnalyzerBatchOptions) {
  const job = await claim(provider);
  if (!job) return 0;
  const timeoutMs = Math.min(jobTimeout(provider, options),
    options ? options.deadline - Date.now() - CLEANUP_RESERVE_MS : Infinity);
  if (timeoutMs <= 0 || analyzerProviders()[provider.id].mode !== provider.mode || !await accepted(job)) {
    await db().query(`UPDATE analyzer_jobs SET status = 'pending', attempts = attempts - 1, lease_until = NULL, lease_token = NULL,
      updated_at = now(), next_attempt_at = now() WHERE ${leased}`, job.identity);
    return 0;
  }
  // Acceptance can involve database I/O; never give an adapter time already spent there.
  const remainingMs = Math.min(timeoutMs, options ? options.deadline - Date.now() - CLEANUP_RESERVE_MS : Infinity);
  const outcome = remainingMs > 0 ? await invoke(provider, job, remainingMs) : { kind: 'retry' as const };
  await finish(provider, job, outcome);
  return 1;
}

/** Without options, retain the original one-job-per-provider concurrent tick. */
export async function runAnalyzerTick(overrides?: readonly ActiveAnalyzerProvider[], options?: AnalyzerBatchOptions) {
  if (options && (!Number.isSafeInteger(options.maxJobs) || options.maxJobs < 0
    || !Number.isSafeInteger(options.deadline) || !Number.isSafeInteger(options.jobTimeoutMs) || options.jobTimeoutMs <= 0)) {
    throw new RangeError('Invalid analyzer batch bounds.');
  }
  const configured = analyzerProviders();
  const enabled = Object.values(configured).filter(provider => provider.mode !== null);
  if (!enabled.length) return { dispatched: 0, attempted: 0 };
  const dispatched = await dispatch(new Map(enabled.map(provider => [provider.id, provider.mode])));
  const selected = enabled.flatMap(provider => {
    const runner = overrides
      ? overrides.find(candidate => candidate.id === provider.id && candidate.mode === provider.mode)
      : 'analyze' in provider ? provider : undefined;
    if (!runner) return [];
    return [provider.mode === 'live' ? { ...runner, intervalMs: provider.intervalMs } : runner];
  });
  if (!options) {
    const attempts = await Promise.all(selected.map(provider => runOne(provider)));
    return { dispatched, attempted: attempts.reduce<number>((total, count) => total + count, 0) };
  }
  if (!options.maxJobs || !selected.length
    || selected.every(provider => Date.now() + jobTimeout(provider, options) + CLEANUP_RESERVE_MS > options.deadline)) {
    return { dispatched, attempted: 0 };
  }
  // The least recently eligible provider goes first, so maxJobs: 1 does not
  // repeatedly favor the first configured provider. Claims remain authoritative.
  const { rows: rates } = await db().query<{ provider: AnalyzerId; mode: AnalyzerMode }>(
    'SELECT provider, mode FROM analyzer_provider_rate ORDER BY next_attempt_at, provider, mode',
  );
  const ranks = new Map(rates.map((rate, index) => [`${rate.provider}:${rate.mode}`, index]));
  selected.sort((a, b) => (ranks.get(`${a.id}:${a.mode}`) ?? -1) - (ranks.get(`${b.id}:${b.mode}`) ?? -1));
  let attempted = 0;
  while (attempted < options.maxJobs) {
    let progressed = false;
    for (const provider of selected) {
      if (attempted >= options.maxJobs) break;
      if (Date.now() + jobTimeout(provider, options) + CLEANUP_RESERVE_MS > options.deadline) continue;
      const count = await runOne(provider, options);
      attempted += count;
      progressed ||= count > 0;
    }
    if (!progressed) break;
  }
  return { dispatched, attempted };
}
