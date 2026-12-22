import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { advanceAccountSync, runScheduledAccountSync, startAccountSync } from '../lib/account-sync';
import { connectAccountProfile, getAccountDeck, getAccountWorkspace } from '../lib/account-store';
import { accountFixture, accountSyncFixture } from './account-fixtures';

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.', timeout: 20_000 };
const first = 'A'.repeat(22);
const second = 'B'.repeat(22);

test('all profiles automatically sync from their atomic connect queue, including empty collections', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const alice = await f.add('auto_alice', [first]);
  const bob = await f.add('auto_bob', [second]);
  const empty = await f.add('auto_empty');
  const result = await runScheduledAccountSync();
  assert.equal(result.status, 'idle');
  assert.equal(result.completed, 3);
  assert.equal(result.steps, 11);
  assert.ok((await getAccountDeck(alice, first))?.remoteSnapshot);
  assert.ok((await getAccountDeck(bob, second))?.remoteSnapshot);
  assert.equal(await getAccountDeck(bob, first), null);
  assert.ok((await getAccountWorkspace(empty))?.lastSyncAt);
  assert.equal((await getAccountWorkspace(empty))?.syncRun, null);
  assert.equal((await runScheduledAccountSync()).steps, 0);
  const { rows } = await f.database.query(`SELECT next_auto_sync_at =
    date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '24 hours' AS daily
    FROM account_workspaces`);
  assert.ok(rows.every(row => row.daily), 'default daily due time uses a UTC boundary, not a jitter-sensitive rolling 24 hours');
});

test('a targeted after-response kick processes only the captured authenticated workspace', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const alice = await f.add('auto_alice', [first]);
  const bob = await f.add('auto_bob', [second]);
  assert.equal((await runScheduledAccountSync(alice)).completed, 1);
  assert.ok((await getAccountWorkspace(bob))?.syncRun);
  assert.equal(await getAccountDeck(bob, second), null);
  assert.ok(f.requests.every(url => !url.href.includes('auto_bob')));
  assert.equal((await runScheduledAccountSync('missing-user')).steps, 0);
  assert.equal((await runScheduledAccountSync(bob)).completed, 1);
});

test('pre-inventory migration rows become eligible, safely backfilling remote favorites without changing imports or snapshots', integration, async t => {
  const { database } = await accountFixture(t, databaseUrl!);
  const client = await database.connect();
  const schema = `old_sync_${randomUUID().replaceAll('-', '')}`;
  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET LOCAL search_path = ${schema}`);
    await client.query(`CREATE TABLE "user" (id text PRIMARY KEY)`);
    await client.query(await readFile(new URL('../db/007_account_workspaces.sql', import.meta.url), 'utf8'));
    await client.query(await readFile(new URL('../db/010_account_auto_sync.sql', import.meta.url), 'utf8'));
    await client.query(`INSERT INTO "user" VALUES ('old-user')`);
    await client.query(`INSERT INTO account_workspaces (user_id, profile, next_sync_at, next_auto_sync_at)
      VALUES ('old-user', 'old_profile', now() + interval '1 day', now() + interval '1 day')`);
    const snapshot = { name: 'Last good snapshot', cards: [] };
    await client.query(`INSERT INTO account_decks (user_id, profile, id, remote_favorite, remote_snapshot, imported_snapshot, manual_favorite)
      VALUES ('old-user', 'old_profile', $1, true, $3, NULL, false),
        ('old-user', 'old_profile', $2, false, NULL, $3, true)`, [first, second, snapshot]);
    await client.query(await readFile(new URL('../db/011_account_sync_inventory.sql', import.meta.url), 'utf8'));
    const { rows: [workspace] } = await client.query(`SELECT next_sync_at, next_auto_sync_at FROM account_workspaces`);
    assert.deepEqual(workspace, { next_sync_at: null, next_auto_sync_at: null });
    const { rows } = await client.query(`SELECT id, remote_present, remote_snapshot, imported_snapshot, manual_favorite
      FROM account_decks ORDER BY id`);
    assert.deepEqual(rows, [
      { id: first, remote_present: true, remote_snapshot: snapshot, imported_snapshot: null, manual_favorite: false },
      { id: second, remote_present: false, remote_snapshot: null, imported_snapshot: snapshot, manual_favorite: true },
    ]);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('pre-existing workspaces without a pending generation are picked up and persisted runs resume without rediscovery', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_existing', [first]);
  await f.database.query(`UPDATE account_workspaces SET sync_run = NULL WHERE user_id = $1`, [userId]);
  const initial = await runScheduledAccountSync(userId);
  assert.equal(initial.started, 1);
  assert.equal(initial.completed, 1);
  await f.release(userId);
  await startAccountSync(userId);
  await advanceAccountSync(userId);
  await advanceAccountSync(userId);
  const captured = (await getAccountWorkspace(userId))?.syncRun;
  assert.ok(captured);
  const count = f.requests.length;
  assert.equal((await runScheduledAccountSync(userId)).completed, 1);
  assert.equal(f.requests.length, count, 'remaining unchanged-revision work requires no refetch or rediscovery');
});

test('configured cadence accepts 15–10080 minutes and defaults invalid values to a daily UTC boundary', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_cadence');
  for (const configured of ['15', '10080', '0', '14', '10081', '1.5', 'invalid']) {
    process.env.MOXFIELD_ACCOUNT_SYNC_MINUTES = configured;
    await f.release(userId);
    await startAccountSync(userId);
    assert.equal((await runScheduledAccountSync(userId)).completed, 1);
    const minutes = ['15', '10080'].includes(configured) ? Number(configured) : 1440;
    const { rows: [due] } = await f.database.query(`SELECT CASE WHEN $2::int >= 1440 THEN
      next_auto_sync_at = date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + $2 * interval '1 minute'
      ELSE abs(extract(epoch FROM (next_auto_sync_at - now())) - $2 * 60) < 2 END AS aligned
      FROM account_workspaces WHERE user_id = $1`, [userId, minutes]);
    assert.equal(due.aligned, true);
  }
});

test('scheduler honors persisted transient backoff and global rate limits without changing the pending generation', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_retry');
  f.respond(() => new Response(null, { status: 503 }));
  const failed = await runScheduledAccountSync(userId);
  assert.equal(failed.failed, 1);
  const captured = (await getAccountWorkspace(userId))?.syncRun;
  assert.ok(captured);
  assert.equal((await getAccountWorkspace(userId))?.retryWaiting, true);
  assert.equal((await startAccountSync(userId)).status, 'limited', 'manual requests cannot bypass persistent retry backoff');
  assert.equal((await runScheduledAccountSync(userId)).steps, 0);
  assert.equal(f.requests.length, 1);
  await f.release(userId);
  f.respond(() => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
  assert.equal((await runScheduledAccountSync(userId)).status, 'limited');
  const calls = f.requests.length;
  assert.equal((await runScheduledAccountSync(userId)).status, 'limited');
  assert.equal(f.requests.length, calls);
  assert.equal((await getAccountWorkspace(userId))?.syncRun, captured);
  f.respond();
  await f.unblock();
  assert.equal((await runScheduledAccountSync(userId)).completed, 1);
  assert.equal((await getAccountWorkspace(userId))?.syncError, false);
});

test('persistent transient backoff is capped at six hours even after repeated failures', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_capped');
  await f.database.query(`UPDATE account_workspaces SET sync_failures = 9 WHERE user_id = $1`, [userId]);
  f.respond(() => new Response(null, { status: 503 }));
  assert.equal((await runScheduledAccountSync(userId)).failed, 1);
  const { rows: [state] } = await f.database.query(`SELECT sync_failures,
    extract(epoch FROM (next_sync_at - now()))::int AS seconds FROM account_workspaces WHERE user_id = $1`, [userId]);
  assert.equal(state.sync_failures, 9);
  assert.ok(Math.abs(state.seconds - 21600) <= 2);
});

test('dotted profile handles accepted at intake are automatically scheduled without an allowlist', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto.dotted-name', [first]);
  assert.equal((await runScheduledAccountSync(userId)).completed, 1);
  assert.ok((await getAccountDeck(userId, first))?.remoteSnapshot);
  assert.ok(f.requests.some(url => url.searchParams.get('authorUserNames') === 'auto.dotted-name'));
});

test('shared locks and request slots outside the tick deadline do not consume pending work', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_lock');
  const lock = await f.database.connect();
  try {
    await lock.query('SELECT pg_advisory_lock(542801, 1)');
    assert.equal((await runScheduledAccountSync(userId)).status, 'busy');
    assert.deepEqual(f.requests, []);
  } finally {
    await lock.query('SELECT pg_advisory_unlock(542801, 1)');
    lock.release();
  }
  await f.database.query(`UPDATE dashboard_settings SET upstream_next_request_at = now() + interval '2 minutes'`);
  assert.equal((await runScheduledAccountSync(userId)).status, 'limited');
  assert.deepEqual(f.requests, []);
  await f.unblock();
  assert.equal((await runScheduledAccountSync(userId)).completed, 1);
});

test('per-workspace turns and global step limits bound ticks while larger jobs resume from durable state', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const large = await f.add('auto_large', Array.from({ length: 10 }, (_, index) => String(index).repeat(22)));
  const small = await f.add('auto_small');
  const result = await runScheduledAccountSync();
  assert.equal(result.steps, 10);
  assert.equal(result.completed, 1);
  assert.ok((await getAccountWorkspace(large))?.syncRun);
  assert.equal((await getAccountWorkspace(small))?.syncRun, null);
  const discovery = f.requests.filter(url => url.searchParams.get('authorUserNames') === 'auto_large').length;
  assert.equal(discovery, 2);
  assert.equal((await runScheduledAccountSync(large)).completed, 1);
  assert.equal(f.requests.filter(url => url.searchParams.get('authorUserNames') === 'auto_large').length, discovery);
  for (let index = 0; index < 8; index++) await f.add(`auto_bound_${index}`);
  const bounded = await runScheduledAccountSync();
  assert.equal(bounded.steps, 20);
  assert.equal(bounded.status, 'budget');
  assert.equal(bounded.completed, 6);
  assert.equal((await runScheduledAccountSync()).completed, 2);
});

test('wall-clock budget yields after a persisted step and a new invocation resumes it', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_deadline', [first]);
  const now = Date.now.bind(Date);
  let elapsed = 0;
  const clock = t.mock.method(Date, 'now', () => now() + elapsed);
  f.respond(() => { elapsed = 31_000; return undefined; });
  try {
    const result = await runScheduledAccountSync(userId);
    assert.equal(result.status, 'budget');
    assert.equal(result.steps, 1);
    assert.ok((await getAccountWorkspace(userId))?.syncRun);
    assert.equal(f.requests.length, 1);
  } finally { clock.mock.restore(); }
  f.respond();
  assert.equal((await runScheduledAccountSync(userId)).completed, 1);
  assert.equal(f.requests.filter(url => url.searchParams.get('pageSize') === '12').length, 1);
});

test('profile replacement during selection cannot start or write another profile under the stale generation', integration, async t => {
  const f = await accountSyncFixture(t, databaseUrl!);
  const userId = await f.add('auto_original', [first]);
  f.respond(async () => { await connectAccountProfile(userId, 'auto_replacement'); return undefined; });
  const result = await runScheduledAccountSync(userId);
  assert.equal(result.completed, 0);
  assert.equal((await getAccountWorkspace(userId))?.profile, 'auto_replacement');
  assert.ok((await getAccountWorkspace(userId))?.syncRun, 'replacement is itself atomically queued');
  assert.equal(await getAccountDeck(userId, first), null);
  f.respond();
  assert.equal((await runScheduledAccountSync(userId)).completed, 1);
});
