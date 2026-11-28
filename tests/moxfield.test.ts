import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchDeck, fetchProfile, SourceError, sourceStatus } from '../lib/source';

const id = 'AAAAAAAAAAAAAAAAAAAAAA';
// Synthetic first-party payloads; live Moxfield is not contacted in this test.
const row = (name: string, quantity: number, type_line: string, mana_cost: string) => ({ quantity, finish: 'nonFoil', card: { name, set: 'tst', cn: String(quantity), type_line, mana_cost } });
const payload = {
  publicId: id, name: 'Fixture deck', visibility: 'public', createdByUser: { userName: 'Philthy_Mofo' }, colorIdentity: ['U', 'G'],
  boards: {
    mainboard: { count: 3, cards: { a: row('Growth Spiral', 2, 'Instant', '{G}{U}'), b: row('Forest', 1, 'Basic Land — Forest', '') } },
    commanders: { count: 0, cards: {} },
    maybeboard: { count: 3, cards: { c: row('Opt', 3, 'Instant', '{U}') } },
  },
  authorTags: { 'Growth Spiral': ['Card Draw', 'Ramp', 'Vegetables', 'Card Draw-', 'Removal+', 'P-Damage', 'Indestructible-'], Opt: ['Card Draw'] },
};

function enableDirect() {
  process.env.MOXFIELD_DIRECT_PROFILE = 'Philthy_Mofo';
  delete process.env.MOXFIELD_APPROVED_DECK_URL;
  delete process.env.MOXFIELD_APPROVED_PROFILE_URL;
}

test('authorized direct snapshots use actual card names, retain all board quantities, and distinguish no coverage from no tags', async t => {
  enableDirect();
  process.env.MOXFIELD_APPROVED_TOKEN = 'normalizer-adapter-token-must-not-be-forwarded';
  let data: unknown = payload;
  const mock = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.href, `https://api2.moxfield.com/v3/decks/all/${id}`);
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    return Response.json(data);
  });
  try {
    assert.equal(sourceStatus('philthy_mofo').discovery, true);
    assert.equal(sourceStatus('Different_User').discovery, false);
    const snapshot = await fetchDeck(id);
    assert.equal(snapshot.tagScope, 'deck');
    assert.deepEqual(snapshot.cards.map(card => [card.board, card.quantity, card.tags]), [
      ['main', 2, ['Card Draw', 'Ramp', 'Vegetables', 'Card Draw-', 'Removal+', 'P-Damage', 'Indestructible-']], ['main', 1, []], ['maybeboard', 3, ['Card Draw']],
    ]);
    assert.equal(snapshot.cards[0].manaCost, '{G}{U}');
    assert.equal(snapshot.cards[0].printing?.finish, 'nonfoil');
    assert.ok(snapshot.completeBoards.includes('commander'));
    data = { ...payload, authorTags: undefined };
    const partial = await fetchDeck(id);
    assert.equal(partial.tagScope, null);
    assert.ok(partial.cards.every(card => card.tags === null));
    data = { ...payload, authorTags: {} };
    const noTags = await fetchDeck(id);
    assert.equal(noTags.tagScope, 'deck');
    assert.deepEqual(noTags.cards[0].tags, []);
    data = { ...payload, boards: { ...payload.boards, mainboard: { ...payload.boards.mainboard, count: 4 } } };
    await assert.rejects(fetchDeck(id), /incomplete deck board/);
    data = { ...payload, createdByUser: { userName: 'Other_Owner' } };
    await assert.rejects(fetchDeck(id), /does not belong/);
    const requests = mock.mock.callCount();
    process.env.MOXFIELD_DIRECT_PROFILE = 'Other_Owner';
    assert.equal(sourceStatus('Other_Owner').discovery, true);
    assert.equal(sourceStatus('Other_Owner').refresh, false);
    await assert.rejects(fetchDeck(id), /No approved deck source/);
    assert.equal(mock.mock.callCount(), requests);
  } finally {
    enableDirect();
    mock.mock.restore();
  }
});

test('direct discovery walks every author page through the throttle and honors 429 responses', async t => {
  enableDirect();
  const steps: string[] = [];
  let rateLimited = true;
  const mock = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.origin + url.pathname, 'https://api2.moxfield.com/v2/decks/search-sfw');
    assert.equal(url.searchParams.get('authorUserNames'), 'Philthy_Mofo');
    const page = Number(url.searchParams.get('pageNumber'));
    steps.push(`page ${page}`);
    if (rateLimited && page === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    const data = Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => {
      const index = 100 * (page - 1) + i;
      return { publicId: String(index).padStart(22, '0'), name: `Deck ${index}`, format: 'commander', visibility: 'public', createdByUser: { userName: index === 100 ? 'Coauthored_Only' : 'Philthy_Mofo' } };
    });
    return Response.json({ pageNumber: page, totalPages: 2, totalResults: 101, data });
  });
  try {
    await assert.rejects(fetchProfile('philthy_mofo', async () => { steps.push('throttle'); }), error => error instanceof SourceError && Boolean(error.retryAt && error.retryAt > new Date()));
    assert.deepEqual(steps, ['page 1', 'throttle', 'page 2']);
    rateLimited = false;
    const decks = await fetchProfile('philthy_mofo', async () => { steps.push('throttle'); });
    assert.equal(decks.length, 100);
    assert.equal(decks.some(deck => deck.name === 'Deck 100'), false);
    assert.deepEqual(steps.slice(-3), ['page 1', 'throttle', 'page 2']);
  } finally { mock.mock.restore(); }
});

test('normalized approved prices retain legacy payloads and validate explicit primary basis and ISO timestamps', async t => {
  const previousUrl = process.env.MOXFIELD_APPROVED_DECK_URL;
  process.env.MOXFIELD_APPROVED_DECK_URL = 'https://approved.example/decks/{id}';
  const legacy = { amount: 12.5, currency: 'USD', vendor: 'Approved vendor' };
  let price: unknown = legacy;
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    name: 'Approved fixture',
    cards: [{ board: 'main', name: 'Forest', quantity: 1, printing: null, tags: [] }],
    completeBoards: ['main', 'commander'], tagScope: 'deck', colorIdentity: null,
    price, averageManaValue: null, strategy: null,
  }));
  try {
    assert.deepEqual((await fetchDeck(id)).price, legacy);
    price = { ...legacy, basis: 'primary-selected-printings', asOf: '2026-11-27T12:00:00.000Z' };
    assert.deepEqual((await fetchDeck(id)).price, price);
    for (const invalid of [
      { ...legacy, basis: 'all-boards' },
      { ...legacy, asOf: 'yesterday' },
      { ...legacy, asOf: '2026-02-30T00:00:00Z' },
    ]) {
      price = invalid;
      await assert.rejects(fetchDeck(id), /required snapshot format/);
    }
  } finally {
    if (previousUrl === undefined) delete process.env.MOXFIELD_APPROVED_DECK_URL;
    else process.env.MOXFIELD_APPROVED_DECK_URL = previousUrl;
    mock.mock.restore();
  }
});
