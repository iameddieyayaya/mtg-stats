import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceAccountSync, startAccountSync } from '../lib/account-sync';
import { claimAccountImport, connectAccountProfile, getAccountCollectionCounts, getAccountDeck,
  getAccountWorkspace, listAccountDecks, saveAccountImport } from '../lib/account-store';
import type { Snapshot } from '../lib/types';
import { accountListing, accountSyncFixture } from './account-fixtures';

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.', timeout: 20_000 };
const profile = 'sync_fixture';
const first = 'A'.repeat(22);
const second = 'B'.repeat(22);
const third = 'C'.repeat(22);
const manual = 'D'.repeat(22);
const imported: Snapshot = { name: 'Manual import', cards: [{ board: 'main', name: 'Opt', quantity: 1,
  printing: null, tags: ['Card Draw'] }], completeBoards: ['main', 'commander'], tagScope: 'deck',
  colorIdentity: ['U'], price: null, averageManaValue: null, strategy: null };

test('connecting atomically queues every valid profile, dedupes, and exposes inventory independently of favorites', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first, second], [first]);
  const initial = await getAccountWorkspace(userId);
  assert.ok(initial?.syncRun);
  assert.equal(initial.lastSyncAt, null);
  assert.equal(initial.syncError, false);
  assert.equal(initial.retryWaiting, false);
  await connectAccountProfile(userId, profile.toUpperCase());
  assert.equal((await getAccountWorkspace(userId))?.syncRun, initial.syncRun);
  assert.equal((await startAccountSync(userId)).status, 'running');
  assert.deepEqual(f.requests, [], 'queueing never contacts Moxfield');
  assert.deepEqual(await f.finish(userId), { status: 'complete', total: 2, refreshed: 2, failed: 0 });
  assert.deepEqual((await listAccountDecks(userId)).map(deck => deck.id), [first]);
  assert.deepEqual((await listAccountDecks(userId, profile, 'all')).map(deck => deck.id), [first, second]);
  assert.equal((await getAccountDeck(userId, second))?.isFavorite, false);
  assert.deepEqual(await getAccountCollectionCounts(userId, profile), { all: 2, favorites: 1 });
  assert.ok((await getAccountWorkspace(userId))?.lastSyncAt);
  assert.equal((await getAccountWorkspace(userId))?.syncRun, null);
  assert.equal((await startAccountSync(userId)).status, 'limited');
  await assert.rejects(connectAccountProfile(userId, 'bad/profile'));
});

test('pins and inventory require owned public non-package rows, with deck ownership rechecked before saving', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first, second, third], [first]);
  f.rosters.set(profile, { inventory: [
    accountListing(first, profile), accountListing(second, profile, { createdByUser: { userName: 'someone_else' } }),
    accountListing(third, profile, { visibility: 'private' }), accountListing(manual, profile, { format: 'package' }),
  ], pins: [accountListing(first, profile), accountListing(second, 'someone_else'), accountListing(third, profile, { visibility: 'private' })] });
  assert.equal((await f.finish(userId)).status, 'complete');
  assert.deepEqual((await listAccountDecks(userId, undefined, 'all')).map(deck => deck.id), [first]);
  assert.equal(await getAccountDeck(userId, second), null);
  assert.equal(await getAccountDeck(userId, third), null);
  assert.equal(await getAccountDeck(userId, manual), null);
  await f.release(userId);
  await startAccountSync(userId);
  await f.database.query(`UPDATE account_decks SET last_success = now() - interval '8 days' WHERE user_id = $1`, [userId]);
  f.respond(url => url.pathname.endsWith(first) ? new Response(null, { status: 403 }) : undefined);
  assert.equal((await f.finish(userId)).failed, 1);
  assert.equal(await getAccountDeck(userId, first), null);
  const { rows: [preserved] } = await f.database.query(`SELECT remote_snapshot FROM account_decks WHERE user_id = $1 AND id = $2`, [userId, first]);
  assert.ok(preserved.remote_snapshot, 'a denied fetch never destroys the last good saved snapshot');
  assert.equal((await getAccountWorkspace(userId))?.syncError, true);
});

test('inventory stages one bounded page per step and does not reconcile until the complete roster validates', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  await f.finish(userId);
  const previous = await listAccountDecks(userId, undefined, 'all');
  const ids = Array.from({ length: 101 }, (_, index) => String(index).padStart(22, '0'));
  f.rosters.set(profile, { inventory: ids.map(id => accountListing(id, profile)), pins: [] });
  await f.release(userId);
  await startAccountSync(userId);
  const run = (await getAccountWorkspace(userId))?.syncRun;
  await advanceAccountSync(userId); // pins
  await advanceAccountSync(userId); // first 100 observed rows
  assert.deepEqual(await listAccountDecks(userId, undefined, 'all'), previous);
  const { rows: [checkpoint] } = await f.database.query(`SELECT sync_page, sync_total_results FROM account_workspaces WHERE user_id = $1`, [userId]);
  assert.deepEqual(checkpoint, { sync_page: 2, sync_total_results: 101 });
  assert.equal((await startAccountSync(userId)).status, 'running');
  assert.equal((await getAccountWorkspace(userId))?.syncRun, run, 'resume keeps the persisted generation');
  await advanceAccountSync(userId);
  assert.equal((await listAccountDecks(userId, undefined, 'all')).length, 101);
  assert.equal(await getAccountDeck(userId, first), null);
  const inventoryRequests = f.requests.filter(url => url.searchParams.get('pageSize') === '100');
  assert.deepEqual(inventoryRequests.map(url => url.searchParams.get('pageNumber')), ['1', '1', '2']);
});

test('duplicate pages and changed totals preserve last good collection and restart staging after durable backoff', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  await f.finish(userId);
  const before = await listAccountDecks(userId, undefined, 'all');
  const ids = Array.from({ length: 101 }, (_, index) => String(index).padStart(22, '0'));
  f.rosters.set(profile, { inventory: ids.map(id => accountListing(id, profile)), pins: [] });
  await f.release(userId);
  await startAccountSync(userId);
  await advanceAccountSync(userId);
  await advanceAccountSync(userId);
  f.respond(url => url.searchParams.get('pageNumber') === '2' ? Response.json({
    pageNumber: 2, pageSize: 100, totalPages: 2, totalResults: 101, data: [accountListing(ids[0], profile)],
  }) : undefined);
  assert.equal((await advanceAccountSync(userId)).status, 'failed');
  assert.deepEqual(await listAccountDecks(userId, undefined, 'all'), before);
  const { rows: [state] } = await f.database.query(`SELECT sync_page, sync_pins_loaded, sync_failures,
    next_sync_at > now() AS delayed FROM account_workspaces WHERE user_id = $1`, [userId]);
  assert.deepEqual(state, { sync_page: 1, sync_pins_loaded: false, sync_failures: 1, delayed: true });
  const calls = f.requests.length;
  assert.equal((await advanceAccountSync(userId)).status, 'limited');
  assert.equal(f.requests.length, calls);
  f.respond();
  f.rosters.set(profile, { inventory: [], pins: [] });
  await f.release(userId);
  assert.equal((await f.finish(userId)).status, 'complete');
  assert.deepEqual(await listAccountDecks(userId, undefined, 'all'), []);
  // A different reported total on page two must also abort before reconciliation.
  f.rosters.set(profile, { inventory: ids.map(id => accountListing(id, profile)), pins: [] });
  await f.release(userId);
  await startAccountSync(userId);
  await advanceAccountSync(userId);
  await advanceAccountSync(userId);
  f.respond(url => url.searchParams.get('pageNumber') === '2' ? Response.json({
    pageNumber: 2, pageSize: 100, totalPages: 2, totalResults: 102,
    data: [accountListing(ids[100], profile), accountListing(first, profile)],
  }) : undefined);
  assert.equal((await advanceAccountSync(userId)).status, 'failed');
  assert.deepEqual(await listAccountDecks(userId, undefined, 'all'), []);
});

test('changed revisions replace saved metadata and deck tags rather than preserving stale analysis inputs', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  await f.finish(userId);
  f.rosters.set(profile, { inventory: [accountListing(first, profile, { lastUpdatedAt: '2026-12-03T00:00:00Z' })],
    pins: [accountListing(first, profile)] });
  f.respond(url => url.pathname.includes('/v3/') ? Response.json({
    publicId: first, name: 'Changed deck', visibility: 'public', format: 'commander',
    createdByUser: { userName: profile }, colorIdentity: ['U'],
    boards: { mainboard: { count: 2, cards: { spell: { quantity: 2,
      card: { name: 'Opt', type_line: 'Instant', mana_cost: '{U}', cmc: 1 } } } },
    commanders: { count: 0, cards: {} } }, authorTags: { Opt: ['Card Draw'] },
  }) : undefined);
  await f.release(userId);
  await startAccountSync(userId);
  await f.finish(userId);
  const saved = (await getAccountDeck(userId, first))?.remoteSnapshot;
  assert.equal(saved?.name, 'Changed deck');
  assert.deepEqual(saved?.colorIdentity, ['U']);
  assert.equal(saved?.cards[0].name, 'Opt');
  assert.deepEqual(saved?.cards[0].tags, ['Card Draw']);
});

test('unchanged revisions reuse snapshots without rewriting JSON, but changed, absent and old revisions refresh', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  await f.finish(userId);
  const { rows: [original] } = await f.database.query(`SELECT remote_snapshot, last_success FROM account_decks WHERE user_id = $1`, [userId]);
  const deckRequests = () => f.requests.filter(url => url.pathname.includes('/v3/')).length;
  assert.equal(deckRequests(), 1);
  await f.release(userId);
  await startAccountSync(userId);
  await f.finish(userId);
  assert.equal(deckRequests(), 1);
  const { rows: [reused] } = await f.database.query(`SELECT remote_snapshot, last_success FROM account_decks WHERE user_id = $1`, [userId]);
  assert.deepEqual(reused.remote_snapshot, original.remote_snapshot);
  assert.deepEqual(reused.last_success, original.last_success, 'cache hits do not extend the seven-day forced refresh bound');
  for (const revision of ['2026-12-02T00:00:00Z', null]) {
    f.rosters.set(profile, { inventory: [accountListing(first, profile, { lastUpdatedAt: revision })], pins: [accountListing(first, profile)] });
    await f.release(userId);
    await startAccountSync(userId);
    await f.finish(userId);
  }
  assert.equal(deckRequests(), 3);
  await f.release(userId);
  await startAccountSync(userId);
  await f.finish(userId);
  assert.equal(deckRequests(), 4, 'missing revision is never cached indefinitely');
  f.rosters.set(profile, { inventory: [accountListing(first, profile)], pins: [accountListing(first, profile)] });
  await f.release(userId);
  await startAccountSync(userId);
  await f.finish(userId);
  await f.database.query(`UPDATE account_decks SET last_success = now() - interval '8 days' WHERE user_id = $1`, [userId]);
  await f.release(userId);
  await startAccountSync(userId);
  await f.finish(userId);
  assert.equal(deckRequests(), 6);
});

test('transient deck errors preserve snapshots, retry the captured step with bounded exponential backoff, and recover', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  await f.finish(userId);
  const before = (await getAccountDeck(userId, first))?.remoteSnapshot;
  await f.database.query(`UPDATE account_decks SET remote_revision = NULL WHERE user_id = $1`, [userId]);
  await f.release(userId);
  await startAccountSync(userId);
  await advanceAccountSync(userId);
  await advanceAccountSync(userId);
  const run = (await getAccountWorkspace(userId))?.syncRun;
  f.respond(url => url.pathname.includes('/v3/') ? new Response(null, { status: 503 }) : undefined);
  for (const minutes of [5, 10]) {
    assert.equal((await advanceAccountSync(userId)).status, 'failed');
    const { rows: [state] } = await f.database.query(`SELECT sync_failures, extract(epoch FROM (next_sync_at - now()))::int AS seconds
      FROM account_workspaces WHERE user_id = $1`, [userId]);
    assert.ok(Math.abs(state.seconds - minutes * 60) <= 2);
    assert.deepEqual((await getAccountDeck(userId, first))?.remoteSnapshot, before);
    assert.equal((await getAccountWorkspace(userId))?.syncRun, run);
    assert.equal((await getAccountWorkspace(userId))?.syncError, true);
    await f.release(userId);
  }
  f.respond();
  assert.equal((await f.finish(userId)).status, 'complete');
  assert.equal((await getAccountWorkspace(userId))?.syncError, false);
});

test('429 backoff is global and keeps the exact pending generation without mutating saved decks', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  const other = await f.add('other_profile', [second]);
  const run = (await getAccountWorkspace(userId))?.syncRun;
  f.respond(() => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
  assert.equal((await advanceAccountSync(userId)).status, 'limited');
  assert.equal((await advanceAccountSync(other)).status, 'limited');
  assert.equal(f.requests.length, 1);
  assert.equal((await getAccountWorkspace(userId))?.syncRun, run);
  f.respond();
  await f.unblock();
  assert.equal((await f.finish(userId)).status, 'complete');
});

test('profile and generation CAS discard in-flight writes; accounts and stale expected profiles cannot cross access', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first]);
  const other = await f.add('other_profile', [second]);
  await f.finish(userId);
  assert.equal(await getAccountDeck(other, first), null);
  assert.deepEqual(await listAccountDecks(userId, 'other_profile', 'all'), []);
  await f.release(userId);
  await startAccountSync(userId);
  f.respond(async () => {
    await connectAccountProfile(userId, 'replacement');
    return undefined;
  });
  assert.equal((await advanceAccountSync(userId)).status, 'unavailable');
  assert.deepEqual(await listAccountDecks(userId, undefined, 'all'), []);
  f.respond();
  await connectAccountProfile(userId, profile);
  await advanceAccountSync(userId);
  await advanceAccountSync(userId);
  await f.database.query(`UPDATE account_decks SET remote_revision = NULL WHERE user_id = $1`, [userId]);
  f.respond(async url => {
    if (url.pathname.includes('/v3/')) await f.database.query(`UPDATE account_workspaces SET sync_run = gen_random_uuid() WHERE user_id = $1`, [userId]);
    return undefined;
  });
  assert.equal((await advanceAccountSync(userId)).status, 'unavailable');
  assert.equal((await getAccountDeck(userId, first))?.remoteSnapshot?.name, `Saved ${first}`);
});

test('remote removals preserve manual imports and last good JSON while hiding stale non-imported decks', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add(profile, [first, second, manual]);
  const token = await claimAccountImport(userId, profile);
  assert.ok(token);
  assert.equal(await saveAccountImport(userId, profile, token, manual, imported), true);
  await f.finish(userId);
  f.rosters.set(profile, { inventory: [], pins: [] });
  await f.release(userId);
  await startAccountSync(userId);
  await f.finish(userId);
  assert.deepEqual((await listAccountDecks(userId)).map(deck => deck.id), [manual]);
  assert.deepEqual((await listAccountDecks(userId, undefined, 'all')).map(deck => deck.id), [manual]);
  assert.equal((await getAccountDeck(userId, manual))?.importedSnapshot?.name, imported.name);
  assert.equal((await getAccountDeck(userId, manual))?.remoteSnapshot, null, 'a removed remote snapshot cannot override the saved import');
  assert.equal(await getAccountDeck(userId, first), null);
  const { rows } = await f.database.query(`SELECT remote_snapshot FROM account_decks WHERE user_id = $1 AND id = $2`, [userId, first]);
  assert.ok(rows[0].remote_snapshot);
});
