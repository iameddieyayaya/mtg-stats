import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalCardMetadata, enrichCardMetadata } from '../lib/card-metadata';
import { primaryCards, printingLookupKey, printingRowKey } from '../lib/snapshot';
import type { Card, Snapshot } from '../lib/types';

function snapshot(cards: Card[]): Snapshot {
  return { name: 'Private deck name', cards, completeBoards: ['main'], tagScope: 'global', colorIdentity: null, price: null, averageManaValue: null, strategy: null };
}

function card(name: string, collector: string, metadata: Partial<Card> = {}): Card {
  return { name, quantity: 1, board: 'main', tags: ['Private owner tag'], printing: { set: 'TST', collector, finish: null }, ...metadata };
}

function fixtureFetch(data: unknown, bodies: unknown[] = []): typeof fetch {
  return async (url, init) => {
    assert.equal(url, 'https://api.scryfall.com/cards/collection');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal);
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(data);
  };
}

const noWait = async () => {};
const remote = (name: string, collector_number: string, fields: Record<string, unknown>) => ({ object: 'card', name, set: 'tst', collector_number, layout: 'normal', ...fields });
const frontThumb = 'https://cards.scryfall.io/thumb/front/6/2/62061e7c-cf19-4f03-b8fa-2bdba62d6b0b.webp?1783911236';
const backThumb = 'https://cards.scryfall.io/small/back/6/2/62061e7c-cf19-4f03-b8fa-2bdba62d6b0b.jpg?1783911236';

test('looks up exact printings privately, matches names/faces, preserves known fields and handles not_found without positional matching', async () => {
  const input = snapshot([
    card('Known card', '1', { manaCost: '{W}', typeLine: 'Creature', manaValue: 1 }),
    card('Forest', '2', { manaCost: '' }),
    card('Missing', '3'),
    card('Wrong name', '4'),
    card('Front / Back', '5'),
    card('No printing', '6', { printing: null }),
    card('Already known cost', '7', { manaCost: '{R}' }),
    card('Wrong printing', '8'),
  ]);
  const bodies: unknown[] = [];
  const output = await enrichCardMetadata(input, { wait: noWait, fetch: fixtureFetch({ object: 'list', not_found: [{ set: 'tst', collector_number: '3' }], data: [
    remote('Front // Back', '5', { cmc: 3, layout: 'transform', type_line: 'Creature — Human // Creature — Horror', card_faces: [{ name: 'Front', mana_cost: '{2}{W}', type_line: 'Creature — Human' }, { name: 'Back', mana_cost: '', type_line: 'Creature — Horror' }] }),
    remote('Forest', '2', { cmc: 0, mana_cost: '{G}', type_line: 'Basic Land — Forest' }),
    remote('Another card', '4', { mana_cost: '{U}', type_line: 'Instant' }),
    remote('Already known cost', '7', { mana_cost: '{U}', type_line: 'Sorcery' }),
    remote('Wrong printing', '999', { mana_cost: '{B}', type_line: 'Instant' }),
    remote('Missing', '3', { mana_cost: '{G}', type_line: 'Creature' }),
  ] }, bodies) });
  assert.deepEqual(bodies, [{ identifiers: ['2', '3', '4', '5', '7', '8'].map(collector_number => ({ set: 'tst', collector_number })) }]);
  assert.equal(output.cards[0], input.cards[0]);
  assert.equal(output.cards[1].manaCost, '');
  assert.equal(output.cards[1].typeLine, 'Basic Land — Forest');
  assert.equal(output.cards[1].manaValue, 0);
  assert.equal(output.cards[2], input.cards[2]);
  assert.equal(output.cards[3], input.cards[3]);
  assert.equal(output.cards[4].manaCost, '{2}{W}');
  assert.equal(output.cards[4].typeLine, 'Creature — Human');
  assert.equal(output.cards[4].manaValue, 3);
  assert.equal(output.cards[5], input.cards[5]);
  assert.equal(output.cards[6].manaCost, '{R}');
  assert.equal(output.cards[6].typeLine, 'Sorcery');
  assert.equal(output.cards[7], input.cards[7]);
  assert.equal(input.cards[4].manaCost, undefined, 'does not mutate imported data');
  assert.equal(output.name, input.name);
  assert.deepEqual(output.cards[4].tags, ['Private owner tag']);
});

test('canonical layouts use front/main faces or merged costs and types, never rules text', async () => {
  const cases = [
    { name: 'Normal', layout: 'normal', mana_cost: '{W/U}{2/W}{W/P}', type_line: 'Artifact Creature' },
    { name: 'Front', layout: 'modal_dfc', card_faces: [{ name: 'Front', mana_cost: '{1}{G}', type_line: 'Creature' }, { name: 'Back', mana_cost: '', type_line: 'Land' }] },
    { name: 'Flip', layout: 'flip', card_faces: [{ mana_cost: '{R}', type_line: 'Creature' }, { mana_cost: '{U}', type_line: 'Enchantment' }] },
    { name: 'Adventure', layout: 'adventure', mana_cost: '{3}{G}', type_line: 'Creature', card_faces: [{ mana_cost: '{3}{G}', type_line: 'Creature' }, { mana_cost: '{U}', type_line: 'Instant — Adventure' }] },
    { name: 'Split', layout: 'split', card_faces: [{ mana_cost: '{W}', type_line: 'Instant' }, { mana_cost: '{U}', type_line: 'Sorcery' }] },
    { name: 'Aftermath', layout: 'aftermath', mana_cost: '{B} // {R}', type_line: 'Sorcery // Instant', card_faces: [{ mana_cost: '{1}', type_line: 'Sorcery' }, { mana_cost: '{2}', type_line: 'Instant' }] },
    { name: 'Room', layout: 'room', card_faces: [{ mana_cost: '{1}{B}', type_line: 'Enchantment — Room' }, { mana_cost: '{4}{B}', type_line: 'Enchantment — Room' }] },
    { name: 'No cost', layout: 'normal', mana_cost: '', type_line: 'Land', oracle_text: 'Add {G}.' },
    { name: 'Unknown', layout: 'normal', oracle_text: '{W}: Create a Creature.' },
    { name: 'Partial split', layout: 'split', card_faces: [{ mana_cost: '{W}', type_line: 'Instant' }, { name: 'Unknown half' }] },
    { name: 'Reversible', layout: 'reversible_card', card_faces: [{ mana_cost: '{C}', type_line: 'Artifact' }, { mana_cost: '{B}', type_line: 'Creature' }] },
  ];
  const output = await enrichCardMetadata(snapshot(cases.map((item, index) => card(item.name, String(index)))), {
    wait: noWait,
    fetch: fixtureFetch({ object: 'list', data: cases.map((item, index) => remote(item.name, String(index), item)) }),
  });
  assert.deepEqual(output.cards.map(item => [item.manaCost, item.typeLine]), [
    ['{W/U}{2/W}{W/P}', 'Artifact Creature'], ['{1}{G}', 'Creature'], ['{R}', 'Creature'], ['{3}{G}', 'Creature'],
    ['{W} // {U}', 'Instant // Sorcery'], ['{B} // {R}', 'Sorcery // Instant'], ['{1}{B} // {4}{B}', 'Enchantment — Room'],
    ['', 'Land'], [undefined, undefined], [undefined, undefined], [undefined, undefined],
  ]);
  assert.deepEqual(output.cards.slice(0, 5).map(item => item.modalLand), [undefined, true, false, false, false]);
});

test('refresh backfills land-face metadata on a previously complete primary printing, then reuses it', async () => {
  const known = card('Sea Gate Restoration // Sea Gate, Reborn', '3', {
    manaCost: '{4}{U}{U}{U}', typeLine: 'Sorcery', manaValue: 7, thumbnailUrl: frontThumb,
  });
  const input = { ...snapshot([known]), completeBoards: ['main', 'commander'] as Snapshot['completeBoards'] };
  const bodies: unknown[] = [];
  const output = await enrichCardMetadata(input, {
    wait: noWait, fetch: fixtureFetch({ object: 'list', data: [
      remote(known.name, '3', { layout: 'modal_dfc', cmc: 7, card_faces: [
        { mana_cost: '{4}{U}{U}{U}', type_line: 'Sorcery' },
        { mana_cost: '', type_line: 'Land' },
      ] }),
    ] }, bodies),
  });
  assert.deepEqual(bodies, [{ identifiers: [{ set: 'tst', collector_number: '3' }] }]);
  assert.deepEqual(output.cards[0], { ...known, modalLand: true });
  const reused = await enrichCardMetadata(input, {
    cachedCards: output.cards,
    fetch: async () => assert.fail('known land-face data should not trigger a metadata request'),
  });
  assert.equal(reused.cards[0].modalLand, true);
});

test('deduplicates identifiers, batches at 75 sequentially, and requests rate-limit waits', async () => {
  const input = snapshot([...Array.from({ length: 76 }, (_, index) => card(`Card ${index}`, String(index))), card('Card 0', '0')]);
  const batches: number[] = [];
  const waits: number[] = [];
  let active = false;
  const output = await enrichCardMetadata(input, {
    wait: async ms => { waits.push(ms); },
    fetch: async (_url, init) => {
      assert.equal(active, false);
      active = true;
      const body = JSON.parse(String(init?.body)) as { identifiers: { set: string; collector_number: string }[] };
      batches.push(body.identifiers.length);
      await Promise.resolve();
      active = false;
      return Response.json({ object: 'list', data: body.identifiers.map(item => remote(`Card ${item.collector_number}`, item.collector_number, { mana_cost: '', type_line: 'Land' })) });
    },
  });
  assert.deepEqual(batches, [75, 1]);
  assert.ok(waits.length >= 1);
  assert.ok(waits.every(ms => ms > 0 && ms <= 550));
  assert.ok(output.cards.every(item => item.manaCost === '' && item.typeLine === 'Land'));
});

test('network, access, malformed responses and missing printings leave metadata unavailable without blocking imports', async () => {
  const input = snapshot([card('Forest', '1')]);
  const failures: (typeof fetch)[] = [
    async () => { throw new Error('Offline'); },
    async () => new Response('', { status: 403 }),
    async () => new Response('', { status: 429 }),
    async () => new Response('not json'),
    fixtureFetch({ object: 'error', data: [] }),
    fixtureFetch({ object: 'list', data: 'invalid' }),
    fixtureFetch({ object: 'list', data: [], not_found: 'invalid' }),
    fixtureFetch({ object: 'list', data: [remote('Forest', '1', { mana_cost: 'not a cost', type_line: null })] }),
  ];
  for (const fetch of failures) assert.equal(await enrichCardMetadata(input, { fetch, wait: noWait }), input);
  const noPrinting = snapshot([card('Forest', '1', { printing: null })]);
  assert.equal(await enrichCardMetadata(noPrinting, { fetch: async () => { assert.fail('Must not look up names without printing identifiers'); }, wait: noWait }), noPrinting);
});

test('known printing metadata is reused across refreshes without reusing tags or overriding feed values', async () => {
  const previous = card('Forest', '1', { manaCost: '{G}', typeLine: 'Basic Land — Forest', manaValue: 0, thumbnailUrl: frontThumb });
  const current = card('Forest', '1', { manaCost: '', tags: ['Current tag'] });
  const output = await enrichCardMetadata(snapshot([current]), {
    cachedCards: [previous],
    fetch: async () => assert.fail('A known printing should not be requested again'),
  });
  assert.deepEqual(output.cards[0], { ...current, typeLine: previous.typeLine, manaValue: 0, thumbnailUrl: frontThumb });
});

test('complete primary printings receive exact finish USD quotes independently of metadata and deck totals', async () => {
  const known = { manaCost: '{U}', manaValue: 1, typeLine: 'Instant' };
  const physical = (finish: 'nonfoil' | 'foil' | 'etched') => card('Exact card', '001a', { ...known, printing: { set: 'TST', collector: '001a', finish } });
  const input = {
    ...snapshot([physical('nonfoil'), physical('foil'), physical('etched'), { ...physical('foil'), board: 'sideboard' as const }]),
    completeBoards: ['main', 'commander'] as Snapshot['completeBoards'],
    price: { amount: 123, currency: 'USD', vendor: 'Verified vendor', basis: 'primary-selected-printings' as const },
  };
  const bodies: unknown[] = [];
  const asOf = '2026-11-27T12:34:56.000Z';
  const output = await enrichCardMetadata(input, {
    now: () => new Date(asOf), wait: noWait,
    fetch: fixtureFetch({ object: 'list', data: [remote('Exact card', '001a', {
      cmc: 9, mana_cost: '{9}', type_line: 'Sorcery',
      prices: { usd: '1.23', usd_foil: '4.56', usd_etched: '7.89' },
      image_uris: { thumb: frontThumb },
    })] }, bodies),
  });
  assert.deepEqual(bodies, [{ identifiers: [{ set: 'tst', collector_number: '001a' }] }]);
  assert.deepEqual(output.cards.map(item => item.priceUsd), [
    { cents: 123, asOf }, { cents: 456, asOf }, { cents: 789, asOf }, undefined,
  ]);
  assert.deepEqual(output.cards.map(item => item.thumbnailUrl), [frontThumb, frontThumb, frontThumb, undefined]);
  assert.ok(output.cards.every(item => item.manaValue === 1 && item.manaCost === '{U}' && item.typeLine === 'Instant'));
  assert.deepEqual(output.cards.map(item => item.tags), input.cards.map(item => item.tags));
  assert.equal(output.price, input.price, 'independent quotes never replace or mix with a verified deck total');
  assert.equal(input.cards[0].priceUsd, undefined);
  assert.equal(await enrichCardMetadata(output, { fetch: async () => assert.fail('backfill must skip already priced rows') }), output);
});

test('artwork uses a matching face or the front of the printing, never a placeholder or another host', async () => {
  const known = { manaCost: '{U}', manaValue: 1, typeLine: 'Creature' };
  const input = {
    ...snapshot([card('Front // Back', '1', known), card('Back', '1', known), card('Unsafe', '2', known), card('Placeholder', '3', known)]),
    completeBoards: ['main', 'commander'] as Snapshot['completeBoards'],
  };
  const output = await enrichCardMetadata(input, {
    wait: noWait,
    fetch: fixtureFetch({ object: 'list', data: [
      remote('Front // Back', '1', { card_faces: [
        { name: 'Front', image_uris: { thumb: frontThumb } }, { name: 'Back', image_uris: { small: backThumb } },
      ] }),
      remote('Unsafe', '2', { image_uris: { thumb: frontThumb.replace('cards.scryfall.io', 'cards.scryfall.io.example.com') } }),
      remote('Placeholder', '3', { image_status: 'placeholder', image_uris: { thumb: frontThumb } }),
    ] }),
  });
  assert.deepEqual(output.cards.map(item => item.thumbnailUrl), [frontThumb, backThumb, undefined, undefined]);
});

test('a missing foil quote uses nonfoil for the same printing, but etched and unknown finishes do not', async () => {
  const cards = [
    card('Foil missing', '1', { printing: { set: 'TST', collector: '1', finish: 'foil' } }),
    card('Quote only', '2', { printing: { set: 'TST', collector: '2', finish: 'etched' } }),
    card('Zero', '3', { printing: { set: 'TST', collector: '3', finish: 'nonfoil' } }),
    card('Unknown finish', '4'),
    card('Etched missing', '5', { printing: { set: 'TST', collector: '5', finish: 'etched' } }),
  ];
  const input = { ...snapshot(cards), completeBoards: ['main', 'commander'] as Snapshot['completeBoards'] };
  const asOf = '2026-11-27T01:00:00.000Z';
  const output = await enrichCardMetadata(input, {
    now: () => new Date(asOf), wait: noWait,
    fetch: fixtureFetch({ object: 'list', data: [
      remote('Foil missing', '1', { cmc: 2, mana_cost: '{1}{U}', type_line: 'Instant', prices: { usd: '10.00', usd_foil: null } }),
      remote('Quote only', '2', { prices: { usd_etched: '0.29' } }),
      remote('Zero', '3', { prices: { usd: '0.00' } }),
      remote('Unknown finish', '4', { prices: { usd: '1.00' } }),
      remote('Etched missing', '5', { prices: { usd: '5.00', usd_foil: '9.00' } }),
    ] }),
  });
  assert.deepEqual(output.cards[0].priceUsd, { cents: 1000, asOf, fallbackFinish: 'nonfoil' });
  assert.equal(output.cards[0].manaValue, 2);
  assert.deepEqual(output.cards[1].priceUsd, { cents: 29, asOf });
  assert.equal(output.cards[1].manaValue, undefined);
  assert.deepEqual(output.cards[2].priceUsd, { cents: 0, asOf });
  assert.equal(output.cards[3].priceUsd, undefined);
  assert.equal(output.cards[4].priceUsd, undefined);
});

test('quotes require exact set, collector and normalized name, valid cents and physical availability', async () => {
  const invalid = [
    { name: 'Wrong name' }, { set: 'other' }, { collector_number: '01' },
    { prices: { usd: '1.234' } }, { prices: { usd: '-1.00' } }, { prices: { usd: 1.23 } },
    { prices: { usd: '99999999999999999999' } }, { digital: true }, { games: ['mtgo'] },
  ];
  for (const fields of invalid) {
    const input = { ...snapshot([card('Exact', '1', { manaCost: '', manaValue: 0, typeLine: 'Land', printing: { set: 'TST', collector: '1', finish: 'nonfoil' } })]), completeBoards: ['main', 'commander'] as Snapshot['completeBoards'] };
    const output = await enrichCardMetadata(input, {
      wait: noWait, fetch: fixtureFetch({ object: 'list', data: [remote('Exact', '1', { prices: { usd: '1.23' }, ...fields })] }),
    });
    assert.equal(output, input);
  }
});

test('metadata cache does not carry stale quotes into a new refresh', async () => {
  const previous = card('Exact', '1', { manaCost: '{U}', manaValue: 1, typeLine: 'Instant', priceUsd: { cents: 100, asOf: '2026-01-01T00:00:00.000Z' } });
  const current = card('Exact', '1', { printing: { set: 'TST', collector: '1', finish: 'foil' }, tags: ['New tag'] });
  const input = { ...snapshot([current]), completeBoards: ['main', 'commander'] as Snapshot['completeBoards'] };
  const asOf = '2026-11-27T12:00:00.000Z';
  const output = await enrichCardMetadata(input, {
    cachedCards: [previous], now: () => new Date(asOf), wait: noWait,
    fetch: fixtureFetch({ object: 'list', data: [remote('Exact', '1', { prices: { usd_foil: '2.00' } })] }),
  });
  assert.equal(output.cards[0].manaValue, 1);
  assert.deepEqual(output.cards[0].priceUsd, { cents: 200, asOf });
  assert.deepEqual(output.cards[0].tags, ['New tag']);
});

test('multiface mana values use canonical cmc and reversible faces require agreeing facts', () => {
  for (const layout of ['split', 'room', 'adventure', 'modal_dfc', 'transform']) {
    assert.equal(canonicalCardMetadata({
      layout, cmc: 7, card_faces: [{ name: 'Front', cmc: 2, mana_cost: '{2}', type_line: 'Creature' }, { name: 'Back', cmc: 5, mana_cost: '{5}', type_line: 'Land' }],
    }, 'Back').manaValue, 7);
  }
  const reversible = { layout: 'reversible_card', cmc: 9, card_faces: [
    { name: 'Front', cmc: 2, mana_cost: '{2}', type_line: 'Artifact' },
    { name: 'Back', cmc: 5, mana_cost: '{5}', type_line: 'Creature' },
  ] };
  assert.deepEqual(canonicalCardMetadata(reversible, 'Back'), { manaCost: '{5}', manaValue: 5, typeLine: 'Creature' });
  assert.deepEqual(canonicalCardMetadata(reversible, 'Front // Back'), {});
  const repeatedLand = { name: 'Repeated land', cmc: 0, mana_cost: '', type_line: 'Land' };
  assert.deepEqual(canonicalCardMetadata({ ...reversible, card_faces: [repeatedLand, { ...repeatedLand }] }, 'Repeated land'),
    { manaCost: '', manaValue: 0, typeLine: 'Land' });
  assert.deepEqual(canonicalCardMetadata({ ...reversible, card_faces: [repeatedLand, { ...reversible.card_faces[1], name: repeatedLand.name }] }, 'Repeated land'), {});
  assert.equal(canonicalCardMetadata({ mana_cost: '{5}', type_line: 'Creature' }).manaValue, undefined);
});

test('shared primary selection and row identities preserve duplicate policies and board completeness', () => {
  const main = card('Exact', '001');
  const commander = { ...main, board: 'commander' as const };
  const sideboard = { ...main, board: 'sideboard' as const };
  const input = snapshot([main, commander, sideboard]);
  assert.equal(primaryCards(input), null);
  assert.deepEqual(primaryCards({ ...input, completeBoards: ['main', 'commander'] }), [main, commander]);
  const combined = { ...main, board: 'decklist' as const };
  assert.deepEqual(primaryCards({ ...input, cards: [combined, sideboard], completeBoards: ['decklist'] }), [combined]);
  assert.notEqual(printingRowKey(main), printingRowKey(commander));
  assert.equal(printingLookupKey('TST', '001'), printingLookupKey('tst', '001'));
  assert.notEqual(printingLookupKey('TST', '001'), printingLookupKey('tst', '1'));
});

test('only complete primary boards request quotes and normalized multiface names retain selected finish', async () => {
  const known = card('Front / Back', '1', {
    manaCost: '{1}{U}', manaValue: 2, typeLine: 'Creature',
    printing: { set: 'TST', collector: '1', finish: 'foil' },
  });
  const incomplete = snapshot([known]);
  assert.equal(await enrichCardMetadata(incomplete, { fetch: async () => assert.fail('incomplete primary boards do not request quotes') }), incomplete);
  const input = {
    ...incomplete,
    cards: [{ ...known, board: 'decklist' as const }, { ...known, board: 'companion' as const }, { ...known, board: 'maybeboard' as const }],
    completeBoards: ['decklist'] as Snapshot['completeBoards'],
  };
  const asOf = '2026-11-27T13:00:00.000Z';
  const output = await enrichCardMetadata(input, {
    now: () => new Date(asOf), wait: noWait,
    fetch: fixtureFetch({ object: 'list', data: [remote('Front // Back', '1', { prices: { usd: '99.00', usd_foil: '3.00' } })] }),
  });
  assert.deepEqual(output.cards.map(item => item.priceUsd), [{ cents: 300, asOf }, undefined, undefined]);
});
