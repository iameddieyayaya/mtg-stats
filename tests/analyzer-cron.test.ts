import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POST } from '../app/api/cron/analyzers/route';
import { accountFixture } from './account-fixtures';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-vercel-analyzer-secret-12345678';
const legacySecret = 'test-only-legacy-scheduler-secret-12345678';
const liveFlags = {
  EDH_POWER_LEVEL_MODE: 'off', EDHCHECK_MODE: 'browser',
  EDHCHECK_BROWSER_APPROVED: 'yes', EDHCHECK_INTERVAL_MS: '60000',
};

function tick(bearer?: string) {
  return POST(new Request('http://localhost/api/cron/analyzers', {
    method: 'POST', headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
  }));
}

test('analyzer schedule only accepts CRON_SECRET, never the legacy sync key', async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, ...liveFlags, VERCEL_ENV: 'production', CRON_SECRET: secret, SYNC_CRON_KEY: legacySecret };
  assert.equal((await tick()).status, 401);
  assert.equal((await tick(legacySecret)).status, 401);
  delete process.env.CRON_SECRET;
  assert.equal((await tick(secret)).status, 401);
});

test('authenticated preview cannot execute live jobs even with provider flags enabled', async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, ...liveFlags, VERCEL_ENV: 'preview', CRON_SECRET: secret, ANALYZER_PREVIEW_SMOKE: 'no' };
  delete process.env.DATABASE_URL;
  const response = await tick(secret);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'disabled', dispatched: 0, attempted: 0 });
});

test('authenticated production tick skips an overlapping invocation before claiming a job', {
  skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.',
}, async t => {
  assert.ok(databaseUrl);
  const { database } = await accountFixture(t, databaseUrl);
  process.env = { ...process.env, ...liveFlags, VERCEL_ENV: 'production', CRON_SECRET: secret, ANALYZER_PREVIEW_SMOKE: 'yes' };
  const connection = await database.connect();
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(542801, 712)');
    const response = await tick(secret);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'busy', dispatched: 0, attempted: 0 });
  } finally {
    await connection.query('ROLLBACK');
    connection.release();
  }
});
