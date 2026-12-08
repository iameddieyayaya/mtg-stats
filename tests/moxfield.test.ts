import assert from 'node:assert/strict';
import { test } from 'node:test';
import { priceDetails } from '../lib/analytics';
import { enrichCardMetadata } from '../lib/card-metadata';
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

test('direct decks save both markets and TCGplayer uses exact foil quotes before nonfoil fallbacks', async t => {
  enableDirect();
  const foil = row('Foil fixture', 1, 'Creature', '{G}');
  const unquoted = row('Unquoted fixture', 2, 'Instant', '{U}');
  const etched = row('Etched fixture', 3, 'Creature', '{U}');
  const nonfoil = row('Nonfoil fixture', 4, 'Sorcery', '{R}');
  const free = row('Zero quote fixture', 1, 'Artifact', '{1}');
  const commander = row('Commander fixture', 1, 'Legendary Creature', '{G}');
  const sideboard = row('Sideboard fixture', 5, 'Instant', '{U}');
  const fallback = row('Foil fallback fixture', 2, 'Creature', '{G}');
  const exactFallback = row('Foil lookup fixture', 1, 'Creature', '{G}');
  const boards = {
    mainboard: { count: 14, cards: {
      foil: { ...foil, finish: 'foil', card: { ...foil.card, cmc: 1, prices: { ck: 7.31, ck_foil: 11.99, usd: 'invalid', usd_foil: 8.75 } } },
      unquoted: { ...unquoted, card: { ...unquoted.card, cmc: 1, prices: { ck: 1.01, usd: 1.001, usd_foil: 5 } } },
      etched: { ...etched, finish: 'etched', card: { ...etched.card, cmc: 1, prices: { usd: 6, usd_foil: 10 } } },
      nonfoil: { ...nonfoil, card: { ...nonfoil.card, cmc: 1, prices: { ck: 9, usd: 2.49, usd_foil: 7 } } },
      free: { ...free, card: { ...free.card, cmc: 1, prices: { ck: 4, usd: 0 } } },
      fallback: { ...fallback, finish: 'foil', card: { ...fallback.card, cn: '6', cmc: 1, prices: { usd: 7.31, ck: 10.30 } } },
      exactFallback: { ...exactFallback, finish: 'foil', card: { ...exactFallback.card, cn: '7', cmc: 1, prices: { usd: 4.15, usd_foil: null } } },
    } },
    commanders: { count: 1, cards: { commander: { ...commander, card: { ...commander.card, cmc: 1, prices: { usd: 4.25 } } } } },
    sideboard: { count: 5, cards: { sideboard: { ...sideboard, card: { ...sideboard.card, cmc: 1, prices: { usd: 100 } } } } },
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...payload, boards }));
  const snapshot = await fetchDeck(id);
  const quote = snapshot.cards[0].priceUsd;
  assert.equal(quote?.cents, 875);
  assert.equal(quote?.vendor, 'Moxfield (TCGplayer)');
  assert.ok(quote && Number.isFinite(Date.parse(quote.asOf)));
  assert.deepEqual(snapshot.cards.map(card => card.priceUsd?.cents), [875, undefined, undefined, 249, 0, 731, 415, 425, undefined]);
  const direct = priceDetails(snapshot);
  assert.deepEqual([direct.cents, direct.pricedCopies, direct.totalCopies, direct.source], [4173, 10, 15, 'Moxfield (TCGplayer)']);
  const enriched = await enrichCardMetadata(snapshot, {
    now: () => new Date('2026-12-06T00:00:00.000Z'),
    wait: async () => {},
    fetch: async (_, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)).identifiers, [
        { set: 'tst', collector_number: '1' }, { set: 'tst', collector_number: '2' }, { set: 'tst', collector_number: '3' },
        { set: 'tst', collector_number: '4' }, { set: 'tst', collector_number: '6' }, { set: 'tst', collector_number: '7' },
      ]);
      return Response.json({ object: 'list', data: [
        { object: 'card', name: 'Unquoted fixture', set: 'tst', collector_number: '2', prices: { usd: '3.40', usd_foil: '50.00' } },
        { object: 'card', name: 'Etched fixture', set: 'tst', collector_number: '3', prices: { usd: '6.00', usd_foil: '50.00' } },
        { object: 'card', name: 'Foil fallback fixture', set: 'tst', collector_number: '6', prices: { usd: '9.99', usd_foil: null } },
        { object: 'card', name: 'Foil lookup fixture', set: 'tst', collector_number: '7', prices: { usd: '4.15', usd_foil: '5.25' } },
      ] });
    },
  });
  assert.equal(enriched.cards[0].priceUsd, quote);
  assert.equal(enriched.cards[1].priceUsd?.cents, 340);
  assert.equal(enriched.cards[2].priceUsd, undefined);
  assert.equal(enriched.cards[5].printing?.finish, 'foil');
  assert.deepEqual(enriched.cards[5].priceUsd, { cents: 731, asOf: quote?.asOf, vendor: 'Moxfield (TCGplayer)', fallbackFinish: 'nonfoil' });
  assert.deepEqual(enriched.cards[6].priceUsd, { cents: 525, asOf: '2026-12-06T00:00:00.000Z' });
  const combined = priceDetails(enriched);
  assert.deepEqual([combined.cents, combined.pricedCopies, combined.totalCopies, combined.source], [4963, 12, 15, 'Mixed sources']);
  const kingdom = priceDetails(enriched, 'card-kingdom');
  assert.deepEqual([kingdom.cents, kingdom.pricedCopies, kingdom.totalCopies, kingdom.source], [7461, 10, 15, 'Moxfield (Card Kingdom)']);
  assert.equal(kingdom.contributors.find(entry => entry.card.name === fallback.card.name)?.fallbackFinish, 'nonfoil');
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

test('approved prices retain legacy quotes and validate fallback finish, primary basis and timestamps', async t => {
  const previousUrl = process.env.MOXFIELD_APPROVED_DECK_URL;
  process.env.MOXFIELD_APPROVED_DECK_URL = 'https://approved.example/decks/{id}';
  const legacy = { amount: 12.5, currency: 'USD', vendor: 'Approved vendor' };
  const legacyQuote = { cents: 1250, asOf: '2026-11-27T12:00:00.000Z', vendor: 'Moxfield (Card Kingdom)' };
  let price: unknown = legacy;
  let finish = 'nonfoil';
  let priceUsd: unknown = legacyQuote;
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    name: 'Approved fixture',
    cards: [{ board: 'main', name: 'Forest', quantity: 1, printing: { set: 'tst', collector: '1', finish }, tags: [], priceUsd }],
    completeBoards: ['main', 'commander'], tagScope: 'deck', colorIdentity: null,
    price, averageManaValue: null, strategy: null,
  }));
  try {
    const snapshot = await fetchDeck(id);
    assert.deepEqual(snapshot.price, legacy);
    assert.deepEqual(snapshot.cards[0].priceUsd, legacyQuote);
    priceUsd = { ...legacyQuote, vendor: 'Moxfield (TCGplayer)', fallbackFinish: 'nonfoil' };
    await assert.rejects(fetchDeck(id), /required snapshot format/);
    finish = 'foil';
    assert.deepEqual((await fetchDeck(id)).cards[0].priceUsd, priceUsd);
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
