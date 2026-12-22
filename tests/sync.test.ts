import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import { POST as scheduledEndpoint } from '../app/api/sync/scheduled/route';
import { analyticsRow, summarize, tagDetails } from '../lib/analytics';
import { saveScoringForm } from '../lib/scoring-rules';
import { db, favoriteDiscoveredDeck, getSettings, getTracked, importFavorites, listTracked, parseFavoriteUrls, parseProfile, removeDeck, saveProfile, saveSchedule, saveStrategy, setFavorite, setPaused, trackDeck } from '../lib/store';
import { runSync, type SyncResult } from '../lib/sync';
import { fetchDeck, sourceStatus } from '../lib/source';
import { COUNT_ROLES, DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES, SCORED_ROLES, deckUrl, type Snapshot } from '../lib/types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const first = 'AAAAAAAAAAAAAAAAAAAAAA';
const second = 'BBBBBBBBBBBBBBBBBBBBBB';
const third = 'CCCCCCCCCCCCCCCCCCCCCC';
const legacy = 'DDDDDDDDDDDDDDDDDDDDDD';
const invalidImportCandidate = 'EEEEEEEEEEEEEEEEEEEEEE';
const testToken = 'fixture-token-not-a-real-credential';
const defaultScoring = { mappings: DEFAULT_MAPPINGS, scoringRules: DEFAULT_SCORING_RULES };

function scoringForm() {
  const form = new FormData();
  for (const role of SCORED_ROLES) {
    form.set(`score:${role}`, DEFAULT_SCORING_RULES[role].map(({ tag, weight }) => `${tag} = ${weight}`).join('\n'));
  }
  for (const role of COUNT_ROLES) form.set(`tag:${role}`, DEFAULT_MAPPINGS[role].join('\n'));
  return form;
}

const invalidScoringFields = [
  ['score:Protection', 'Protection not-equals 1', /Tag = points/],
  ['score:Protection', ' = 1', /1–100 characters/],
  ['score:Protection', 'Protection = ', /0 to 100/],
  ['score:Protection', 'Protection = Infinity', /0 to 100/],
  ['score:Protection', 'Protection = 1.001', /0 to 100/],
  ['score:Protection', 'Protection = -0.5', /0 to 100/],
  ['score:Protection', 'Protection = 100.01', /0 to 100/],
  ['score:Protection', 'Protection = 1\n protection = 0.5', /duplicate/],
  ['score:Protection', '   ', /1–30/],
  ['score:Win Cons', 'Win Con = 1\n win con = 0.5', /duplicate/],
  ['tag:Flavor', 'F-\nf-', /duplicate/],
  ['tag:Flavor', 'hi\u0085there', /control characters/],
  ['tag:Flavor', 'A'.repeat(101), /1–100 characters/],
  ['tag:Flavor', Array.from({ length: 31 }, (_, i) => `F-${i}`).join('\n'), /1–30/],
] as const;

test('invalid scoring or count lines reject the entire form before persistence', async () => {
  for (const [field, input, error] of invalidScoringFields) {
    const form = scoringForm();
    form.set('score:Card Draw', 'Card Draw = 100');
    form.set(field, input);
    assert.match(await saveScoringForm(form) ?? '', error);
  }
});

// A synthetic HTTP feed exercises the approved contract, not live Moxfield access.
function fixture(name: string, tags: string[] | null = null): Snapshot {
  return { name, cards: [{ board: 'main', name: 'Forest', quantity: 3, printing: null, tags }], completeBoards: ['main', 'commander'], tagScope: tags === null ? null : 'deck', colorIdentity: ['G'], price: null, averageManaValue: null, strategy: 'Feed strategy' };
}

test('profile input accepts only usernames and safe normalized Moxfield profile URLs', () => {
  assert.equal(parseProfile(' Philthy_Mofo '), 'Philthy_Mofo');
  assert.equal(parseProfile('https://www.moxfield.com/users/Philthy%5FMofo/?tab=decks'), 'Philthy_Mofo');
  for (const value of ['', 'https://example.com/users/Philthy_Mofo', 'https://moxfield.com@evil.test/users/name', 'https://moxfield.com/users/name/extra', 'https://moxfield.com/users/a%2Fb', '%invalid', 'file:///users/name']) {
    assert.throws(() => parseProfile(value));
  }
});

test('Favorites URL parsing ignores blank lines, deduplicates IDs and reports invalid line numbers', () => {
  assert.deepEqual(parseFavoriteUrls(` ${deckUrl(first)}\r\n\r\nhttps://www.moxfield.com/decks/${first}/?shared=true\n${deckUrl(second)}`), [first, second]);
  assert.throws(() => parseFavoriteUrls(`\n${deckUrl(first)}\nhttps://example.org/decks/${second}`), /Line 3/);
  assert.throws(() => parseFavoriteUrls(' \r\n '), /at least one/);
});

test('tracked deck lifecycle, cron due state, concurrent runs and failed refreshes use durable PostgreSQL state', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.', timeout: 25_000 }, async (t) => {
  const schema = `ledger_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  const scoped = new URL(databaseUrl!);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.toString();
  process.env.MOXFIELD_MIN_REQUEST_INTERVAL_MS = '100';
  // Do not inherit direct access from a developer's environment before the fetch fixture is mounted.
  process.env.MOXFIELD_DIRECT_PROFILE = '';
  process.env.MOXFIELD_APPROVED_TOKEN = testToken;
  const visited: string[] = [];
  const listing = [{ id: first, name: 'First public deck' }];
  let fail: 'parse' | 'rate' | null = null;
  let release: (() => void) | undefined;
  let requestStarted: (() => void) | undefined;
  let held: ServerResponse | undefined;
  let holdProfile = false;
  let deckResponse: unknown;
  const source = createServer((request, response) => {
    const route = request.url ?? '';
    visited.push(route);
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== `Bearer ${testToken}`) { response.writeHead(401).end(); return; }
    if (route.startsWith('/profile/')) {
      const decks = route === '/profile/Philthy_Mofo' ? listing : [{ id: second, name: 'Another profile deck' }];
      if (holdProfile && requestStarted) {
        held = response;
        release = () => response.end(JSON.stringify(decks));
        requestStarted();
        requestStarted = undefined;
        return;
      }
      response.end(JSON.stringify(decks));
      return;
    }
    if (deckResponse !== undefined) { response.end(JSON.stringify(deckResponse)); return; }
    if (route === `/decks/${first}` && fail === 'parse') { response.end(JSON.stringify({ name: 'Partial feed result', cards: [] })); return; }
    if (route === `/decks/${first}` && fail === 'rate') { response.writeHead(429, { 'Retry-After': '120' }).end(); return; }
    if (route === `/decks/${second}` && requestStarted) {
      held = response;
      release = () => response.end(JSON.stringify(fixture('Second snapshot')));
      requestStarted();
      requestStarted = undefined;
      return;
    }
    response.end(JSON.stringify(route === `/decks/${first}` ? fixture('First snapshot', ['Ramp', 'Vegetables']) : fixture('Other snapshot')));
  });

  try {
    // Serialize with account sync fixtures; their production advisory key is database-wide.
    await admin.query('SELECT pg_advisory_lock(542801, 99)');
    await admin.query(`CREATE SCHEMA ${schema}`);
    const migrationClient = new pg.Client({ connectionString: scoped.toString() });
    await migrationClient.connect();
    try {
      await migrationClient.query('CREATE TABLE deck_ledger_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      for (const name of ['001_dashboard.sql', '002_connected_profile.sql']) {
        await migrationClient.query(readFileSync(new URL(`../db/${name}`, import.meta.url), 'utf8'));
        await migrationClient.query('INSERT INTO deck_ledger_migrations (name) VALUES ($1)', [name]);
      }
      await migrationClient.query('INSERT INTO tracked_decks (id, remote_snapshot) VALUES ($1, $2)', [legacy, JSON.stringify(fixture('Legacy snapshot'))]);
    } finally {
      await migrationClient.end();
    }
    execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: process.env, stdio: 'pipe' });
    source.listen(0, '127.0.0.1');
    await once(source, 'listening');
    const address = source.address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    process.env.MOXFIELD_APPROVED_DECK_URL = `${origin}/decks/{id}`;
    process.env.MOXFIELD_APPROVED_PROFILE_URL = `${origin}/profile/{profile}`;

    const metadata = fixture('Metadata fixture', ['Ramp']);
    metadata.cards[0].manaCost = '{2}{U/P}{2/W}{G/U/P}{X}{C} // {R}';
    metadata.cards[0].typeLine = 'Legendary Artifact Creature — Golem';
    metadata.cards.push({ board: 'sideboard', name: 'Sideboard card', quantity: 1, printing: null, tags: null, manaCost: '', typeLine: null });
    deckResponse = metadata;
    assert.deepEqual((await fetchDeck(first)).cards, metadata.cards);
    for (const cost of ['U', '{}', '{u}', '{U//P}', '{U/P', '{U}garbage', '{/U}']) {
      deckResponse = { ...metadata, cards: [{ ...metadata.cards[0], manaCost: cost }] };
      await assert.rejects(fetchDeck(first), /snapshot format/);
    }
    deckResponse = { ...metadata, cards: [{ ...metadata.cards[0], tags: undefined }] };
    const listOnly = await fetchDeck(first);
    assert.equal(listOnly.cards[0].tags, null);
    assert.equal(listOnly.tagScope, null);
    deckResponse = { ...metadata, cards: [...metadata.cards, { ...metadata.cards[0], board: 'commander', name: 'Commander', tags: null }] };
    assert.equal((await fetchDeck(first)).tagScope, null);
    deckResponse = { ...metadata, cards: [{ ...metadata.cards[0], tags: ['Ramp', 'Ramp', 'Vegetables'] }] };
    assert.deepEqual((await fetchDeck(first)).cards[0].tags, ['Ramp', 'Vegetables']);
    deckResponse = { ...metadata, cards: [{ ...metadata.cards[0], typeLine: 42 }] };
    await assert.rejects(fetchDeck(first), /snapshot format/);
    deckResponse = { ...metadata, tagScope: null, cards: [{ ...metadata.cards[0], tags: null, manaCost: null, typeLine: null }] };
    assert.equal((await fetchDeck(first)).cards[0].manaCost, null);
    deckResponse = undefined;
    assert.equal((await getSettings(true)).settings.intervalMinutes, 1440);
    const existingDrawRules = [{ tag: 'Saved Draw', weight: 0.75 }];
    await db().query(`UPDATE dashboard_settings SET scoring_rules = jsonb_set(scoring_rules, '{Card Draw}', $1::jsonb)`, [JSON.stringify(existingDrawRules)]);
    const beforeRules = (await getSettings()).settings;
    assert.deepEqual(beforeRules.scoringRules, { ...DEFAULT_SCORING_RULES, 'Card Draw': existingDrawRules });
    const ruleForm = scoringForm();
    ruleForm.set('score:Card Draw', ' Card Draw = 1\n\nCard Draw- = .25\nChoose = Both = 0 ');
    ruleForm.set('score:Win Cons', 'Win Con = 1\nWin Con- = .25');
    ruleForm.set('tag:Plan', ' P- \n P-Damage ');
    assert.equal(await saveScoringForm(ruleForm), null);
    const saved = (await getSettings()).settings;
    assert.deepEqual(saved.scoringRules['Card Draw'], [
      { tag: 'Card Draw', weight: 1 }, { tag: 'Card Draw-', weight: 0.25 }, { tag: 'Choose = Both', weight: 0 },
    ]);
    assert.deepEqual(saved.scoringRules.Removal, DEFAULT_SCORING_RULES.Removal);
    assert.deepEqual(saved.scoringRules['Win Cons'], [{ tag: 'Win Con', weight: 1 }, { tag: 'Win Con-', weight: 0.25 }]);
    assert.deepEqual(saved.mappings, { ...DEFAULT_MAPPINGS, Plan: ['P-', 'P-Damage'] });
    for (const [field, input, error] of invalidScoringFields) {
      const invalid = scoringForm();
      invalid.set(field, input);
      assert.match(await saveScoringForm(invalid) ?? '', error);
    }
    const reloaded = (await getSettings()).settings;
    assert.deepEqual(reloaded.scoringRules, saved.scoringRules);
    assert.deepEqual(reloaded.mappings, saved.mappings);
    assert.deepEqual((await getTracked(legacy))?.remoteSnapshot, fixture('Legacy snapshot'));
    assert.equal((await runSync('discover')).discovered, true);
    assert.deepEqual((await listTracked()).map(deck => [deck.id, deck.isFavorite, deck.remoteSnapshot?.name]), [[legacy, false, 'Legacy snapshot']]);
    assert.deepEqual((await getSettings(true)).discovery.decks, listing);
    assert.equal(await favoriteDiscoveredDeck(second), false);
    assert.equal(await favoriteDiscoveredDeck(first), true);
    assert.equal((await getTracked(first))?.isFavorite, true);
    assert.equal((await getTracked(first))?.displayName, listing[0].name);
    assert.equal((await trackDeck(`https://www.moxfield.com/decks/${first}/?shared=true`)).added, false);
    await assert.rejects(importFavorites(`${deckUrl(invalidImportCandidate)}\nnot a link`), /Line 2/);
    assert.equal(await getTracked(invalidImportCandidate), null);
    assert.deepEqual(await importFavorites(`${deckUrl(second)}\n${deckUrl(second)}`), { requested: 1, changed: 1 });
    assert.deepEqual(await importFavorites(deckUrl(second)), { requested: 1, changed: 0 });
    assert.equal((await getTracked(legacy))?.isFavorite, false);
    assert.equal((await runSync('deck', legacy)).status, 'not-favorite');
    await setPaused(second, true);
    await saveStrategy(first, 'Local strategy');
    const key = 'test-only-scheduler-key-at-least-32-characters';
    process.env.SYNC_CRON_KEY = key;
    const vercelKey = 'test-only-vercel-key-at-least-32-characters';
    process.env.CRON_SECRET = vercelKey;
    const endpoint = 'http://localhost/api/sync/scheduled';
    assert.equal((await scheduledEndpoint(new Request(endpoint, { method: 'POST' }))).status, 401);
    assert.equal((await scheduledEndpoint(new Request(endpoint, { method: 'POST', headers: { Authorization: 'Bearer invalid' } }))).status, 401);
    const tick = async (secret = key): Promise<SyncResult> => {
      const response = await scheduledEndpoint(new Request(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${secret}` } }));
      assert.equal(response.status, 200);
      return response.json();
    };
    await saveSchedule(false, 60);
    assert.equal((await tick(vercelKey)).status, 'idle');
    await saveSchedule(true, 60);

    assert.equal((await tick(vercelKey)).refreshed, 1);
    const baseline = await getTracked(first);
    assert.ok(baseline?.lastSuccess);
    assert.equal(baseline.remoteSnapshot?.name, 'First snapshot');
    const { values } = analyticsRow(baseline, defaultScoring);
    assert.equal(values.strategy, 'Local strategy');
    assert.equal(values.Ramp, 3);
    assert.equal(values.Vegetables, 3);
    assert.equal(values.Removal, 0);
    const contributors = tagDetails(baseline, defaultScoring);
    assert.equal(contributors.scope, 'deck');
    assert.deepEqual(contributors.columns.Vegetables.cards.map(card => card.name), ['Forest']);
    assert.equal((await getTracked(second))?.lastAttempt, null);
    const beforeIdle = visited.length;
    assert.equal((await tick()).status, 'idle');
    assert.equal(visited.length, beforeIdle);

    // Switching profiles invalidates only discovery, leaving the curated deck set intact.
    assert.equal(await saveProfile('https://moxfield.com/users/Another_Profile'), true);
    assert.equal((await getSettings()).settings.profile, 'Another_Profile');
    assert.deepEqual((await getSettings()).discovery, { decks: [], checkedAt: null, error: null });
    assert.equal((await listTracked()).length, 3);
    assert.equal((await tick()).discovered, true);
    const discovered = (await getSettings()).discovery;
    assert.equal(discovered.decks[0].id, second);
    assert.equal(await favoriteDiscoveredDeck(first), false);
    assert.equal(await favoriteDiscoveredDeck(second), false);
    assert.equal((await getTracked(second))?.paused, true);
    assert.equal((await getTracked(first))?.strategy, 'Local strategy');
    assert.equal(await saveProfile('Another_Profile'), false);
    assert.deepEqual((await getSettings()).discovery, discovered);

    // An A → B → A switch still rejects the original in-flight A result.
    const profileHit = Promise.withResolvers<void>();
    holdProfile = true;
    requestStarted = profileHit.resolve;
    const stale = runSync('discover');
    await profileHit.promise;
    await saveProfile('Philthy_Mofo');
    await saveProfile('Another_Profile');
    release?.();
    held = undefined;
    holdProfile = false;
    assert.equal((await stale).discovered, false);
    assert.deepEqual((await getSettings()).discovery, { decks: [], checkedAt: null, error: null });
    assert.equal((await tick()).discovered, true);

    // Legacy pinned feeds are valid only for the original default profile.
    process.env.MOXFIELD_APPROVED_PROFILE_URL = `${origin}/profile/Philthy_Mofo`;
    assert.equal(sourceStatus('Another_Profile').discovery, false);
    const beforePinned = visited.length;
    assert.equal((await runSync('discover')).status, 'disabled');
    assert.equal(visited.length, beforePinned);
    await setPaused(first, true);
    assert.equal((await getSettings()).settings.nextRun, null);
    await setPaused(first, false);
    await saveProfile('Philthy_Mofo');
    assert.equal((await runSync('discover')).discovered, true);
    process.env.MOXFIELD_APPROVED_PROFILE_URL = `${origin}/profile/{profile}`;

    const { promise: hit, resolve: markHit } = Promise.withResolvers<void>();
    requestStarted = markHit;
    const manual = runSync('deck', second);
    await hit;
    assert.equal((await runSync('all')).status, 'busy');
    release?.();
    held = undefined;
    assert.equal((await manual).refreshed, 1);
    const untagged = await getTracked(second);
    assert.ok(untagged);
    assert.equal(analyticsRow(untagged, defaultScoring).values.Removal, null);
    assert.equal(await setFavorite(second, false), true);
    assert.equal((await trackDeck(deckUrl(second))).added, false);
    assert.equal((await getTracked(second))?.isFavorite, false);
    assert.deepEqual((await getTracked(second))?.remoteSnapshot, untagged.remoteSnapshot);
    assert.equal((await runSync('deck', second)).status, 'not-favorite');
    assert.equal(await setPaused(second, false), true);
    assert.equal((await tick()).refreshed, 0);
    assert.equal(visited.filter(route => route === `/decks/${second}`).length, 1);

    await trackDeck(deckUrl(third));
    fail = 'parse';
    assert.deepEqual(await runSync('all'), { status: 'done', refreshed: 1, failed: 1, discovered: false });
    const failed = await getTracked(first);
    assert.equal(failed?.lastSuccess, baseline.lastSuccess);
    assert.deepEqual(failed?.remoteSnapshot, baseline.remoteSnapshot);
    assert.match(failed?.lastError ?? '', /snapshot format/);
    assert.ok((await getTracked(third))?.lastSuccess);

    // Removal immediately excludes a successful snapshot from comparisons and future requests.
    assert.equal(await removeDeck(third), true);
    const rows = (await listTracked()).filter(deck => deck.isFavorite).map(deck => analyticsRow(deck, defaultScoring));
    assert.equal(summarize(rows).deckCopies, 3);
    assert.equal(rows.some(row => row.id === third), false);
    assert.deepEqual(rows.map(row => row.id), [first]);
    assert.equal(visited.filter(route => route === `/decks/${second}`).length, 1);
    assert.equal(await setFavorite(second, true), true);
    assert.equal(await setPaused(second, true), true);
    fail = 'rate';
    assert.equal((await runSync('all')).status, 'limited');
    const beforeBackoff = visited.length;
    assert.equal((await runSync('deck', second)).status, 'limited');
    assert.equal(visited.length, beforeBackoff);
    assert.equal(visited.filter(route => route === `/decks/${third}`).length, 1);
    assert.deepEqual((await getTracked(first))?.remoteSnapshot, baseline.remoteSnapshot);

    // A complete public Favorites list, not the general author results, controls the refresh set.
    fail = null;
    await db().query('UPDATE dashboard_settings SET upstream_blocked_until = NULL, discovery_attempt_clock = now()');
    process.env.MOXFIELD_DIRECT_PROFILE = 'Philthy_Mofo';
    const owned = { name: 'Pinned deck', visibility: 'public', createdByUser: { userName: 'philthy_mofo' }, format: 'commander' };
    const general = { ...owned, publicId: first };
    const pinned = [
      { ...owned, publicId: second },
      { ...owned, publicId: third },
      { ...owned, publicId: invalidImportCandidate, createdByUser: { userName: 'OtherPlayer' } },
    ];
    const page = { pageNumber: 1, pageSize: 12, totalPages: 1, totalResults: 1, data: [general] };
    let favoritesPayload: unknown = { ...page, pinned };
    let rosterReads = 0;
    const realFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (input: URL | string | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== 'api2.moxfield.com') return realFetch(input, init);
      assert.equal(url.pathname, '/v2/decks/search-sfw');
      assert.equal(url.searchParams.get('includePinned'), 'true');
      assert.equal(url.searchParams.get('authorUserNames'), 'Philthy_Mofo');
      rosterReads++;
      return Response.json(favoritesPayload);
    });
    const beforeRoster = visited.length;
    const scheduled = await tick(vercelKey);
    assert.deepEqual(scheduled.favorites, { added: 1, removed: 1 });
    assert.equal(scheduled.refreshed, 1);
    assert.deepEqual(visited.slice(beforeRoster), [`/decks/${third}`]);
    assert.equal((await getTracked(first))?.isFavorite, false);
    assert.deepEqual((await getTracked(first))?.remoteSnapshot, baseline.remoteSnapshot);
    assert.equal((await getTracked(second))?.paused, true);
    assert.equal(await getTracked(invalidImportCandidate), null);
    assert.equal((await tick()).status, 'idle');
    assert.equal(rosterReads, 1);

    favoritesPayload = page; // A listing with no pinned field is not an empty Favorites list.
    assert.equal((await runSync('all')).status, 'favorites-unavailable');
    assert.equal((await getTracked(third))?.isFavorite, true);
    assert.deepEqual(visited.slice(beforeRoster), [`/decks/${third}`]);

    favoritesPayload = { ...page, pinned: [] };
    const emptyFavorites = await runSync('all');
    assert.equal(emptyFavorites.status, 'done');
    assert.deepEqual(emptyFavorites.favorites, { added: 0, removed: 2 });
    assert.equal(emptyFavorites.refreshed, 0);
    assert.equal((await listTracked()).some(deck => deck.isFavorite), false);
    assert.ok((await getTracked(third))?.remoteSnapshot);
  } finally {
    held?.end();
    source.close();
    source.closeAllConnections();
    await db().end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
