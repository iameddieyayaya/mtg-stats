import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { accountFixture } from './account-fixtures';
import { claimAccountImport, connectAccountProfile, getAccountDeck, saveAccountImport } from '../lib/account-store';
import { analyzerDeck } from '../lib/analyzer-deck';
import { analyzerProviders, type ActiveAnalyzerProvider } from '../lib/analyzer-providers';
import { readAnalyzerReport, readAnalyzerSettings, readAnalyzerSummaries, requestAnalyzerRefresh, setAnalyzerConsent } from '../lib/analyzer-store';
import { LEGACY_ANALYZER_SCOPE, type AnalyzerScope } from '../lib/analyzer-types';
import { runAnalyzerTick } from '../lib/analyzer-worker';
import { getTracked, saveImport, setFavorite, trackDeck } from '../lib/store';
import type { Card, Snapshot } from '../lib/types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.', timeout: 20_000 };
const providerId = 'edh-power-level';
const firstId = 'A'.repeat(22);
const secondId = 'B'.repeat(22);
const profile = 'analyzer_fixture';

function card(name: string, quantity: number, board: Card['board'] = 'main'): Card {
  return { name, quantity, board, printing: null, tags: null };
}

function completeSnapshot(land = 'Forest'): Snapshot {
  return { name: 'Synthetic analyzer fixture', format: 'commander',
    cards: [card(land, 98), card('Sol Ring', 1), card('Goreclaw, Terror of Qal Sisma', 1, 'commander')],
    completeBoards: ['main', 'commander'], tagScope: null, colorIdentity: null,
    price: null, averageManaValue: null, strategy: null };
}

function enableMocks(t: TestContext) {
  process.env = { ...process.env, NODE_ENV: 'test', EDH_POWER_LEVEL_MODE: 'mock', EDHCHECK_MODE: 'mock' };
  return t.mock.method(globalThis, 'fetch', async () => { throw new Error('Analyzer tests must never call external fetch'); });
}

function provider(analyze: ActiveAnalyzerProvider['analyze']): ActiveAnalyzerProvider {
  return { id: providerId, mode: 'mock', intervalMs: 0, analyze };
}

async function account(t: TestContext, keepDefaultLiveConsent = false) {
  assert.ok(databaseUrl);
  const fixture = await accountFixture(t, databaseUrl);
  const user = await fixture.users.saveUser(fixture.users.createUser({ email: 'analyzer@example.test' }));
  await connectAccountProfile(user.id, profile);
  if (!keepDefaultLiveConsent) {
    await fixture.database.query(`DELETE FROM analyzer_consents WHERE scope_key = $1 AND mode = 'live'`, [`account:${user.id}:${profile}`]);
  }
  const token = await claimAccountImport(user.id, profile);
  assert.ok(token);
  const scope: AnalyzerScope = { kind: 'account', userId: user.id, profile };
  // A captured valid import token can commit multiple real snapshot writes without clock changes.
  const save = async (id: string, snapshot: Snapshot) => {
    assert.equal(await saveAccountImport(user.id, profile, token, id, snapshot), true);
  };
  const deck = async (id = firstId) => {
    const found = await getAccountDeck(user.id, id);
    assert.ok(found);
    return found;
  };
  return { ...fixture, user, scope, save, deck };
}

test('analyzer hash uses primary card copies and commander roles, not metadata, order, or printings', () => {
  const original = completeSnapshot();
  const base = analyzerDeck(original);
  assert.ok(base);
  assert.equal(base.cards.find(entry => entry.board === 'commander')?.name, 'Goreclaw, Terror of Qal Sisma');
  assert.equal(base.cards.reduce((sum, entry) => sum + entry.quantity, 0), 100);
  const reprinted = structuredClone(original);
  reprinted.name = 'Different display name';
  reprinted.strategy = 'Different strategy';
  reprinted.cards.reverse();
  for (const entry of reprinted.cards) {
    entry.name = `  ${entry.name.toUpperCase()}  `;
    entry.printing = { set: 'tst', collector: '42', finish: 'foil' };
    entry.tags = ['Ramp'];
  }
  reprinted.cards.push(card('Island', 500, 'sideboard'), card('Ancient Tomb', 1, 'maybeboard'));
  reprinted.completeBoards.push('sideboard', 'maybeboard');
  assert.equal(analyzerDeck(reprinted)?.hash, base.hash);
  const splitPrinting = completeSnapshot();
  splitPrinting.cards[0].quantity = 48;
  splitPrinting.cards.push({ ...card('Forest', 50), printing: { set: 'tst', collector: '99', finish: null } });
  assert.equal(analyzerDeck(splitPrinting)?.hash, base.hash);
  const changedCommander = completeSnapshot();
  changedCommander.cards[2].name = 'Yeva, Nature\'s Herald';
  assert.notEqual(analyzerDeck(changedCommander)?.hash, base.hash);
  const changedRole = completeSnapshot();
  changedRole.cards[1].board = 'commander';
  changedRole.cards[2].board = 'main';
  assert.notEqual(analyzerDeck(changedRole)?.hash, base.hash);
});

test('analyzer input rejects incomplete, non-Commander and wrong-size snapshots without guessing commanders', () => {
  assert.equal(analyzerDeck(null), null);
  const incomplete = completeSnapshot();
  incomplete.completeBoards = ['main'];
  assert.equal(analyzerDeck(incomplete), null);
  const short = completeSnapshot();
  short.cards[0].quantity = 97;
  assert.equal(analyzerDeck(short), null);
  assert.equal(analyzerDeck({ ...completeSnapshot(), format: 'modern' }), null);
  const noCommander = completeSnapshot();
  noCommander.cards[2].board = 'main';
  assert.equal(analyzerDeck(noCommander), null);
  const combined = completeSnapshot();
  combined.cards.forEach(entry => { entry.board = 'decklist'; });
  combined.completeBoards = ['decklist'];
  const accepted = analyzerDeck(combined);
  assert.ok(accepted);
  assert.ok(accepted.cards.every(entry => entry.board === 'decklist'));
  delete combined.format;
  assert.equal(analyzerDeck(combined), null);
});

test('live analysis defaults on for legacy and new workspaces and queues existing saved lists', integration, async t => {
  const { database, scope, save } = await account(t, true);
  const originalEnvironment = process.env;
  process.env = {
    ...process.env, NODE_ENV: 'production',
    EDH_POWER_LEVEL_MODE: 'browser', EDH_POWER_LEVEL_BROWSER_APPROVED: 'yes', EDH_POWER_LEVEL_INTERVAL_MS: '86400000',
    EDHCHECK_MODE: 'browser', EDHCHECK_BROWSER_APPROVED: 'yes', EDHCHECK_INTERVAL_MS: '86400000',
  };
  try {
    const settings = await readAnalyzerSettings(scope);
    assert.equal(settings['edh-power-level'].consented, true);
    assert.equal(settings.edhcheck.consented, true);
    const legacy = await database.query(`SELECT provider FROM analyzer_consents WHERE scope_key = 'legacy' AND mode = 'live' ORDER BY provider`);
    assert.deepEqual(legacy.rows.map(row => row.provider), ['edh-power-level', 'edhcheck']);

    await save(firstId, completeSnapshot());
    assert.deepEqual(await runAnalyzerTick(), { dispatched: 1, attempted: 0 });
    const jobs = await database.query(`SELECT provider, mode, status FROM analyzer_jobs
      WHERE scope_key = $1 ORDER BY provider`, [`account:${scope.userId}:${scope.profile}`]);
    assert.deepEqual(jobs.rows, [
      { provider: 'edh-power-level', mode: 'live', status: 'pending' },
      { provider: 'edhcheck', mode: 'live', status: 'pending' },
    ]);
  } finally {
    process.env = originalEnvironment;
  }
});

test('durable account jobs require consent, isolate owners and profiles, cache hashes, and allow repeat refresh', integration, async t => {
  const { users, user, scope, save, deck } = await account(t);
  const fetch = enableMocks(t);
  let calls = 0;
  const active = provider(async () => {
    calls++;
    return { kind: 'completed', score: 6.25, breakdown: [{ label: 'Synthetic fixture', value: 'Not a live analysis' }] };
  });
  await save(firstId, completeSnapshot());
  await save(secondId, completeSnapshot());
  assert.equal((await readAnalyzerSettings(scope))[providerId].consented, false);
  await runAnalyzerTick([active]);
  assert.equal(calls, 0);
  assert.equal(await requestAnalyzerRefresh(scope, firstId), 0);

  const other = await users.saveUser(users.createUser({ email: 'other-analyzer@example.test' }));
  await connectAccountProfile(other.id, profile);
  const otherScope: AnalyzerScope = { kind: 'account', userId: other.id, profile };
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  assert.equal((await readAnalyzerSettings(otherScope))[providerId].consented, false);
  assert.equal((await readAnalyzerSettings(LEGACY_ANALYZER_SCOPE))[providerId].consented, false);
  await runAnalyzerTick([active]);
  assert.equal(calls, 1, 'identical favorite hashes share a result within one consenting scope');
  for (const id of [firstId, secondId]) {
    const report = (await readAnalyzerReport(scope, await deck(id)))[providerId];
    assert.equal(report.status, 'Completed');
    assert.equal(report.score, 6.25);
    assert.equal(report.mock, true);
    assert.ok(report.completedAt);
    assert.deepEqual(report.breakdown, [{ label: 'Synthetic fixture', value: 'Not a live analysis' }]);
  }
  const summaries = await readAnalyzerSummaries(scope, [await deck()]);
  assert.equal(summaries[firstId][providerId].score, 6.25);
  assert.notEqual((await readAnalyzerReport(otherScope, await deck()))[providerId].status, 'Completed');
  await runAnalyzerTick([active]);
  assert.equal(calls, 1);

  const renamed = completeSnapshot();
  renamed.name = 'Only display metadata changed';
  await save(firstId, renamed);
  await runAnalyzerTick([active]);
  assert.equal(calls, 1, 'unchanged primary hash does not schedule another provider call');
  await save(firstId, completeSnapshot('Island'));
  await runAnalyzerTick([active]);
  assert.equal(calls, 2, 'active saved snapshot changes enqueue analysis automatically');
  await save(firstId, completeSnapshot());
  await runAnalyzerTick([active]);
  assert.equal(calls, 2, 'returning to an already analyzed hash reuses its cached result');
  for (let refresh = 0; refresh < 2; refresh++) {
    assert.ok(await requestAnalyzerRefresh(scope, firstId));
    await runAnalyzerTick([active]);
    assert.equal(calls, 3 + refresh, 'each explicit completed refresh may analyze the same hash again');
  }

  assert.equal(await setAnalyzerConsent(scope, providerId, false), true);
  assert.equal(await requestAnalyzerRefresh(scope, firstId), 0);
  await save(firstId, completeSnapshot('Mountain'));
  await runAnalyzerTick([active]);
  assert.equal(calls, 4);
  assert.notEqual((await readAnalyzerReport(scope, await deck()))[providerId].status, 'Completed');
  await connectAccountProfile(user.id, 'different_profile');
  assert.equal(await setAnalyzerConsent(scope, providerId, true), false);
  assert.equal(await requestAnalyzerRefresh(scope, firstId), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('legacy snapshot triggers honor approved-feed precedence and favorite eligibility', integration, async t => {
  assert.ok(databaseUrl);
  const { database } = await accountFixture(t, databaseUrl);
  const fetch = enableMocks(t);
  let calls = 0;
  const active = provider(async () => { calls++; return { kind: 'completed', score: calls, breakdown: [] }; });
  await trackDeck(`https://moxfield.com/decks/${firstId}`);
  assert.equal(await saveImport(firstId, completeSnapshot()), true);
  assert.equal(await setAnalyzerConsent(LEGACY_ANALYZER_SCOPE, providerId, true), true);
  await runAnalyzerTick([active]);
  assert.equal(calls, 1);
  // Approved-feed persistence is a real database snapshot write, not a provider/network mock.
  await database.query('UPDATE tracked_decks SET remote_snapshot = $2 WHERE id = $1', [firstId, completeSnapshot('Island')]);
  await runAnalyzerTick([active]);
  assert.equal(calls, 2);
  await saveImport(firstId, completeSnapshot('Mountain'));
  await runAnalyzerTick([active]);
  assert.equal(calls, 2, 'inactive import changes must not analyze over an approved feed');
  await database.query('UPDATE tracked_decks SET remote_snapshot = NULL WHERE id = $1', [firstId]);
  await runAnalyzerTick([active]);
  assert.equal(calls, 3, 'removing approved feed activates and analyzes the saved import');
  assert.equal(await setFavorite(firstId, false), true);
  await saveImport(firstId, completeSnapshot('Swamp'));
  await runAnalyzerTick([active]);
  assert.equal(calls, 3);
  assert.equal(await requestAnalyzerRefresh(LEGACY_ANALYZER_SCOPE, firstId), 0);
  assert.equal(await setFavorite(firstId, true), true);
  await runAnalyzerTick([active]);
  assert.equal(calls, 4, 'favoriting an eligible saved deck enqueues it without another import');
  const saved = await getTracked(firstId);
  assert.ok(saved);
  assert.equal((await readAnalyzerReport(LEGACY_ANALYZER_SCOPE, saved))[providerId].score, 4);
  assert.equal(fetch.mock.callCount(), 0);
});

test('configured mocks are visibly synthetic and production/default/live modes never call a provider', integration, async t => {
  const { scope, save, deck } = await account(t);
  const fetch = enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  await runAnalyzerTick();
  const mock = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(mock.status, 'Completed');
  assert.equal(mock.mock, true);
  assert.ok(mock.breakdown.some(field => /mock|synthetic|fixture/i.test(`${field.label} ${field.value}`)) || /mock|synthetic|fixture/i.test(mock.message ?? ''));
  process.env = { ...process.env, NODE_ENV: 'production' };
  let calls = 0;
  await runAnalyzerTick([provider(async () => { calls++; return { kind: 'completed', score: 9, breakdown: [] }; })]);
  assert.equal(calls, 0, 'overrides cannot enable a mock provider in production');
  assert.equal(analyzerProviders()[providerId].mode, null);
  const production = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(production.status, 'Unavailable');
  assert.equal(production.score, null);
  assert.equal(production.mock, false);
  assert.deepEqual(production.breakdown, []);
  const summaries = await readAnalyzerSummaries(scope, [await deck()]);
  assert.equal(summaries[firstId][providerId].score, null);
  assert.equal(summaries[firstId][providerId].mock, false);
  for (const mode of [undefined, 'live', 'invalid']) {
    process.env = { ...process.env, NODE_ENV: 'test' };
    if (mode === undefined) delete process.env.EDH_POWER_LEVEL_MODE;
    else process.env.EDH_POWER_LEVEL_MODE = mode;
    assert.equal(analyzerProviders()[providerId].mode, null);
    await requestAnalyzerRefresh(scope, firstId);
    await runAnalyzerTick();
    assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].status, 'Unavailable');
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('retry outcomes persist backoff and concurrent worker ticks do not double-dispatch', integration, async t => {
  const { database, scope, save, deck } = await account(t);
  const fetch = enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  let calls = 0;
  const { promise: started, resolve: entered } = Promise.withResolvers<void>();
  const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
  const active = provider(async () => {
    calls++;
    entered();
    await barrier;
    return { kind: 'retry', retryAfterMs: 60_000 };
  });
  const running = runAnalyzerTick([active]);
  try {
    await started;
    const concurrent = await runAnalyzerTick([active]);
    assert.equal(concurrent.attempted, 0);
    assert.equal(calls, 1);
  } finally {
    release();
    await running;
  }
  const retry = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(retry.score, null);
  assert.equal(retry.completedAt, null);
  assert.ok(retry.nextAttemptAt);
  assert.ok(Date.parse(retry.nextAttemptAt) > Date.now() + 30_000, 'retry delay is persisted rather than busy-looped');
  await runAnalyzerTick([active]);
  assert.equal(calls, 1, 'immediate ticks respect durable retry backoff');
  // Advance only this fixture's durable due dates after proving the backoff above.
  await database.query("UPDATE analyzer_jobs SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending'");
  await database.query("UPDATE analyzer_provider_rate SET next_attempt_at = now() - interval '1 second'");
  await runAnalyzerTick([provider(async () => {
    calls++;
    return { kind: 'completed', score: 7, breakdown: [] };
  })]);
  assert.equal(calls, 2, 'the queued retry remains durable and succeeds when due');
  const completed = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(completed.status, 'Completed');
  assert.equal(completed.score, 7);
  assert.equal(completed.nextAttemptAt, null);
  assert.equal(fetch.mock.callCount(), 0);
});

test('transient failures back off exponentially and stop after the fourth attempt', integration, async t => {
  const { database, scope, save, deck } = await account(t);
  const fetch = enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  let calls = 0;
  const transient = provider(async () => { calls++; return { kind: 'retry' }; });
  for (const delay of [15_000, 30_000, 60_000]) {
    await runAnalyzerTick([transient]);
    const report = (await readAnalyzerReport(scope, await deck()))[providerId];
    assert.equal(report.status, 'Pending');
    assert.ok(report.nextAttemptAt && report.updatedAt);
    assert.equal(Date.parse(report.nextAttemptAt) - Date.parse(report.updatedAt), delay);
    await database.query("UPDATE analyzer_jobs SET next_attempt_at = now() WHERE status = 'pending'");
  }
  await runAnalyzerTick([transient]);
  const report = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(report.status, 'Failed');
  assert.equal(report.nextAttemptAt, null);
  await runAnalyzerTick([transient]);
  assert.equal(calls, 4);
  assert.equal(fetch.mock.callCount(), 0);
});

test('in-flight results never replace a changed active deck and failed jobs can be explicitly refreshed', integration, async t => {
  const { scope, save, deck } = await account(t);
  const fetch = enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  const { promise: started, resolve: entered } = Promise.withResolvers<void>();
  const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
  const running = runAnalyzerTick([provider(async () => {
    entered();
    await barrier;
    return { kind: 'completed', score: 1, breakdown: [] };
  })]);
  try {
    await started;
    assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].status, 'Analyzing');
    await save(firstId, completeSnapshot('Island'));
  } finally {
    release();
    await running;
  }
  const outdated = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(outdated.score, 1);
  assert.equal(outdated.status, 'Outdated');
  assert.equal(outdated.stale, true, 'a response for the previous hash must not count as current');
  await runAnalyzerTick([provider(async () => ({ kind: 'completed', score: 8, breakdown: [] }))]);
  assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].score, 8);
  await save(firstId, completeSnapshot('Swamp'));
  await runAnalyzerTick([provider(async () => ({ kind: 'failed' }))]);
  const failed = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(failed.status, 'Failed');
  assert.equal(failed.score, 8);
  assert.equal(failed.stale, true);
  await save(firstId, completeSnapshot('Plains'));
  const changedAgain = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(changedAgain.score, 8, 'an unanalyzed intermediate hash must not hide the last result');
  assert.equal(changedAgain.stale, true);
  assert.ok(await requestAnalyzerRefresh(scope, firstId));
  await runAnalyzerTick([provider(async () => ({ kind: 'completed', score: 5, breakdown: [] }))]);
  assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].score, 5);
  assert.equal(fetch.mock.callCount(), 0);
});

test('identical hashes and deck IDs never share results between accounts or the legacy workspace', integration, async t => {
  const { users, scope, save, deck } = await account(t);
  const fetch = enableMocks(t);
  const other = await users.saveUser(users.createUser({ email: 'isolated-analyzer@example.test' }));
  await connectAccountProfile(other.id, profile);
  const otherToken = await claimAccountImport(other.id, profile);
  assert.ok(otherToken);
  const otherScope: AnalyzerScope = { kind: 'account', userId: other.id, profile };
  assert.equal(await saveAccountImport(other.id, profile, otherToken, firstId, completeSnapshot()), true);
  await save(firstId, completeSnapshot());
  await trackDeck(`https://moxfield.com/decks/${firstId}`);
  await saveImport(firstId, completeSnapshot());
  let calls = 0;
  const active = provider(async () => ({ kind: 'completed', score: ++calls, breakdown: [] }));
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  await runAnalyzerTick([active]);
  assert.equal(calls, 1);
  assert.equal(await setAnalyzerConsent(otherScope, providerId, true), true);
  await runAnalyzerTick([active]);
  assert.equal(calls, 2, 'another account cannot reuse the first account result');
  const otherDeck = await getAccountDeck(other.id, firstId);
  assert.ok(otherDeck);
  assert.equal((await readAnalyzerReport(otherScope, otherDeck))[providerId].score, 2);
  assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].score, 1);
  assert.equal(await setAnalyzerConsent(LEGACY_ANALYZER_SCOPE, providerId, true), true);
  await runAnalyzerTick([active]);
  assert.equal(calls, 3, 'legacy consent and cache are separate from both account owners');
  const legacyDeck = await getTracked(firstId);
  assert.ok(legacyDeck);
  assert.equal((await readAnalyzerReport(LEGACY_ANALYZER_SCOPE, legacyDeck))[providerId].score, 3);
  assert.equal(fetch.mock.callCount(), 0);
});

test('personal inventory deck changes enqueue only new primary cardlists', integration, async t => {
  const { database, user, scope, deck } = await account(t);
  const fetch = enableMocks(t);
  await setAnalyzerConsent(scope, providerId, true);
  const save = (value: Snapshot) => database.query(`INSERT INTO account_decks (user_id, profile, id, remote_present, remote_snapshot)
    VALUES ($1, $2, $3, true, $4) ON CONFLICT (user_id, profile, id) DO UPDATE SET remote_snapshot = EXCLUDED.remote_snapshot`,
  [user.id, profile, firstId, value]);
  await save(completeSnapshot());
  assert.equal((await deck()).isFavorite, false);
  let calls = 0;
  const runner = provider(async () => ({ kind: 'completed', score: 5 + ++calls, breakdown: [] }));
  await runAnalyzerTick([runner]);
  assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].score, 6);

  const tagged = completeSnapshot();
  tagged.tagScope = 'deck';
  tagged.cards[1].tags = ['Ramp'];
  await save(tagged);
  await runAnalyzerTick([runner]);
  assert.equal(calls, 1, 'tag-only updates reuse the original provider result');

  await save(completeSnapshot('Plains'));
  assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].status, 'Outdated');
  await runAnalyzerTick([runner]);
  assert.equal((await readAnalyzerReport(scope, await deck()))[providerId].score, 7);

  await database.query('UPDATE account_decks SET remote_present = false WHERE (user_id, profile, id) = ($1, $2, $3)', [user.id, profile, firstId]);
  await runAnalyzerTick([runner]);
  assert.equal(await getAccountDeck(user.id, firstId), null);
  assert.equal(await requestAnalyzerRefresh(scope), 0);
  assert.equal(calls, 2);
  assert.equal(fetch.mock.callCount(), 0);
});

test('live runners require approved flags and live consent, pause independently, and persist only durable result links', integration, async t => {
  const { database, scope, save, deck } = await account(t, true);
  const fetch = enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  await runAnalyzerTick();
  Object.assign(process.env, {
    NODE_ENV: 'production', EDH_POWER_LEVEL_MODE: 'browser', EDHCHECK_MODE: 'browser',
    EDH_POWER_LEVEL_INTERVAL_MS: '60000', EDHCHECK_INTERVAL_MS: '60000',
  });
  delete process.env.EDH_POWER_LEVEL_BROWSER_APPROVED;
  delete process.env.EDHCHECK_BROWSER_APPROVED;
  const calls = { 'edh-power-level': 0, edhcheck: 0 };
  const durableUrl = 'https://edhcheck.com/analyze/?deck=saved_FAKE_01';
  const runners: ActiveAnalyzerProvider[] = [{
    id: providerId, mode: 'live', intervalMs: 0,
    async analyze() { calls[providerId]++; return { kind: 'blocked' }; },
  }, {
    id: 'edhcheck', mode: 'live', intervalMs: 0,
    async analyze() {
      calls.edhcheck++;
      return { kind: 'completed', score: 6.4, bracket: 4, breakdown: [{ label: 'Power classification', value: 'Tuned List' }],
        resultUrl: calls.edhcheck === 1 ? durableUrl : 'https://edhcheck.com/analyze/?list=synthetic' };
    },
  }];
  assert.deepEqual(await runAnalyzerTick(runners), { dispatched: 0, attempted: 0 });
  process.env.EDH_POWER_LEVEL_BROWSER_APPROVED = 'yes';
  process.env.EDHCHECK_BROWSER_APPROVED = 'yes';
  assert.equal((await readAnalyzerSettings(scope))[providerId].consented, true, 'live workspace permission is enabled by default');
  assert.equal((await runAnalyzerTick(runners)).attempted, 2, 'new live jobs run without per-workspace setup');
  assert.equal((await runAnalyzerTick()).attempted, 0, 'the web/sync process dispatches only');
  const first = await readAnalyzerReport(scope, await deck());
  assert.equal(first[providerId].status, 'Unavailable');
  assert.match(first[providerId].message ?? '', /paused/);
  assert.equal(first[providerId].score, null, 'production cannot show mock cache');
  assert.equal(first.edhcheck.score, 6.4);
  assert.equal(first.edhcheck.bracket, 4);
  assert.equal(first.edhcheck.resultUrl, durableUrl);
  assert.equal(first.edhcheck.mock, false);
  assert.deepEqual(first.edhcheck.breakdown, [{ label: 'Power classification', value: 'Tuned List' }]);

  await save(firstId, completeSnapshot('Island'));
  assert.equal((await runAnalyzerTick(runners)).attempted, 0, 'configured minimum interval wins over runner interval');
  await database.query("UPDATE analyzer_provider_rate SET next_attempt_at = now() WHERE mode = 'live'");
  assert.equal((await runAnalyzerTick(runners)).attempted, 1);
  assert.deepEqual(calls, { 'edh-power-level': 1, edhcheck: 2 });
  assert.equal((await readAnalyzerReport(scope, await deck())).edhcheck.resultUrl, null, 'never persist a deck-bearing URL');

  // A partner list is ineligible for EDHcheck, even after its polling interval expires.
  const partners = completeSnapshot('Mountain');
  partners.cards[0].quantity--;
  partners.cards.push(card('Rograkh, Son of Rohgahh', 1, 'commander'));
  await save(firstId, partners);
  await database.query("UPDATE analyzer_provider_rate SET next_attempt_at = now() WHERE mode = 'live'");
  assert.equal((await runAnalyzerTick(runners)).attempted, 0);
  const unsupported = (await readAnalyzerReport(scope, await deck())).edhcheck;
  assert.equal(unsupported.status, 'Unavailable');
  assert.equal(unsupported.stale, true);
  assert.equal(unsupported.score, 6.4);

  delete process.env.EDHCHECK_BROWSER_APPROVED;
  await save(firstId, completeSnapshot('Plains'));
  await runAnalyzerTick(runners); // The other provider can consume the shared change event while EDHcheck is disabled.
  process.env.EDHCHECK_BROWSER_APPROVED = 'yes';
  assert.equal((await runAnalyzerTick(runners)).attempted, 1, 'opting out at deployment does not lose changes for opted-in workspaces');
  assert.deepEqual(calls, { 'edh-power-level': 1, edhcheck: 3 });
  assert.equal(fetch.mock.callCount(), 0);
});

test('bounded analyzer batches cap jobs and run providers strictly sequentially', integration, async t => {
  const { database, scope, save } = await account(t);
  const fetch = enableMocks(t);
  await save(firstId, completeSnapshot());
  await save(secondId, completeSnapshot('Island'));
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  assert.equal(await setAnalyzerConsent(scope, 'edhcheck', true), true);
  let active = 0;
  let calls = 0;
  const analyze: ActiveAnalyzerProvider['analyze'] = async () => {
    active++;
    assert.equal(active, 1, 'no overlapping adapter calls, even across providers');
    await Promise.resolve();
    calls++;
    active--;
    return { kind: 'completed', score: 6, breakdown: [] };
  };
  const runners: ActiveAnalyzerProvider[] = [provider(analyze), { id: 'edhcheck', mode: 'mock', intervalMs: 0, analyze }];
  assert.equal((await runAnalyzerTick(runners, {
    maxJobs: 3, deadline: Date.now() + 60_000, jobTimeoutMs: 1000,
  })).attempted, 3);
  assert.equal(calls, 3);
  const { rows } = await database.query('SELECT status, attempts FROM analyzer_jobs');
  assert.equal(rows.filter(row => row.status === 'completed').length, 3);
  assert.equal(rows.filter(row => row.status === 'pending' && row.attempts === 0).length, 1);
  assert.equal((await runAnalyzerTick(runners, {
    maxJobs: 10, deadline: Date.now() + 60_000, jobTimeoutMs: 1000,
  })).attempted, 1, 'a drained queue stops without spinning');
  assert.equal(fetch.mock.callCount(), 0);
});

test('single-job analyzer batches prioritize providers by durable rate order', integration, async t => {
  const { database, scope, save } = await account(t);
  enableMocks(t);
  await save(firstId, completeSnapshot());
  await save(secondId, completeSnapshot('Island'));
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  assert.equal(await setAnalyzerConsent(scope, 'edhcheck', true), true);
  const calls: string[] = [];
  const runners: ActiveAnalyzerProvider[] = [provider(async () => {
    calls.push(providerId);
    return { kind: 'completed', score: 6, breakdown: [] };
  }), { id: 'edhcheck', mode: 'mock', intervalMs: 0, async analyze() {
    calls.push('edhcheck');
    return { kind: 'completed', score: 6, breakdown: [] };
  } }];
  const options = { maxJobs: 1, deadline: Date.now() + 60_000, jobTimeoutMs: 1000 };
  assert.equal((await runAnalyzerTick(runners, options)).attempted, 1);
  assert.deepEqual(calls, [providerId]);
  assert.equal((await runAnalyzerTick(runners, options)).attempted, 1);
  assert.deepEqual(calls, [providerId, 'edhcheck'], 'an unseen provider is not starved by queued work');
  await database.query(`UPDATE analyzer_provider_rate SET next_attempt_at =
    CASE WHEN provider = 'edhcheck' THEN now() - interval '2 seconds' ELSE now() - interval '1 second' END`);
  assert.equal((await runAnalyzerTick(runners, options)).attempted, 1);
  assert.deepEqual(calls, [providerId, 'edhcheck', 'edhcheck'], 'existing rates, not config order, decide priority');
});

test('bounded analyzer deadlines reserve cleanup time and leave unstarted jobs unclaimed', integration, async t => {
  const { database, scope, save } = await account(t);
  enableMocks(t);
  await save(firstId, completeSnapshot());
  await save(secondId, completeSnapshot('Island'));
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const deadline = now + 5000;
  const runner = provider(async () => {
    now++;
    return { kind: 'completed', score: 6, breakdown: [] };
  });
  assert.equal((await runAnalyzerTick([runner], { maxJobs: 0, deadline, jobTimeoutMs: 1000 })).attempted, 0);
  assert.equal((await runAnalyzerTick([runner], { maxJobs: 10, deadline: now - 1, jobTimeoutMs: 1000 })).attempted, 0);
  assert.equal((await runAnalyzerTick([runner], { maxJobs: 10, deadline, jobTimeoutMs: 1000 })).attempted, 1);
  const { rows } = await database.query("SELECT attempts, lease_token, lease_until FROM analyzer_jobs WHERE status = 'pending'");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { attempts: 0, lease_token: null, lease_until: null });
  await assert.rejects(runAnalyzerTick([runner], { maxJobs: -1, deadline, jobTimeoutMs: 1000 }), RangeError);
  await assert.rejects(runAnalyzerTick([runner], { maxJobs: 1, deadline, jobTimeoutMs: 0 }), RangeError);
});

test('bounded analyzer timeouts abort uncooperative adapters and retain retry invariants', integration, async t => {
  const { database, scope, save, deck } = await account(t);
  enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  const controller = new AbortController();
  const timeouts: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    timeouts.push(milliseconds);
    return controller.signal;
  });
  const runner = provider(async (_deck, signal) => {
    assert.equal(signal, controller.signal);
    const { rows: [lease] } = await database.query(
      "SELECT extract(epoch FROM (lease_until - started_at))::integer AS seconds FROM analyzer_jobs WHERE status = 'analyzing'",
    );
    assert.equal(lease.seconds, 75, 'batch timeout must not shorten the recovery lease');
    queueMicrotask(() => controller.abort(new Error('Synthetic timeout')));
    return new Promise<never>(() => {});
  });
  assert.equal((await runAnalyzerTick([runner], {
    maxJobs: 3, deadline: Date.now() + 60_000, jobTimeoutMs: 123,
  })).attempted, 1);
  assert.deepEqual(timeouts, [123]);
  const report = (await readAnalyzerReport(scope, await deck()))[providerId];
  assert.equal(report.status, 'Pending');
  assert.ok(report.nextAttemptAt && report.updatedAt);
  assert.equal(Date.parse(report.nextAttemptAt) - Date.parse(report.updatedAt), 15_000);
  const { rows: [job] } = await database.query('SELECT attempts, lease_until, lease_token, error FROM analyzer_jobs');
  assert.equal(job.attempts, 1);
  assert.equal(job.lease_until, null);
  assert.equal(job.lease_token, null);
  assert.doesNotMatch(job.error, /Synthetic timeout/);
});

test('bounded analyzer batches recover expired leases without exceeding four attempts', integration, async t => {
  const { database, scope, save } = await account(t);
  enableMocks(t);
  await save(firstId, completeSnapshot());
  await save(secondId, completeSnapshot('Island'));
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  const options = { maxJobs: 2, deadline: Date.now() + 60_000, jobTimeoutMs: 1000 };
  await runAnalyzerTick([], options); // Dispatch without claiming.
  await database.query(`UPDATE analyzer_jobs SET status = 'analyzing', attempts = 1,
    lease_token = gen_random_uuid(), lease_until = now() + interval '75 seconds'`);
  let calls = 0;
  const runner = provider(async () => {
    calls++;
    return { kind: 'completed', score: 6, breakdown: [] };
  });
  assert.equal((await runAnalyzerTick([runner], options)).attempted, 0, 'active leases prevent duplicate work');
  await database.query(`UPDATE analyzer_jobs SET lease_until = now() - interval '1 second',
    attempts = CASE WHEN deck_hash = $1 THEN 4 ELSE 1 END`, [analyzerDeck(completeSnapshot())!.hash]);
  assert.equal((await runAnalyzerTick([runner], options)).attempted, 1);
  assert.equal(calls, 1);
  const { rows } = await database.query('SELECT status, attempts, lease_until, lease_token FROM analyzer_jobs ORDER BY attempts');
  assert.deepEqual(rows, [
    { status: 'completed', attempts: 2, lease_until: null, lease_token: null },
    { status: 'failed', attempts: 4, lease_until: null, lease_token: null },
  ]);
});

test('bounded analyzer adapter time is clamped after claim latency and to provider limits', integration, async t => {
  const { scope, save } = await account(t);
  enableMocks(t);
  await save(firstId, completeSnapshot());
  assert.equal(await setAnalyzerConsent(scope, providerId, true), true);
  const now = Date.now();
  let clockReads = 0;
  const clock = t.mock.method(Date, 'now', () => {
    clockReads++;
    // The initial affordability check and pre-claim check fit a full timeout.
    // Simulate time spent in claim/acceptance without sleeping or changing PostgreSQL's clock.
    return now + (clockReads >= 3 ? 3000 : 0);
  });
  const timeouts: number[] = [];
  const timeout = t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    timeouts.push(milliseconds);
    return new AbortController().signal;
  });
  const runner = provider(async () => ({ kind: 'completed', score: 6, breakdown: [] }));
  assert.equal((await runAnalyzerTick([runner], {
    maxJobs: 1, deadline: now + 9000, jobTimeoutMs: 5000,
  })).attempted, 1);
  assert.deepEqual(timeouts, [2000], 'claim latency reduces adapter time, preserving the four-second reserve');
  clock.mock.restore();
  timeout.mock.restore();
  await save(secondId, completeSnapshot('Island'));
  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    timeouts.push(milliseconds);
    return new AbortController().signal;
  });
  assert.equal((await runAnalyzerTick([runner], {
    maxJobs: 1, deadline: Date.now() + 60_000, jobTimeoutMs: 60_000,
  })).attempted, 1);
  assert.deepEqual(timeouts, [2000, 10_000], 'the requested timeout cannot increase the mock provider limit');
});
