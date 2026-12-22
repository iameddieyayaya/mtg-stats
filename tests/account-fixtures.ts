import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { betterAuth } from 'better-auth';
import { testUtils } from 'better-auth/plugins';
import pg from 'pg';
import assert from 'node:assert/strict';
import { advanceAccountSync } from '../lib/account-sync';
import { connectAccountProfile } from '../lib/account-store';

export const authOrigin = 'http://127.0.0.1:3000';
const authSecret = 'local-fixture-only-z472GFA3-29YHeQn';
const globalDb = globalThis as typeof globalThis & { mtgPool?: pg.Pool };

export async function accountFixture(t: TestContext, databaseUrl: string) {
  const schema = `ledger_account_${randomUUID().replaceAll('-', '')}`;
  const scoped = new URL(databaseUrl);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  const admin = new pg.Client({ connectionString: databaseUrl });
  const originalEnv = process.env;
  const previousPool = globalDb.mtgPool;
  let database: pg.Pool | undefined;
  await admin.connect();
  t.after(async () => {
    try {
      await database?.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      globalDb.mtgPool = previousPool;
      process.env = originalEnv;
      await admin.end();
    }
  });
  // Schemas isolate rows, not PostgreSQL advisory locks. Serialize independent sync fixtures.
  await admin.query('SELECT pg_advisory_lock(542801, 99)');
  await admin.query(`CREATE SCHEMA ${schema}`);
  process.env = { ...originalEnv, DATABASE_URL: scoped.toString(), BETTER_AUTH_URL: authOrigin,
    BETTER_AUTH_SECRET: authSecret, GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret',
    MOXFIELD_ACCOUNT_SYNC_MINUTES: '1440',
    MOXFIELD_DIRECT_PROFILE: '', MOXFIELD_APPROVED_DECK_URL: '',
    MOXFIELD_MIN_REQUEST_INTERVAL_MS: '100' };
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: process.env, stdio: 'pipe' });
  database = globalDb.mtgPool = new pg.Pool({ connectionString: scoped.toString(), max: 8, connectionTimeoutMillis: 5000 });
  const auth = betterAuth({ baseURL: authOrigin, secret: authSecret, database, plugins: [testUtils()] });
  return { database, users: (await auth.$context).test };
}

export type AccountListing = {
  publicId: string; name: string; visibility: string; format: string;
  createdByUser: { userName: string }; lastUpdatedAt?: string | null;
};

export function accountListing(id: string, profile: string, overrides: Partial<AccountListing> = {}): AccountListing {
  return { publicId: id, name: `Deck ${id}`, visibility: 'public', format: 'commander',
    createdByUser: { userName: profile }, lastUpdatedAt: '2026-12-01T00:00:00Z', ...overrides };
}

/** Public API-only fixtures; an unexpected host or endpoint always fails the test. */
export async function accountSyncFixture(t: TestContext, databaseUrl: string) {
  const base = await accountFixture(t, databaseUrl);
  const requests: URL[] = [];
  const rosters = new Map<string, { inventory: AccountListing[]; pins: AccountListing[] }>();
  const owners = new Map<string, string>();
  let reply: ((url: URL) => Response | undefined | Promise<Response | undefined>) | undefined;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === 'https://api.scryfall.com/cards/collection') return Response.json({ object: 'list', data: [] });
    assert.equal(url.origin, 'https://api2.moxfield.com');
    assert.ok(url.pathname === '/v2/decks/search-sfw' || /^\/v3\/decks\/all\/[A-Za-z0-9_-]{22}$/.test(url.pathname));
    requests.push(url);
    const override = await reply?.(url);
    if (override) return override;
    if (url.pathname === '/v2/decks/search-sfw') {
      const profile = url.searchParams.get('authorUserNames')!.toLowerCase();
      const roster = rosters.get(profile) ?? { inventory: [], pins: [] };
      const pageNumber = Number(url.searchParams.get('pageNumber'));
      const pageSize = Number(url.searchParams.get('pageSize'));
      assert.ok(pageSize === 12 || pageSize === 100);
      const data = roster.inventory.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
      return Response.json({ pageNumber, pageSize, totalPages: Math.ceil(roster.inventory.length / pageSize),
        totalResults: roster.inventory.length, data, ...(pageSize === 12 ? { pinned: roster.pins } : {}) });
    }
    const publicId = url.pathname.split('/').at(-1)!;
    assert.ok(owners.has(publicId), 'a deck fetch must correspond to a registered owned deck');
    return Response.json({ publicId, name: `Saved ${publicId}`, visibility: 'public', format: 'commander',
      createdByUser: { userName: owners.get(publicId) }, colorIdentity: [],
      boards: { mainboard: { count: 1, cards: { land: { quantity: 1,
        card: { name: 'Forest', type_line: 'Basic Land', mana_cost: '', cmc: 0 } } } },
      commanders: { count: 0, cards: {} } } });
  });
  const add = async (profile: string, ids: string[] = [], pinned = ids) => {
    const user = await base.users.saveUser(base.users.createUser({ email: `${profile}@example.test` }));
    await connectAccountProfile(user.id, profile);
    rosters.set(profile.toLowerCase(), { inventory: ids.map(id => accountListing(id, profile)),
      pins: pinned.map(id => accountListing(id, profile)) });
    ids.concat(pinned).forEach(id => owners.set(id, profile));
    return user.id;
  };
  const release = (userId: string) => base.database.query(`UPDATE account_workspaces SET next_sync_at = NULL WHERE user_id = $1`, [userId]);
  const finish = async (userId: string) => {
    for (let step = 0; step < 25; step++) {
      const before = requests.length;
      const progress = await advanceAccountSync(userId);
      assert.ok(requests.length - before <= 1, 'each step makes at most one Moxfield request');
      if (progress.status !== 'running') return progress;
    }
    assert.fail('bounded fixture did not complete');
  };
  const unblock = () => base.database.query(`UPDATE dashboard_settings SET upstream_blocked_until = NULL,
    upstream_next_request_at = NULL`);
  return { ...base, requests, rosters, owners, add, release, finish, unblock,
    respond: (handler?: typeof reply) => { reply = handler; } };
}
