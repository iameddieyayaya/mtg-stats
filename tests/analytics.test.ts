import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import pg from 'pg';
import { GET as exportEndpoint } from '../app/api/export/route';
import { COLUMNS, DEFAULT_COLUMNS, ROLE_MANA_BUCKETS, analyticsRow, colorLeaders, comparisonBenchmark, comparisonModel, devotionDistribution, favoriteCardIndex, favoriteDeckOverlaps, favoriteRows, heatBand, manaDetails, metricStats, priceDetails, roleManaCurve, scoreFormula, sharedFavoriteCards, summarize, tagDetails } from '../lib/analytics';
import { recommendedBracket } from '../lib/commander-bracket';
import { comparisonCsv } from '../lib/comparison-csv';
import { DEMO_DECKS } from '../lib/demo-fixtures';
import { parseOwnerExport } from '../lib/owner-export';
import { db } from '../lib/store';
import { CARD_TYPES, COLORS, DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES, DEVOTION_COLORS, SCORED_ROLES, TAG_COLUMNS, type Card, type Snapshot, type TrackedDeck } from '../lib/types';

// Synthetic owner-format sample. This is not a Philthy_Mofo deck or a Sheet row.
const ownerText = `2 Growth Spiral (RNA) 178 #Ramp #Card Draw #Acceleration
1 Forest (FRC) 92
COMMANDER:
1 Tatyova, Benthic Druid (DOM) 206 *F* #Vegetables
SIDEBOARD:
3 Opt (ELD) 59 #Card Draw
MAYBEBOARD:
1 Nature's Lore (DMC) 143 #Ramp`;

function tracked(importedSnapshot: Snapshot | null, remoteSnapshot: Snapshot | null = null): TrackedDeck {
  return { id: 'AAAAAAAAAAAAAAAAAAAAAA', displayName: null, strategy: null, isFavorite: true, paused: false, remoteSnapshot, importedSnapshot, importedAt: null, lastSuccess: null, lastError: null, lastAttempt: null };
}

const scoringSettings = { mappings: DEFAULT_MAPPINGS, scoringRules: DEFAULT_SCORING_RULES };
const settings = {
  ...scoringSettings,
  scoringRules: { ...DEFAULT_SCORING_RULES, Ramp: [...DEFAULT_SCORING_RULES.Ramp, { tag: 'Acceleration', weight: 1 }] },
};

test('tag coverage distinguishes missing tags from zero and counts copies only once per mapped column', () => {
  const missing = parseOwnerExport({ name: 'Fixture', mode: 'owner', text: ownerText, tagScope: null });
  const tagged = parseOwnerExport({ name: 'Fixture', mode: 'owner', text: ownerText, tagScope: 'deck' });
  assert.equal(analyticsRow(tracked(missing), settings).values.Removal, null);
  assert.equal(analyticsRow(tracked(missing), settings).values.Ramp, null);
  const detail = tagDetails(tracked(tagged), settings);
  assert.equal(detail.columns.Removal.value, 0);
  assert.equal(detail.columns.Ramp.value, 2);
  assert.equal(detail.columns['Card Draw'].value, 2);
  assert.equal(detail.columns.Vegetables.value, 1);
  assert.deepEqual(detail.columns['Card Draw'].cards.map(card => card.name), ['Growth Spiral']);
  assert.equal(detail.columns.Vegetables.cards[0].printing?.finish, 'foil');
});

test('a public clipboard export keeps a combined list, known sideboard and unavailable commander/tag coverage', () => {
  // Excerpt in verified first-party clipboard syntax, not a full real deck.
  const snapshot = parseOwnerExport({ name: 'Public format sample', mode: 'public', tagScope: 'deck', text: '1 Jace, Multiverse Architect (FRC) 1 *F*\n3 Island (FRC) 89\n\nSIDEBOARD:\n1 Opt (ELD) 59' });
  const { values } = analyticsRow(tracked(snapshot), scoringSettings);
  assert.equal(values.deckCopies, 4);
  assert.equal(values.sideboard, 1);
  assert.equal(values.commander, null);
  assert.equal(values.maybeboard, null);
  assert.equal(values.Ramp, null);
  assert.throws(() => parseOwnerExport({ name: 'Invalid', mode: 'owner', tagScope: null, text: '1 Island (FRC) 89\nSIDEBOARD:\nnot a quantity' }), /line 3/);
});

test('owner tags apply only without a remote snapshot; untagged syncs never reuse stale owner tags', () => {
  const owner = parseOwnerExport({ name: 'Fixture', mode: 'owner', text: ownerText, tagScope: 'mixed' });
  const source = { ...owner, tagScope: null, cards: owner.cards.map(card => ({ ...card, tags: null })) };
  const imported = tagDetails(tracked(owner), settings);
  assert.equal(imported.columns.Ramp.value, 2);
  assert.equal(imported.source, 'Owner export');
  assert.equal(imported.scope, 'mixed');
  const untagged = tagDetails(tracked(owner, source), settings);
  assert.ok(TAG_COLUMNS.every(column => untagged.columns[column].value === null));
  assert.equal(untagged.source, null);
  assert.equal(untagged.scope, null);
  const remote = tagDetails(tracked(owner, { ...owner, tagScope: 'deck' }), settings);
  assert.equal(remote.columns.Ramp.value, 2);
  assert.equal(remote.source, 'Approved feed');
  assert.equal(remote.scope, 'deck');
});

test('CSV neutralizes formula injection and missing mana costs never become colorless devotion', () => {
  const imported = parseOwnerExport({ name: '=unsafe,"title"', mode: 'public', text: '1 Island', tagScope: null });
  const row = analyticsRow(tracked(imported), settings);
  const colorlessIdentity = { ...row, colorIdentity: [] };
  assert.deepEqual(devotionDistribution([row, colorlessIdentity]), {
    known: 0, symbols: 0, colors: DEVOTION_COLORS.map(color => ({ color, count: null, percent: null })),
  });
  assert.match(comparisonCsv(comparisonModel([row])), /"'=unsafe,""title""","Unavailable"/);
});

function metricCard(name: string, quantity: number, manaCost: string | null, typeLine: string | null, board: Card['board'] = 'main'): Card {
  return { name, quantity, manaCost, typeLine, board, printing: null, tags: null };
}

function metricSnapshot(cards: Card[], completeBoards: Snapshot['completeBoards'] = ['main', 'commander']): Snapshot {
  return { name: 'Metadata fixture', cards, completeBoards, tagScope: null, colorIdentity: ['R'], price: null, averageManaValue: null, strategy: null };
}

test('favorite cards rank shared primary nonlands once per matching favorite and report type coverage', () => {
  const sharedName = 'Wanderer’s Call // Echo';
  const thumbnailUrl = 'https://cards.scryfall.io/thumb/front/6/2/62061e7c-cf19-4f03-b8fa-2bdba62d6b0b.webp';
  const card = (name: string, type = 'Instant') => metricCard(name, 1, null, type);
  const shared = {
    ...metricCard(sharedName, 3, null, 'Instant // Sorcery'),
    printing: { set: 'tst', collector: '1', finish: 'nonfoil' } as const,
  };
  const alpha = card('Alpha charm');
  const beta = card('Beta charm');
  const solo = { ...shared, name: 'Solo spell' };
  const lands = [card('Forest', 'Basic Land — Forest'), card('Tree of Tales', 'Artifact Land'), card('Spell // Field', 'Instant // Land')];
  const uncertain = card('Uncertain spell');
  const stale = card('Stale spell');
  const a = { ...tracked({ ...metricSnapshot([
    shared, { ...shared, quantity: 2, thumbnailUrl, printing: { set: 'other', collector: '8', finish: 'foil' } },
    beta, alpha, solo, ...lands, uncertain, stale, card('Sideboard spell'),
  ]), name: 'Pair A' }), id: 'a' };
  const b = { ...tracked(metricSnapshot([stale]), { ...metricSnapshot([
    { ...shared, name: "wanderer's CALL/echo", quantity: 1, board: 'commander' },
    beta, alpha, ...lands, { ...uncertain, typeLine: 'Unknown' }, { ...card('Sideboard spell'), board: 'sideboard' },
  ]), name: 'Pair B' }), id: 'b', paused: true };
  const c = { ...tracked({ ...metricSnapshot([{ ...shared, board: 'decklist' }], ['decklist']), name: 'Combined' }), id: 'c' };
  const decks = [
    a, b, c,
    { ...tracked(metricSnapshot([solo], ['main'])), id: 'incomplete' },
    { ...tracked(null), id: 'absent' },
    { ...tracked(metricSnapshot([solo])), id: 'nonfavorite', isFavorite: false },
  ];
  const index = favoriteCardIndex(decks);
  const favorites = favoriteRows(decks, scoringSettings);
  assert.deepEqual(sharedFavoriteCards(index, favorites), {
    entries: [{ name: sharedName, deckCount: 3, thumbnailUrl }, { name: 'Alpha charm', deckCount: 2 }, { name: 'Beta charm', deckCount: 2 }],
    completeDecks: 2,
  });
  const matching = (search: string) => comparisonModel(favorites, { filters: { search } }).rows;
  assert.deepEqual(sharedFavoriteCards(index, matching('Pair')), {
    entries: [{ name: 'Alpha charm', deckCount: 2 }, { name: 'Beta charm', deckCount: 2 }, { name: sharedName, deckCount: 2, thumbnailUrl }],
    completeDecks: 1,
  });
  assert.deepEqual(sharedFavoriteCards(index, matching('Combined')), { entries: [], completeDecks: 1 });
  assert.deepEqual(sharedFavoriteCards(index, matching('No matches')), { entries: [], completeDecks: 0 });
});

test('deck overlap counts distinct identities, keeps unknown types, and excludes only verified basics by default', () => {
  const card = (name: string, type: string | null = 'Instant', quantity = 1) => metricCard(name, quantity, null, type);
  const deck = (id: string, cards: Card[]) => ({ ...tracked(metricSnapshot(cards)), id });
  const forest = card('Forest', 'Basic Land — Forest', 7);
  const plains = card('Plains', 'Basic Land — Plains', 5);
  const tower = card('Command Tower', 'Land');
  const index = favoriteCardIndex([
    deck('a', [
      { ...card('Wanderer’s Call // Echo', 'Instant // Sorcery', 4), printing: { set: 'tst', collector: '1', finish: 'nonfoil' } },
      { ...card('Wanderer’s Call // Echo', 'Instant // Sorcery'), printing: { set: 'tst', collector: '2', finish: 'foil' } },
      tower, forest, plains, card('Island', null), card('Left only'),
    ]),
    deck('b', [
      { ...card("wanderer's CALL/echo", 'Instant // Sorcery'), printing: { set: 'other', collector: '8', finish: 'etched' } },
      tower, forest, card('Unidentified', 'Basic Unknown'), card('Right only'),
    ]),
    deck('c', [forest]), deck('d', [plains]),
  ]);
  const names = (cards: { name: string }[]) => cards.map(({ name }) => name);
  const [pair] = favoriteDeckOverlaps(index, ['a', 'b']);
  assert.equal(pair.sharedCount, 2);
  assert.equal(pair.unionCount, 6);
  assert.equal(pair.percentage, 2 / 6 * 100);
  assert.deepEqual(pair.shared.map(({ identity }) => identity), ['command tower', "wanderer's call // echo"]);
  assert.deepEqual(names(pair.leftOnly), ['Island', 'Left only']);
  assert.deepEqual(names(pair.rightOnly), ['Right only', 'Unidentified']);

  const [withBasics] = favoriteDeckOverlaps(index, ['a', 'b'], true);
  assert.equal(withBasics.sharedCount, 3);
  assert.equal(withBasics.unionCount, 8);
  assert.equal(withBasics.percentage, 37.5);
  assert.deepEqual(names(withBasics.shared), ['Command Tower', 'Forest', 'Wanderer’s Call // Echo']);
  assert.deepEqual(names(withBasics.leftOnly), ['Island', 'Left only', 'Plains']);
  assert.deepEqual(names(withBasics.rightOnly), ['Right only', 'Unidentified']);
  const [empty] = favoriteDeckOverlaps(index, ['c', 'd']);
  assert.deepEqual([empty.sharedCount, empty.unionCount, empty.percentage], [0, 0, 0]);

  assert.deepEqual(favoriteDeckOverlaps(index, ['a', 'a']), []);
  for (const [ids, pairs] of [
    [['a', 'b'], ['ab']],
    [['a', 'b', 'c'], ['ab', 'ac', 'bc']],
    [['a', 'b', 'c', 'd', 'a'], ['ab', 'ac', 'ad', 'bc', 'bd', 'cd']],
  ]) assert.deepEqual(favoriteDeckOverlaps(index, ids).map(({ leftId, rightId }) => leftId + rightId), pairs);
});

const cardTypeIds = ['typeCreature', 'typeSorcery', 'typeInstant', 'typeArtifact', 'typeEnchantment', 'typeLand'];

test('verified metric columns replace the ambiguous sheet breakdown and spotlight tags', () => {
  assert.deepEqual(DEFAULT_COLUMNS.map(column => column.id), ['name', 'identity', 'price', 'mvWithoutLands', 'power', 'bracket', ...cardTypeIds, 'Card Draw', 'Ramp', 'Removal', 'Protection', 'Win Cons', 'Plan', 'Flavor']);
  assert.deepEqual(COLUMNS.filter(column => column.group === 'Devotion').map(column => column.id), DEVOTION_COLORS.map(color => `devotion${color}`));
  assert.deepEqual(COLUMNS.filter(column => column.group === 'Card Types').map(({ id, label }) => [id, label]), [
    ['typeCreature', 'Creatures'], ['typeSorcery', 'Sorceries'], ['typeInstant', 'Instants'],
    ['typeArtifact', 'Artifacts'], ['typeEnchantment', 'Enchantments'], ['typeLand', 'Lands'],
  ]);
  assert.ok(!COLUMNS.some(column => column.id === 'cardBreakdown'));
});

test('devotion counts cost symbols and copies, includes commander and lands, and excludes non-primary boards', () => {
  const snapshot = metricSnapshot([
    metricCard('Hybrid fixture', 2, '{2/W}{W/U}{B/P}{R/G/P}{W}{W}', 'Artifact Creature Battle — Golem'),
    metricCard('Commander fixture', 1, '{G}{U/P}', 'Legendary Enchantment Creature — God', 'commander'),
    metricCard('Land fixture', 3, '', 'Basic Land — Forest'),
    metricCard('Spell fixture', 2, '{3}{C}{S}{X}', 'Instant'),
    metricCard('Sorcery fixture', 1, '{2}', 'Sorcery'),
    metricCard('Walker fixture', 1, '{1}{R}', 'Legendary Planeswalker — Test'),
    metricCard('Sideboard unknown', 9, null, null, 'sideboard'),
    metricCard('Companion unknown', 1, null, null, 'companion'),
    metricCard('Maybe unknown', 9, null, null, 'maybeboard'),
  ]);
  const { values } = analyticsRow(tracked(snapshot), settings);
  assert.deepEqual(COLORS.map(color => values[`devotion${color}`]), [8, 3, 2, 3, 3]);
  assert.equal(values.devotionC, 2);
  assert.deepEqual(CARD_TYPES.map(type => values[`type${type}`]), [3, 3, 2, 1, 2, 1, 1, 2]);
  assert.equal(values.deckCopies, 10);
  for (const id of ['rank', 'uniqueness']) assert.equal(values[id], null);
});

test('both split halves contribute devotion and distinct types, once per copy per type', () => {
  const split = metricCard('Split fixture', 2, '{W/U} // {2}{R}', 'Instant // Sorcery');
  const room = metricCard('Room fixture', 1, '{U} // {2}{U}', 'Enchantment — Room // Enchantment — Room');
  const { values } = analyticsRow(tracked(metricSnapshot([split, room])), settings);
  assert.deepEqual([values.devotionW, values.devotionU, values.devotionR], [2, 4, 2]);
  assert.deepEqual([values.typeInstant, values.typeSorcery, values.typeEnchantment], [2, 2, 1]);
});

test('each metric group distinguishes real zero, missing metadata, and malformed metadata independently', () => {
  const card = metricCard('Colorless fixture', 2, '', 'Artifact — Equipment');
  const row = (changes: Partial<Card>) => analyticsRow(tracked(metricSnapshot([{ ...card, ...changes }])), settings);
  assert.deepEqual(COLORS.map(color => row({}).values[`devotion${color}`]), [0, 0, 0, 0, 0]);
  assert.equal(row({}).values.typeCreature, 0);
  for (const manaCost of [null, undefined, 'Add {W}', '{Q}', '{W} garbage', '{W', ' ']) {
    const { values } = row({ manaCost });
    assert.ok(COLORS.every(color => values[`devotion${color}`] === null));
    assert.equal(values.typeArtifact, 2);
  }
  for (const typeLine of [null, undefined, '', ' ', 'not a type', 'Creature-ish']) {
    const { values } = row({ manaCost: '{G}', typeLine });
    assert.ok(CARD_TYPES.every(type => values[`type${type}`] === null));
    assert.equal(values.devotionG, 2);
  }
  assert.equal(row({ typeLine: 'Creature — Artifact Enchantment' }).values.typeArtifact, 0);
  assert.equal(row({ typeLine: 'Artifact Artifact Creature — Golem' }).values.typeArtifact, 2);
});

test('only complete primary boards yield metrics, including complete empty or combined lists', () => {
  const cards = [metricCard('Commander', 1, '{W}', 'Creature', 'commander')];
  for (const boards of [[], ['main'], ['commander']] satisfies Snapshot['completeBoards'][]) {
    const { values } = analyticsRow(tracked(metricSnapshot(cards, boards)), settings);
    assert.equal(values.devotionW, null);
    assert.equal(values.typeCreature, null);
  }
  const empty = analyticsRow(tracked(metricSnapshot([])), settings);
  assert.equal(empty.values.devotionW, 0);
  assert.equal(empty.values.typeLand, 0);
  const combined = analyticsRow(tracked(metricSnapshot([
    metricCard('Combined card', 3, '{U}', 'Creature', 'decklist'),
    metricCard('Separate card must not duplicate combined list', 3, '{U}', 'Creature'),
  ], ['decklist'])), settings);
  assert.equal(combined.values.devotionU, 3);
  assert.equal(combined.values.typeCreature, 3);
});

test('median counts retain verified zeros and omit missing observations; the pie still sums pips', () => {
  const known = analyticsRow(tracked(metricSnapshot([metricCard('Known', 3, '{W/U}{G/P}{C}', 'Artifact Creature')])), settings);
  const zero = analyticsRow(tracked(metricSnapshot([metricCard('Zero', 3, '', 'Land')])), settings);
  const unknown = analyticsRow(tracked(metricSnapshot([metricCard('Unknown cost and type', 1, null, null)])), settings);
  const model = comparisonModel([known, zero, unknown]);
  const { summary, benchmark } = model;
  assert.deepEqual(DEVOTION_COLORS.map(color => summary[`devotion${color}`]), [1.5, 1.5, 0, 0, 1.5, 1.5]);
  assert.equal(summary.typeCreature, 1.5);
  assert.equal(summary.typeArtifact, 1.5);
  assert.equal(summary.typeLand, 1.5);
  assert.equal(summary.Removal, null);
  assert.deepEqual(benchmark.metrics.typeCreature, { known: 2, min: 0, max: 3, median: 1.5 });
  assert.deepEqual(benchmark.metrics.devotionC, benchmark.metrics.typeCreature);
  assert.equal(heatBand(3, benchmark.metrics.typeCreature), 2);
  assert.equal(heatBand(0, benchmark.metrics.typeCreature), -2);
  assert.equal(heatBand(0, benchmark.metrics.devotionB), 0);
  const distribution = devotionDistribution([known, zero, unknown]);
  assert.equal(distribution.known, 2);
  assert.equal(distribution.symbols, 12);
  assert.deepEqual(distribution.colors.map(color => color.percent), [25, 25, 0, 0, 25, 25]);
  assert.equal(devotionDistribution([zero]).colors[0].percent, null);
  assert.equal(summarize([]).devotionW, null);
  const csv = comparisonCsv(comparisonModel([known, unknown], { columnIds: ['devotionW'] }));
  assert.match(csv, /^"Deck","W Devotion"/);
  assert.doesNotMatch(csv, /Artifact|Rank/);
});

test('color leaders use exact shares from matching Favorites, not raw pip counts or colorless pips', () => {
  function deck(id: string, name: string, cards: Card[], isFavorite = true): TrackedDeck {
    return { ...tracked({ ...metricSnapshot(cards), name }), id, isFavorite };
  }
  const rows = favoriteRows([
    deck('share', 'Share leader', [metricCard('Blue', 3, '{U}{C}{C}', 'Creature'), metricCard('Red', 1, '{R}', 'Creature')]),
    deck('tie', 'Tied share', [metricCard('Blue', 6, '{U}', 'Creature'), metricCard('Red', 2, '{R}', 'Creature')]),
    deck('raw', 'Raw pips', [metricCard('Blue', 8, '{U}', 'Creature'), metricCard('Red', 8, '{R}', 'Creature')]),
    deck('unknown', 'Incomplete', [metricCard('Blue', 20, '{U}', 'Creature'), metricCard('Unknown', 1, null, 'Creature')]),
    deck('colorless', 'Colorless', [metricCard('Colorless', 12, '{C}', 'Creature')]),
    deck('nonfavorite', 'Nonfavorite', [metricCard('Blue', 12, '{U}', 'Creature')], false),
  ], settings);
  const leaders = (search?: string) => colorLeaders(comparisonModel(rows, { filters: { search } }).rows);
  const [white, blue, black, red, green] = leaders();
  assert.deepEqual([white.color, blue.color, black.color, red.color, green.color], ['W', 'U', 'B', 'R', 'G']);
  assert.deepEqual(blue.decks.map(({ id, pips, coloredPips }) => [id, pips, coloredPips]), [['share', 3, 4], ['tie', 6, 8]]);
  assert.deepEqual(red.decks.map(({ id }) => id), ['raw']);
  assert.deepEqual([white.decks, black.decks, green.decks], [[], [], []]);
  assert.equal(rows.find(row => row.id === 'raw')?.values.devotionU, 8);
  assert.deepEqual(leaders('raw')[1].decks.map(({ id, pips, coloredPips }) => [id, pips, coloredPips]), [['raw', 8, 16]]);
  assert.deepEqual(leaders('colorless')[1].decks, []);
});

test('filters scope every observation, while sorting cannot change totals, coverage, or benchmark medians', () => {
  function deck(id: string, quantity: number | null, colorIdentity: Snapshot['colorIdentity'] = ['R']): TrackedDeck {
    const card = { ...metricCard('Role Test', quantity ?? 1, quantity === null ? null : '{R}', 'Creature'), tags: quantity === null ? null : ['Removal'], manaValue: quantity === null ? null : 2 };
    const snapshot = { ...metricSnapshot([card]), name: `Match ${id}`, colorIdentity, tagScope: quantity === null ? null : 'deck', averageManaValue: { withLands: quantity, withoutLands: null } } satisfies Snapshot;
    return { ...tracked(snapshot), id };
  }
  const rows = favoriteRows([
    deck('low', 1), deck('high', 7), deck('unknown', null),
    deck('blue', 45, ['U']), { ...deck('legacy', 99), isFavorite: false },
    { ...deck('paused', 50), paused: true }, { ...deck('different name', 80), strategy: 'Side project', importedSnapshot: { ...deck('different', 80).importedSnapshot!, name: 'Elsewhere' } },
  ], settings);
  const { rows: filtered } = comparisonModel(rows, { filters: { search: ' match ', color: 'R', status: 'Imported' } });
  assert.deepEqual(filtered.map(row => row.id), ['low', 'high', 'unknown']);
  assert.deepEqual(comparisonModel(rows, { filters: { search: 'Side project' } }).rows.map(row => row.id), ['different name']);
  const reversed = [...filtered].reverse();
  assert.deepEqual(summarize(reversed), summarize(filtered));
  assert.deepEqual(devotionDistribution(reversed), devotionDistribution(filtered));
  assert.deepEqual(comparisonBenchmark(reversed), comparisonBenchmark(filtered));
  assert.equal(summarize(filtered).mvWithLands, 2);
  assert.equal(summarize(filtered).mvWithoutLands, 2);
  assert.equal(summarize(filtered).Removal, 4);
  assert.equal(devotionDistribution(filtered).symbols, 8);
  const benchmark = comparisonBenchmark(filtered);
  assert.equal(benchmark.sample, 3);
  assert.deepEqual(benchmark.metrics.Removal, { known: 2, median: 4, min: 1, max: 7 });
  assert.equal(benchmark.curve[2].median, 4);
  assert.equal(metricStats(filtered, 'Ramp').median, 0);
  assert.deepEqual([1, 4, 7, null].map(value => heatBand(value, benchmark.metrics.Removal)), [-2, 0, 2, 0]);
});

test('mana curve uses stored values and quantities, never needing a land value', () => {
  const cards = [
    metricCard('Land and creature', 20, null, 'Land Creature'),
    { ...metricCard('Two drop', 3, '{1}{U}', 'Creature'), manaValue: 2 },
    { ...metricCard('Commander', 1, '{6}{R}', 'Creature', 'commander'), manaValue: 7 },
    { ...metricCard('Zero drop', 2, '{0}', 'Artifact'), manaValue: 0 },
    metricCard('Unknown sideboard', 10, null, null, 'sideboard'),
  ];
  assert.deepEqual(manaDetails(metricSnapshot(cards)).withoutLands.curve, [2, 0, 3, 0, 0, 0, 0, 1]);
  assert.equal(manaDetails(metricSnapshot(cards, ['main'])).withoutLands.curve, null);
  assert.equal(manaDetails(metricSnapshot([...cards, metricCard('Unknown value', 1, '{3}', 'Instant')])).withoutLands.curve, null);
  assert.equal(manaDetails(metricSnapshot([...cards, metricCard('Unknown type', 1, '{3}', null)])).withoutLands.curve, null);
});

function taggedCard(name: string, quantity: number, tags: string[] | null, board: Card['board'] = 'main'): Card {
  return { ...metricCard(name, quantity, '', 'Creature', board), tags };
}

test('saved Huatli contribution quantities produce exact half-point scores and role statistics', () => {
  const cards = [
    { ...taggedCard('Minus at zero', 2, [' card draw- ']), manaValue: 0 },
    { ...taggedCard('Minus at one', 3, ['Card Draw-']), manaValue: 1 },
    { ...taggedCard('Minus at two', 4, ['Card Draw-']), manaValue: 2 },
    { ...taggedCard('Minus at six', 4, ['Card Draw-']), manaValue: 6 },
    { ...taggedCard('Unknown type at two', 1, ['Card Draw']), typeLine: null, manaValue: 2 },
    { ...taggedCard('Regular at three', 2, ['Card Draw'], 'commander'), manaValue: 3 },
    { ...taggedCard('Regular at eight', 3, ['Card Draw', 'Card Draw-']), manaValue: 8 },
    { ...taggedCard('Tagged land', 2, ['Card Draw']), typeLine: 'Land — Forest', manaValue: 0 },
    taggedCard('Unknown value', 1, ['Card Draw']),
    taggedCard('Minus removal', 10, ['Removal-']),
    taggedCard('Plus removal', 2, ['Removal+']),
    taggedCard('Excluded', 70, ['Card Draw', 'Removal'], 'maybeboard'),
    taggedCard('Excluded sideboard', 70, ['Card Draw'], 'sideboard'),
    taggedCard('Excluded companion', 70, ['Card Draw'], 'companion'),
  ];
  const deck = tracked({ ...metricSnapshot(cards), tagScope: 'deck' });
  const draw = tagDetails(deck, scoringSettings).columns['Card Draw'];
  assert.equal(draw.value, 15.5);
  assert.equal(scoreFormula(draw), '(9 × 1) + (13 × 0.5) = 15.5');
  const curve = roleManaCurve(deck, scoringSettings, 'Card Draw');
  assert.equal(curve.value, 15.5);
  assert.deepEqual(curve.early, { points: 5.5, fraction: 5.5 / 15.5 });
  assert.ok(curve.buckets);
  assert.equal(curve.buckets.reduce((total, { points }) => total + points, 0), draw.value);
  assert.deepEqual(curve.buckets.map(({ points, cards }, index) => [ROLE_MANA_BUCKETS[index], points,
    cards.map(({ name, quantity, chosen, contribution }) => [name, quantity, chosen.tag, chosen.weight, contribution]),
  ]), [
    ['0', 1, [['Minus at zero', 2, ' card draw- ', 0.5, 1]]],
    ['1', 1.5, [['Minus at one', 3, 'Card Draw-', 0.5, 1.5]]],
    ['2', 3, [['Minus at two', 4, 'Card Draw-', 0.5, 2], ['Unknown type at two', 1, 'Card Draw', 1, 1]]],
    ['3', 2, [['Regular at three', 2, 'Card Draw', 1, 2]]],
    ['4', 0, []],
    ['5', 0, []],
    ['6', 2, [['Minus at six', 4, 'Card Draw-', 0.5, 2]]],
    ['7+', 3, [['Regular at eight', 3, 'Card Draw', 1, 3]]],
    ['Lands', 2, [['Tagged land', 2, 'Card Draw', 1, 2]]],
    ['Unknown mana value', 1, [['Unknown value', 1, 'Card Draw', 1, 1]]],
  ]);
  assert.deepEqual(curve.buckets[7].cards[0].matched, [{ tag: 'Card Draw', weight: 1 }, { tag: 'Card Draw-', weight: 0.5 }]);
  assert.equal(analyticsRow(deck, scoringSettings).values.Removal, 8);
  const extraRemoval = tracked({ ...metricSnapshot([...cards, taggedCard('Regular removal', 3, ['Removal'])]), tagScope: 'deck' });
  assert.equal(analyticsRow(extraRemoval, scoringSettings).values.Removal, 11);

  const half = tracked({ ...metricSnapshot([taggedCard('One minus draw', 1, ['Card Draw-'])]), tagScope: 'deck' });
  const rows = favoriteRows([deck, half, tracked(null)], scoringSettings);
  assert.deepEqual(rows.map(row => row.values['Card Draw']), [15.5, 0.5, null]);
  assert.equal(summarize([rows[0], rows[2]])['Card Draw'], 15.5);
  assert.deepEqual(metricStats(rows, 'Card Draw'), { known: 2, median: 8, min: 0.5, max: 15.5 });
  const csv = comparisonCsv(comparisonModel(rows, { columnIds: ['Card Draw'] }));
  assert.equal(csv, '"Deck","Draw"\r\n"Metadata fixture","15.5"\r\n"Metadata fixture","0.5"\r\n"Deck AAAAAAAAAAAAAAAAAAAAAA","Unavailable"\r\n"Median counts and scores","8"\r\n');
});

test('role curves use current weights for all five roles and distinguish unknown tags from verified zero', () => {
  const scoringRules = {
    'Card Draw': [{ tag: 'Shared', weight: 0.25 }],
    Ramp: [{ tag: 'Shared', weight: 0.75 }, { tag: 'Extra', weight: 0.5 }],
    Removal: [{ tag: 'Shared', weight: 1.25 }, { tag: 'Extra', weight: 1.5 }],
    Protection: [{ tag: 'Extra', weight: 1.75 }],
    'Win Cons': [{ tag: 'Extra', weight: 2.25 }],
  };
  const config = { ...scoringSettings, scoringRules };
  const card = { ...taggedCard('Versatile', 2, [' extra ', 'SHARED']), manaValue: 2.5 };
  const snapshot = { ...metricSnapshot([card]), tagScope: 'deck' } satisfies Snapshot;
  const expected = [[0.5, 'SHARED', 0.25], [1.5, 'SHARED', 0.75], [3, ' extra ', 1.5], [3.5, ' extra ', 1.75], [4.5, ' extra ', 2.25]];
  for (const [index, role] of SCORED_ROLES.entries()) {
    const result = roleManaCurve(tracked(snapshot), config, role);
    const chosen = result.buckets?.[2].cards[0]?.chosen;
    assert.deepEqual([result.value, chosen?.tag, chosen?.weight], expected[index]);
    assert.equal(result.buckets?.[2].points, expected[index][0]);
  }
  for (const unverified of [metricSnapshot([card]), { ...snapshot, cards: [{ ...card, tags: null }] }]) {
    assert.deepEqual(roleManaCurve(tracked(unverified), config, 'Ramp'), { value: null, buckets: null, early: null });
  }
  const zero = roleManaCurve(tracked({ ...snapshot, cards: [{ ...card, tags: [] }] }), config, 'Ramp');
  assert.equal(zero.value, 0);
  assert.equal(zero.early, null);
  assert.deepEqual(zero.buckets, ROLE_MANA_BUCKETS.map(() => ({ points: 0, cards: [] })));
});

test('Win Cons scores 3 full and 5 half-weight copies as 5.5 points', () => {
  function deck(id: string, name: string, cards: Card[]) {
    return { ...tracked({ ...metricSnapshot(cards), name, tagScope: 'deck' }), id };
  }
  const featured = deck('featured', 'Match featured', [
    taggedCard('Full weight', 3, ['  wIn cOn  ']),
    taggedCard('Half weight', 5, ['WIN CON-'], 'commander'),
    taggedCard('Not a full match', 20, ['Win Con Extra', 'Win Con--']),
    taggedCard('Outside primary deck', 9, ['Win Con'], 'sideboard'),
  ]);
  const overlap = tagDetails(deck('overlap', 'Overlap fixture', [
    taggedCard('Both tags', 2, ['Win Con-', 'WIN CON']),
  ]), scoringSettings).columns['Win Cons'];
  assert.equal(overlap.value, 2);
  const [both] = overlap.cards;
  assert.equal(both.conflict, true);
  assert.deepEqual(both.matched, [{ tag: 'Win Con-', weight: 0.5 }, { tag: 'WIN CON', weight: 1 }]);
  assert.deepEqual(both.chosen, { tag: 'WIN CON', weight: 1 });
  assert.equal(both.contribution, 2);

  const breakdown = tagDetails(featured, scoringSettings).columns['Win Cons'];
  assert.equal(breakdown.value, 5.5);
  assert.equal(scoreFormula(breakdown), '(3 × 1) + (5 × 0.5) = 5.5');
  const rows = favoriteRows([
    featured,
    deck('zero', 'Match zero', [taggedCard('Unrelated tag', 1, ['Win Conditions'])]),
    deck('unknown', 'Match unknown', [taggedCard('Unknown tags', 1, null)]),
    deck('excluded', 'Outside filter', [taggedCard('Full weight', 10, ['Win Con'])]),
  ], scoringSettings);
  const model = comparisonModel(rows, { filters: { search: 'match' }, columnIds: ['Win Cons'] });
  assert.deepEqual(model.rows.map(row => row.values['Win Cons']), [5.5, 0, null]);
  assert.deepEqual(model.benchmark.metrics['Win Cons'], { known: 2, min: 0, max: 5.5, median: 2.75 });
  assert.equal(comparisonCsv(model), [
    '"Deck","Win Cons"',
    '"Match featured","5.5"',
    '"Match zero","0"',
    '"Match unknown","Unavailable"',
    '"Median counts and scores","2.75"',
    '',
  ].join('\r\n'));
});

test('estimated power uses Phil’s weighted roles, lands and unfiltered Favorites MV without treating missing inputs as zero', () => {
  const deck = (id: string, mv: number | null, cards: Card[], isFavorite = true) => ({
    ...tracked({ ...metricSnapshot(cards.map(card => ({ ...card, manaValue: mv }))), name: id, tagScope: 'deck' }),
    id, isFavorite,
  });
  const favorites = favoriteRows([
    deck('Target', 2, [
      taggedCard('Draw', 9, ['Card Draw-']),
      taggedCard('Ramp', 5, ['Ramp']),
      taggedCard('Removal', 5, ['Removal+']),
      taggedCard('Protection', 10, ['Protection']),
      taggedCard('Vegetables does not count', 20, ['Vegetables']),
      taggedCard('Plan', 3, ['P-Combo']),
      taggedCard('Flavor', 2, ['F-Story']),
      taggedCard('Win', 1, ['Win Con']),
      taggedCard('Half-win', 1, ['Win Con-'], 'commander'),
      { ...metricCard('Land', 2, '', 'Land'), tags: [] },
      taggedCard('Excluded sideboard', 30, ['Card Draw'], 'sideboard'),
    ]),
    deck('Known zero', 4, [taggedCard('No matching tags', 1, [])]),
    deck('Unknown tags', 3, [taggedCard('Tag coverage missing', 1, null)]),
    deck('Unknown MV', null, [taggedCard('Missing mana value', 1, ['Card Draw'])]),
    deck('Not a favorite', 9, [taggedCard('Excluded from benchmark', 1, ['Plan'])], false),
  ], scoringSettings);
  // The weighted inputs total 30.75; deck MV 2 minus mean MV 3 gives a multiplier of 4.
  assert.deepEqual(favorites.map(row => row.values.power), [123, 0, null, null]);
  assert.equal(comparisonModel(favorites).summary.power, 61.5);
  const filtered = comparisonModel(favorites, { filters: { search: 'Target' }, columnIds: ['power'] });
  assert.equal(filtered.summary.power, 123);
  assert.equal(comparisonCsv(filtered), '"Deck","Estimated Power"\r\n"Target","123"\r\n"Median counts and scores","123"\r\n');
});

test('Plan and Flavor count prefixed tags once per copy without changing exact-tag scoring', () => {
  const deck = tracked({ ...metricSnapshot([
    taggedCard('Conflict', 1, ['Removal-', 'Removal', 'Removal+', 'Card Draw-', 'CARD DRAW-', 'P-', 'F-']),
    taggedCard('Multiple matches', 3, [' P-ETB ', 'p-Counters', 'F-Blink', 'f-Fire']),
    taggedCard('Plan only', 7, ['Indestructible-', 'P-Damage', 'Favors']),
    taggedCard('Lookalikes', 5, ['XP-Exile', 'XF-Blink', 'P Counters', 'F Blink', 'Card Draw-Other']),
  ]), tagScope: 'deck' });
  const { columns } = tagDetails(deck, scoringSettings);
  assert.equal(columns.Removal.value, 1.5);
  const removal = columns.Removal.cards[0];
  assert.equal(removal.conflict, true);
  assert.deepEqual(removal.matched, [
    { tag: 'Removal-', weight: 0.5 }, { tag: 'Removal', weight: 1 }, { tag: 'Removal+', weight: 1.5 },
  ]);
  assert.deepEqual(removal.chosen, { tag: 'Removal+', weight: 1.5 });
  assert.equal(removal.contribution, 1.5);
  assert.equal(columns['Card Draw'].value, 0.5);
  assert.equal(columns['Card Draw'].cards[0].conflict, false);
  assert.equal(columns.Plan.value, 11);
  assert.equal(columns.Flavor.value, 4);
  assert.deepEqual(columns.Plan.cards[1].matched, [{ tag: ' P-ETB ', weight: 1 }, { tag: 'p-Counters', weight: 1 }]);
  assert.deepEqual(columns.Flavor.cards[1].matched, [{ tag: 'F-Blink', weight: 1 }, { tag: 'f-Fire', weight: 1 }]);
  assert.deepEqual(columns.Ramp, { value: 0, cards: [] });

  const explicit = {
    mappings: { ...scoringSettings.mappings, Plan: ['P-Damage'] },
    scoringRules: { ...scoringSettings.scoringRules, Ramp: [{ tag: 'Indestructible', weight: 1 }], Removal: [] },
  };
  const edited = tagDetails(deck, explicit).columns;
  assert.equal(edited.Plan.value, 7);
  assert.equal(edited.Ramp.value, 0);
  assert.deepEqual(edited.Removal, { value: null, cards: [] });

  const coverage = tagDetails(tracked({ ...metricSnapshot([taggedCard('Unknown', 1, null)]), tagScope: 'deck' }), scoringSettings);
  assert.deepEqual(coverage.columns['Card Draw'], { value: null, cards: [] });
  assert.deepEqual(coverage.columns.Plan, { value: null, cards: [] });
});

test('prices exact primary printing copies, keeps partial totals explicit, and requires a verified basis for reported totals', () => {
  const at = '2026-11-28T04:00:00.000Z';
  const quoted = (name: string, quantity: number, cents: number | null, board: Card['board'] = 'main'): Card => ({
    ...metricCard(name, quantity, '', 'Creature', board),
    printing: { set: 'tst', collector: name, finish: 'foil' },
    ...(cents === null ? {} : { priceUsd: { cents, asOf: at } }),
  });
  const snapshot: Snapshot = {
    ...metricSnapshot([quoted('Two copies', 2, 125), quoted('Unknown price', 3, null),
      quoted('Commander', 1, 400, 'commander'), quoted('Sideboard', 20, 1000, 'sideboard')]),
    price: { amount: 999, currency: 'USD', vendor: 'Unscoped' },
  };
  const result = priceDetails(snapshot);
  assert.deepEqual([result.cents, result.pricedCopies, result.totalCopies, result.partial, result.source, result.asOf],
    [650, 3, 6, true, 'Scryfall', at]);
  assert.deepEqual(result.contributors.map(entry => [entry.card.name, entry.unitCents, entry.card.quantity, entry.totalCents]),
    [['Commander', 400, 1, 400], ['Two copies', 125, 2, 250]]);
  assert.deepEqual([result.topFive?.subtotalCents, result.topFive?.pricedSubtotalCents, result.topFive?.percentage], [650, 650, 100]);
  assert.deepEqual(result.unpriced.map(card => card.name), ['Unknown price']);
  assert.equal(analyticsRow(tracked(null, snapshot), scoringSettings).values.price, 650);
  const legacy = { ...snapshot, cards: snapshot.cards.map(card => card.name === 'Commander'
    ? { ...card, priceUsd: { cents: 500, asOf: at, vendor: 'Moxfield (Card Kingdom)' as const } }
    : card) };
  const kingdom = priceDetails(legacy, 'card-kingdom');
  assert.deepEqual([kingdom.cents, kingdom.pricedCopies, kingdom.source], [500, 1, 'Moxfield (Card Kingdom)']);
  assert.equal(priceDetails(legacy).cents, 250);
  assert.equal(analyticsRow(tracked(null, legacy), scoringSettings, 'card-kingdom').values.price, 500);
  assert.equal(priceDetails({ ...snapshot, completeBoards: ['main'] }).cents, null);
  const unquoted = priceDetails(metricSnapshot([quoted('No quote', 1, null)]));
  assert.equal(unquoted.cents, null);
  assert.equal(unquoted.topFive, null);
  const zero = priceDetails(metricSnapshot([quoted('Zero quote', 1, 0)]));
  assert.deepEqual([zero.topFive?.subtotalCents, zero.topFive?.percentage], [0, null]);
  const verified = priceDetails({ ...snapshot, price: { amount: 32.5, currency: 'USD', vendor: 'Verified vendor', asOf: at, basis: 'primary-selected-printings' } });
  assert.deepEqual([verified.cents, verified.pricedCopies, verified.partial, verified.reported, verified.source], [3250, 6, false, true, 'Verified vendor']);
  assert.deepEqual(verified.contributors, []);
  assert.equal(verified.topFive, null);
});

test('price concentration ranks exact printing entries by copy cost in the selected market', () => {
  const asOf = '2026-11-28T04:00:00.000Z';
  const card = (name: string, collector: string, finish: NonNullable<Card['printing']>['finish'], quantity: number, tcg: number | null, ck: number | null): Card => ({
    ...metricCard(name, quantity, '', 'Creature'),
    printing: { set: 'tst', collector, finish },
    ...(tcg === null ? {} : { priceUsd: { cents: tcg, asOf } }),
    ...(ck === null ? {} : { cardKingdomPriceUsd: { cents: ck, asOf } }),
  });
  const snapshot = metricSnapshot([
    card('Same card', '1', 'foil', 1, 900, 200),
    card('Same card', '2', 'nonfoil', 4, 300, 100),
    card('Etched card', '3', 'etched', 2, 350, 600),
    card('Another card', '4', 'nonfoil', 3, 200, 150),
    card('Foil card', '5', 'foil', 1, 500, 1000),
    card('Cheapest copies', '6', 'nonfoil', 5, 80, 70),
    card('No quote', '7', 'nonfoil', 2, null, null),
    card('Card Kingdom only', '8', 'nonfoil', 2, null, 900),
  ]);
  const entries = (price: ReturnType<typeof priceDetails>) => price.topFive?.entries.map(({ card, totalCents }) => [card.printing?.collector, card.printing?.finish, totalCents]);
  const tcg = priceDetails(snapshot, 'tcgplayer');
  assert.deepEqual(entries(tcg), [['2', 'nonfoil', 1200], ['1', 'foil', 900], ['3', 'etched', 700], ['4', 'nonfoil', 600], ['5', 'foil', 500]]);
  assert.deepEqual([tcg.topFive?.subtotalCents, tcg.topFive?.pricedSubtotalCents, tcg.topFive?.percentage], [3900, 4300, 3900 / 4300 * 100]);
  assert.deepEqual([tcg.pricedCopies, tcg.totalCopies, tcg.partial], [16, 20, true]);

  const kingdom = priceDetails(snapshot, 'card-kingdom');
  assert.deepEqual(entries(kingdom), [['8', 'nonfoil', 1800], ['3', 'etched', 1200], ['5', 'foil', 1000], ['4', 'nonfoil', 450], ['2', 'nonfoil', 400]]);
  assert.deepEqual([kingdom.topFive?.subtotalCents, kingdom.topFive?.pricedSubtotalCents, kingdom.topFive?.percentage], [4850, 5400, 4850 / 5400 * 100]);
  assert.deepEqual([kingdom.pricedCopies, kingdom.totalCopies, kingdom.partial], [18, 20, true]);
});

test('mana averages weight copies, include actual land mana values, and exclude non-primary boards', () => {
  const land = { ...metricCard('Nonzero land', 3, '', 'Land'), manaValue: 1 };
  const spell = { ...metricCard('Split spell', 2, '{1}{R} // {2}{U}', 'Instant // Sorcery'), manaValue: 5 };
  const commander = { ...metricCard('Commander', 1, '{2}{R}', 'Legendary Creature', 'commander'), manaValue: 3 };
  const side = { ...metricCard('Ignored', 6, null, null, 'sideboard'), manaValue: 20 };
  const snapshot = { ...metricSnapshot([land, spell, commander, side]), averageManaValue: { withLands: 99, withoutLands: 99 } };
  const row = analyticsRow(tracked(null, snapshot), scoringSettings);
  assert.equal(row.values.mvWithLands, 16 / 6);
  assert.equal(row.values.mvWithoutLands, 13 / 3);
  assert.deepEqual(manaDetails(snapshot), {
    withLands: { average: 16 / 6, curve: [0, 3, 0, 1, 0, 2, 0, 0], copies: 6 },
    withoutLands: { average: 13 / 3, curve: [0, 0, 0, 1, 0, 2, 0, 0], copies: 3 },
  });
  const missingLand = analyticsRow(tracked(null, metricSnapshot([{ ...land, manaValue: null }, spell, commander])), scoringSettings);
  assert.equal(missingLand.values.mvWithLands, null);
  assert.equal(missingLand.values.mvWithoutLands, 13 / 3);
  const missingType = analyticsRow(tracked(null, metricSnapshot([{ ...land, typeLine: null }, spell, commander])), scoringSettings);
  assert.equal(missingType.values.mvWithLands, 16 / 6);
  assert.equal(missingType.values.mvWithoutLands, null);
});

function comparisonDecks() {
  function deck(key: string, name: string, price: number | null, manaValue: number | null, quantity: number, colorIdentity: Snapshot['colorIdentity'] = ['R']) {
    const snapshot = { ...metricSnapshot([{
      ...metricCard('Fixture', quantity, price == null ? null : '{R}', key === 'A' || key === 'B' ? 'Artifact Creature' : 'Creature'), manaValue,
      tags: price == null ? null : ['Removal-', 'P-Exile', 'F-Blink', key === 'B' ? 'Win Con-' : 'Win Con'],
      printing: { set: 'tst', collector: '1', finish: 'nonfoil' },
      ...(price === null ? {} : { priceUsd: { cents: price, asOf: '2026-11-28T00:00:00.000Z' } }),
    }]), name, colorIdentity, tagScope: price == null ? null : 'deck' } satisfies Snapshot;
    return { ...tracked(null, snapshot), id: key.repeat(22) };
  }
  const imported = deck('G', 'In imported', 333, 6, 2);
  return [
    deck('A', 'In one', 125, 1, 3), deck('B', 'In two', 100, 2.125, 1), deck('C', 'In unknown', null, null, 1),
    deck('D', 'Out', 333, 6, 2), { ...deck('E', 'In nonfavorite', 333, 6, 2), isFavorite: false },
    deck('F', 'In blue', 333, 6, 2, ['U']), { ...imported, importedSnapshot: imported.remoteSnapshot, remoteSnapshot: null },
  ];
}

const comparisonFilters = { search: ' in ', color: 'R', status: 'Synced' };

test('filtering clears excluded selections but benchmarks all matching Favorites', () => {
  const decks = comparisonDecks();
  const rows = favoriteRows(decks, scoringSettings);
  const { search, ...broadFilters } = comparisonFilters;
  const broad = comparisonModel(rows, { filters: broadFilters });
  const selection = [decks[1].id, decks[3].id];
  assert.deepEqual(broad.retainSelection(selection), selection);

  const filtered = comparisonModel(rows, { filters: { ...broadFilters, search } });
  const retained = filtered.retainSelection(selection);
  assert.deepEqual(retained, [decks[1].id]);
  assert.deepEqual(broad.retainSelection(retained), [decks[1].id]);
  assert.deepEqual(filtered.rows.map(row => row.id), decks.slice(0, 3).map(deck => deck.id));
  assert.equal(filtered.benchmark.sample, 3);
  assert.deepEqual(filtered.benchmark.metrics.Removal, { known: 2, median: 1, min: 0.5, max: 1.5 });
  assert.equal(filtered.benchmark.curve[1].median, 1.5);
  assert.deepEqual(filtered.priceCoverage, { pricedCopies: 4, totalCopies: 5, partial: true, pricedDecks: 2, totalDecks: 3 });
  assert.deepEqual(filtered.manaCoverage, { mvWithLands: 2, mvWithoutLands: 2 });
  assert.equal(filtered.summary.Plan, 2);
  assert.equal(filtered.summary.Flavor, 2);
  assert.deepEqual(cardTypeIds.map(id => filtered.summary[id]), [1, 0, 0, 1, 0, 0]);
  assert.equal(filtered.summary.price, 475);
  assert.equal(filtered.summary.mvWithoutLands, 1.5625);
  assert.equal(filtered.summary.mvWithLands, 1.5625);
});

const bracketFixture = (name: string) => ({ ...metricSnapshot([
  metricCard('Forest', 98, '', 'Basic Land — Forest'),
  metricCard('Ancient Tomb', 1, '', 'Land'),
  metricCard('Goreclaw, Terror of Qal Sisma', 1, '{3}{G}', 'Legendary Creature — Bear', 'commander'),
]), name });

test('bracket adapter uses the active snapshot and does not aggregate the result', () => {
  const complete = bracketFixture('Commander high-power');
  const partial = comparisonDecks()[0].remoteSnapshot;
  const decks = [tracked(complete), tracked(complete, partial), tracked(partial, complete), tracked(null)];
  const rows = favoriteRows(decks, scoringSettings, 'tcgplayer', recommendedBracket);
  assert.deepEqual(rows.map(row => row.values.bracket), [4, null, 4, null]);
  assert.equal(comparisonModel(rows).summary.bracket, null);
  assert.equal(comparisonModel(rows).benchmark.metrics.bracket, undefined);
  assert.equal(favoriteRows(decks, scoringSettings)[0].values.bracket, null);
});

test('CSV defaults and explicit columns preserve formatting and partial price coverage', () => {
  const rows = favoriteRows(comparisonDecks(), scoringSettings);
  const filters = comparisonFilters;
  assert.equal(comparisonCsv(comparisonModel(rows, { filters, columnIds: ['price', 'mvWithoutLands'] })), [
    '"Deck","Deck Price (USD)","Avg. Mana Value (Without Lands)"',
    '"In one","$3.75","1.00"',
    '"In two","$1.00","2.13"',
    '"In unknown","Unavailable","Unavailable"',
    '"Mean MV / price total (not collection value)","$4.75 (partial; 4/5 copies priced)","1.56"',
    '',
  ].join('\r\n'));
  const [defaultHeader] = comparisonCsv(comparisonModel(rows)).split('\r\n');
  assert.equal(defaultHeader, '"Deck","Commander Color Identity","Deck Price (USD)","Avg. Mana Value (Without Lands)","Estimated Power","Commander Bracket","Creatures","Sorceries","Instants","Artifacts","Enchantments","Lands","Draw","Ramp","Removal","Protection","Win Cons","Plan","Flavor"');
  assert.equal(comparisonCsv(comparisonModel(rows, { filters, columnIds: ['price', 'mvWithLands', 'typeLand', 'syncStatus', 'devotionR'] })), [
    '"Deck","Sync Status","Deck Price (USD)","Avg. Mana Value (With Lands)","Lands","R Devotion"',
    '"In one","Synced","$3.75","1.00","0","3"',
    '"In two","Synced","$1.00","2.13","0","1"',
    '"In unknown","Synced","Unavailable","Unavailable","0","Unavailable"',
    '"Median counts and scores / mean MV / price total (not collection value)","Unavailable","$4.75 (partial; 4/5 copies priced)","1.56","0","2"',
    '',
  ].join('\r\n'));
});

const databaseUrl = process.env.TEST_DATABASE_URL;

test('dashboard export link preserves filtered deck IDs, columns, totals and coverage through the CSV route', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.' }, async t => {
  assert.ok(databaseUrl);
  const schema = `ledger_export_${randomUUID().replaceAll('-', '')}`;
  const scoped = new URL(databaseUrl);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  const admin = new pg.Client({ connectionString: databaseUrl });
  const originalEnv = process.env;
  const key = randomUUID();
  let pool: ReturnType<typeof db> | undefined;
  await admin.connect();
  t.after(async () => {
    try {
      await pool?.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      process.env = originalEnv;
      await admin.end();
    }
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  process.env = { ...originalEnv, DATABASE_URL: scoped.toString(), OWNER_KEY: key, DEMO_OWNER_PASSWORD: '' };
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: process.env, stdio: 'pipe' });
  pool = db();
  const decks = comparisonDecks();
  for (const deck of decks) {
    await pool.query('INSERT INTO tracked_decks (id, is_favorite, remote_snapshot, imported_snapshot) VALUES ($1, $2, $3, $4)',
      [deck.id, deck.isFavorite, deck.remoteSnapshot, deck.importedSnapshot]);
  }
  const view = comparisonModel(favoriteRows(decks, scoringSettings), {
    filters: comparisonFilters, columnIds: [...DEFAULT_COLUMNS.map(column => column.id), 'mvWithLands', 'syncStatus', 'devotionR'],
  });
  const url = new URL(view.exportHref(), 'http://localhost');
  const expires = String(Math.floor(Date.now() / 1000) + 3600);
  const session = (mode: 'owner' | 'demo') => {
    const mac = createHmac('sha256', key).update(`deck-ledger-${mode}-v1:${expires}`).digest('hex');
    return { headers: { Cookie: `mtg_owner=${expires}.${mac}` } };
  };
  const response = await exportEndpoint(new NextRequest(url, session('owner')));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="deck-ledger-comparison.csv"');
  const csv = await response.text();
  await pool.query('INSERT INTO tracked_decks (id, is_favorite, imported_snapshot) VALUES ($1, true, $2)', ['H'.repeat(22), bracketFixture('Commander high-power')]);
  const defaultUrl = 'http://localhost/api/export';
  const defaultResponse = await exportEndpoint(new NextRequest(defaultUrl, session('owner')));
  assert.equal(defaultResponse.status, 200);
  const [defaultHeader, ...defaultBody] = (await defaultResponse.text()).trimEnd().split('\r\n').map(line => line.split(','));
  const bracketIndex = defaultHeader.indexOf('"Commander Bracket"');
  assert.ok(bracketIndex > 0);
  assert.equal(defaultBody.find(row => row[0] === '"Commander high-power"')?.[bracketIndex], '"4"');
  assert.equal(defaultBody.find(row => row[0] === '"In one"')?.[bracketIndex], '"Unavailable"');
  assert.equal(defaultBody.at(-1)?.[bracketIndex], '"Unavailable"');
  const publicResponse = await exportEndpoint(new NextRequest(defaultUrl));
  assert.equal(publicResponse.status, 200);
  const publicCsv = await publicResponse.text();
  for (const deck of DEMO_DECKS) assert.ok(publicCsv.includes(`"${deck.displayName}"`));
  for (const name of ['Commander high-power', 'In one']) assert.ok(!publicCsv.includes(`"${name}"`));
  const privateFilter = await exportEndpoint(new NextRequest(`${defaultUrl}?search=Commander%20high-power`));
  assert.ok(!(await privateFilter.text()).includes('Commander high-power'));
  process.env.DEMO_OWNER_PASSWORD = 'test-only-demo-password';
  assert.equal((await exportEndpoint(new NextRequest(url))).status, 401);
  const demo = await exportEndpoint(new NextRequest(defaultUrl, session('demo')));
  assert.equal(demo.status, 200);
  assert.equal(await demo.text(), publicCsv);

  // Fixtures use single-line cells. The CSV publishes names, so map them back to fixture IDs.
  const [header, ...body] = csv.trimEnd().split('\r\n')
    .map(line => Array.from(line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g), match => match[1].replaceAll('""', '"')));
  const footer = body.pop()!;
  assert.deepEqual(header, view.columns.map(column => column.label));
  const idByName = new Map(decks.map(deck => [(deck.remoteSnapshot ?? deck.importedSnapshot)?.name, deck.id]));
  assert.deepEqual(body.map(row => idByName.get(row[0])), view.rows.map(row => row.id));
  assert.deepEqual(view.rows.map(row => row.id), decks.slice(0, 3).map(deck => deck.id));
  const column = (id: string) => view.columns.findIndex(candidate => candidate.id === id);
  const known = (id: string) => body.filter(row => row[column(id)] !== 'Unavailable').length;
  assert.equal(known('price'), view.priceCoverage.pricedDecks);
  assert.equal(body.length, view.priceCoverage.totalDecks);
  assert.equal(known('mvWithLands'), view.manaCoverage.mvWithLands);
  assert.equal(known('mvWithoutLands'), view.manaCoverage.mvWithoutLands);
  assert.equal(footer[column('price')], '$4.75 (partial; 4/5 copies priced)');
  assert.equal(footer[column('mvWithLands')], '1.56');
  assert.equal(footer[column('mvWithoutLands')], '1.56');
  assert.deepEqual(body.map(row => row[column('power')]), ['19', '8', 'Unavailable']);
  assert.equal(footer[column('power')], '14');
  assert.equal(footer[column('Removal')], '1');
  assert.deepEqual(body.map(row => row[column('Win Cons')]), ['3', '0.5', 'Unavailable']);
  assert.equal(footer[column('Win Cons')], '1.75');
  assert.equal(footer[column('Plan')], '2');
  assert.equal(footer[column('Flavor')], '2');
  assert.equal(footer[column('devotionR')], '2');
  assert.deepEqual(body.map(row => [row[column('typeCreature')], row[column('typeArtifact')]]), [['3', '3'], ['1', '1'], ['1', '0']]);
  assert.deepEqual(cardTypeIds.map(id => footer[column(id)]), ['1', '0', '0', '1', '0', '0']);
});
