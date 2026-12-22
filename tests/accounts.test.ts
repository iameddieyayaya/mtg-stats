import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { favoriteRows } from '../lib/analytics';
import { importAccountExport, parseAccountProfile } from '../lib/account-intake';
import { claimAccountImport, connectAccountProfile, getAccountDeck, getAccountWorkspace, listAccountDecks, saveAccountImport } from '../lib/account-store';
import { parseExportForm } from '../lib/export-form';
import { sessionRole } from '../lib/auth';
import { DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES } from '../lib/types';
import { accountFixture, authOrigin } from './account-fixtures';

const example = '1 Growth Spiral (RNA) 178 #Ramp #Card Draw\n3 Opt (ELD) 59 #Card Draw- #P-Cantrips\nCOMMANDER:';
const sharedId = 'A'.repeat(22);
const privateId = 'B'.repeat(22);
const settings = { mappings: DEFAULT_MAPPINGS, scoringRules: DEFAULT_SCORING_RULES };
const databaseUrl = process.env.TEST_DATABASE_URL;

function exportForm(name: string, id = sharedId, attested = true, exportText = example) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ name, deckUrl: `https://moxfield.com/decks/${id}`, exportText, mode: 'owner', scope: 'deck' })) form.set(key, value);
  if (attested) form.set('tagAttested', 'on');
  return form;
}

test('account profile accepts Moxfield handles and profile URLs, not arbitrary destinations', () => {
  assert.equal(parseAccountProfile(' Philthy_Mofo '), 'philthy_mofo');
  assert.equal(parseAccountProfile('https://www.moxfield.com/users/PHILTHY_MOFO/'), 'philthy_mofo');
  for (const input of ['https://evil.example/users/Phil', 'https://moxfield.com/decks/Phil', 'https://moxfield.com:444/users/Phil',
    'https://name:secret@moxfield.com/users/Phil', 'https://moxfield.com/users/%2F', 'x'.repeat(513)]) {
    assert.throws(() => parseAccountProfile(input));
  }
});

test('private CSV and deck reads isolate real sessions, profile history, and stale imports', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.' }, async t => {
  assert.ok(databaseUrl);
  const { database, users } = await accountFixture(t, databaseUrl);
  // Load the route and its auth singleton after configuring the fixture's database and secret.
  const { GET } = await import('../app/api/dashboard/export/route');
  const auth = await import('../lib/account-auth');
  const alice = await users.saveUser(users.createUser({ email: 'alice@example.test' }));
  const bob = await users.saveUser(users.createUser({ email: 'bob@example.test' }));
  const a = await users.login({ userId: alice.id });
  const b = await users.login({ userId: bob.id });
  assert.equal((await auth.accountSession(a.headers))?.user.id, alice.id);
  assert.equal((await auth.accountSession(b.headers))?.user.id, bob.id);
  const csv = (headers?: HeadersInit, query = '') => GET(new NextRequest(`${authOrigin}/api/dashboard/export?${query}`, { headers }));
  assert.equal((await csv()).status, 401);
  assert.equal((await csv({ Authorization: `Bearer ${a.token}` })).status, 401);
  const expires = String(Math.floor(Date.now() / 1000) + 3600);
  const ownerKey = 'test-only-legacy-owner-secret-long-enough';
  process.env.OWNER_KEY = ownerKey;
  process.env.DEMO_OWNER_PASSWORD = 'fixture-demo-password';
  const mac = createHmac('sha256', ownerKey).update(`deck-ledger-demo-v1:${expires}`).digest('hex');
  const legacy = { Cookie: `mtg_owner=${expires}.${mac}` };
  assert.equal(await sessionRole(new NextRequest(`${authOrigin}/demo`, { headers: legacy })), 'demo');
  assert.equal((await csv(legacy)).status, 401);
  assert.equal((await csv(a.headers)).status, 409);

  await connectAccountProfile(alice.id, parseAccountProfile('Shared_Profile'));
  await connectAccountProfile(bob.id, parseAccountProfile('https://moxfield.com/users/SHARED_PROFILE'));
  assert.equal((await getAccountWorkspace(alice.id))?.profile, 'shared_profile');
  assert.equal((await getAccountWorkspace(bob.id))?.profile, 'shared_profile');
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    assert.equal(String(url), 'https://api.scryfall.com/cards/collection');
    return Response.json({ object: 'list', data: [] });
  });
  assert.equal(await importAccountExport(alice.id, exportForm('Alice saved list')), null);
  assert.equal(await importAccountExport(bob.id, exportForm('Bob saved list', sharedId, false)), null);
  const unblock = (userId: string) => database.query(`UPDATE account_workspaces SET next_import_at = now() - interval '1 second' WHERE user_id = $1`, [userId]);
  assert.match((await importAccountExport(alice.id, exportForm('Rate limited'))) ?? '', /Wait 10 seconds/);
  await unblock(alice.id);
  assert.match((await importAccountExport(alice.id, exportForm('Broken replacement', sharedId, true, 'invalid line'))) ?? '', /Line 1/i);
  assert.equal((await getAccountDeck(alice.id, sharedId))?.importedSnapshot?.name, 'Alice saved list');
  const complete = exportForm('Alice only list', privateId, false, '98 Forest\n1 Ancient Tomb\nCOMMANDER:\n1 Goreclaw, Terror of Qal Sisma');
  assert.equal(await importAccountExport(alice.id, complete), null);
  assert.equal(await getAccountDeck(bob.id, privateId), null);
  assert.equal((await getAccountDeck(bob.id, sharedId))?.importedSnapshot?.name, 'Bob saved list');

  const aCsv = await csv(a.headers, new URLSearchParams({ user: bob.id, profile: 'someone-else' }).toString());
  assert.equal(aCsv.status, 200);
  assert.equal(aCsv.headers.get('Cache-Control'), 'private, no-store');
  const [header, ...aRows] = (await aCsv.text()).trimEnd().split('\r\n').map(line => line.split(','));
  const bracket = header.indexOf('"Commander Bracket"');
  assert.ok(bracket > 0);
  assert.equal(aRows.find(row => row[0] === '"Alice saved list"')?.[bracket], '"Unavailable"');
  assert.equal(aRows.find(row => row[0] === '"Alice only list"')?.[bracket], '"4"');
  assert.equal(aRows.at(-1)?.[bracket], '"Unavailable"');
  const bBody = await (await csv(b.headers, new URLSearchParams({ user: alice.id, profile: 'shared_profile' }).toString())).text();
  assert.match(bBody, /Bob saved list/);
  assert.doesNotMatch(bBody, /Alice/);
  await database.query(`INSERT INTO account_decks (user_id, profile, id, display_name, remote_present)
    VALUES ($1, 'shared_profile', $2, 'Collection-only example', true)`, [alice.id, 'C'.repeat(22)]);
  assert.doesNotMatch(await (await csv(a.headers)).text(), /Collection-only example/);
  assert.match(await (await csv(a.headers, 'scope=all')).text(), /Collection-only example/);
  assert.doesNotMatch(await (await csv(b.headers, `scope=all&user=${alice.id}`)).text(), /Collection-only example/);
  const aliceDeck = await getAccountDeck(alice.id, sharedId);
  assert.ok(aliceDeck);
  const [aRow] = favoriteRows([aliceDeck], settings);
  const [bRow] = favoriteRows(await listAccountDecks(bob.id), settings);
  assert.deepEqual([aRow.values['Card Draw'], aRow.values.Ramp, aRow.values.Plan], [2.5, 1, 3]);
  assert.deepEqual([bRow.values['Card Draw'], bRow.values.Ramp, bRow.values.Plan], [null, null, null]);

  await unblock(alice.id);
  const old = await claimAccountImport(alice.id, 'shared_profile');
  assert.ok(old);
  await connectAccountProfile(alice.id, 'SHARED_PROFILE');
  assert.equal(await claimAccountImport(alice.id, 'shared_profile'), null);
  await connectAccountProfile(alice.id, 'other');
  assert.deepEqual(await listAccountDecks(alice.id), []);
  assert.equal(await claimAccountImport(alice.id, 'other'), null);
  const replacement = parseExportForm(exportForm('Late replacement'));
  assert.equal(await saveAccountImport(alice.id, 'shared_profile', old, sharedId, replacement), false);
  assert.equal(await getAccountDeck(alice.id, sharedId), null);
  await connectAccountProfile(alice.id, 'shared_profile');
  assert.equal((await getAccountDeck(alice.id, sharedId))?.importedSnapshot?.name, 'Alice saved list');
  await unblock(alice.id);
  const newer = await claimAccountImport(alice.id, 'shared_profile');
  assert.ok(newer);
  assert.notEqual(newer, old);
  assert.equal(await saveAccountImport(alice.id, 'shared_profile', newer, sharedId, parseExportForm(exportForm('Newer saved list'))), true);
  assert.equal(await saveAccountImport(alice.id, 'shared_profile', old, sharedId, replacement), false);
  assert.equal((await getAccountDeck(alice.id, sharedId))?.importedSnapshot?.name, 'Newer saved list');
});
