import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { deriveBracketEvidence, serializeBracketEvidence } from '../scripts/update-bracket-data';
import { commanderBracketReport, recommendedBracket } from '../lib/commander-bracket';
import type { Card, Snapshot } from '../lib/types';

const card = (name: string, board: Card['board'] = 'main', quantity = 1): Card => ({ name, board, quantity, tags: null, printing: null });
function deck(names: string[] = [], commanders = ['Goreclaw, Terror of Qal Sisma']): Snapshot {
  return {
    name: 'Commander fixture', completeBoards: ['main', 'commander'], tagScope: null, colorIdentity: null,
    price: null, averageManaValue: null, strategy: null,
    cards: [card('Forest', 'main', 100 - commanders.length - names.length), ...names.map(name => card(name)),
      ...commanders.map(name => card(name, 'commander'))],
  };
}
const combined = (snapshot: Snapshot): Snapshot => ({
  ...snapshot, format: 'commander', completeBoards: ['decklist'], cards: snapshot.cards.map(entry => ({ ...entry, board: 'decklist' })),
});

const ordinary = ['Demonic Tutor', 'Force of Will', 'Mana Drain', 'Rhystic Study', 'Smothering Tithe', 'Seedborn Muse', 'Entomb'];
const fast = ['Ancient Tomb', 'Chrome Mox', 'Grim Monolith', 'Mana Vault'];
for (const [description, names, expected] of [
  ['Sol Ring', ['Sol Ring'], 2], ['a removed Game Changer', ['Biorhythm'], 2], ['Panoptic Mirror alone', ['Panoptic Mirror'], 2],
  ['an unbanned Game Changer', ['Griselbrand'], 3], ['three ordinary Game Changers', ordinary.slice(0, 3), 3],
  ['four Game Changers', ordinary.slice(0, 4), 4], ['six Game Changers', ordinary.slice(0, 6), 4], ['seven Game Changers', ordinary, 5],
  ['one fast mana Game Changer', fast.slice(0, 1), 4], ['three fast mana Game Changers', fast.slice(0, 3), 4], ['four fast mana Game Changers', fast, 5],
  ['Oracle and Consultation', ["Thassa's Oracle", 'Demonic Consultation'], 4],
  ['Kiki-Jiki and Conscripts', ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'], 4],
  ['one direct extra turn', ['Time Warp'], 2], ['one direct and one conditional', ['Time Warp', 'Ral Zarek'], 2],
  ['two direct effects', ['Time Warp', 'Temporal Manipulation'], 4], ['one card granting two turns', ['Time Stretch'], 4],
  ['Armageddon', ['Armageddon'], 5], ['Winter Orb', ['Winter Orb'], 5],
] as const) {
  test(`recommends Bracket ${expected} for ${description}`, () => assert.equal(recommendedBracket(deck([...names])), expected));
}

test('reports applicable thresholds in descending bracket and stable rule order', () => {
  const report = commanderBracketReport(deck([...fast, ...ordinary.slice(0, 3), 'Armageddon', 'Time Stretch', "Thassa's Oracle", 'Demonic Consultation']));
  assert.deepEqual(report.reasons.map(({ code }) => code), ['mass-land-denial', 'game-changers-over-six', 'fast-mana-over-three',
    'game-changers-over-three', 'fast-mana', 'two-card-combo', 'multiple-extra-turns', 'game-changers']);
  assert.deepEqual(report.permanentFastMana, fast);
  assert.equal(report.gameChangers.length, 9);
  assert.ok(report.gameChangers.some(({ name, category }) => name === 'Demonic Consultation' && category === 'Tutors'));
  assert.deepEqual(report.combos[0], { id: '742-1295', cards: ['Demonic Consultation', "Thassa's Oracle"], commanderMask: 0 });
});

test('conditional and repeat effects are review only, and optional boards never contribute', () => {
  const report = commanderBracketReport(deck(['Time Warp', 'Twincast', 'Ral Zarek']));
  assert.equal(report.recommendation, 2);
  assert.deepEqual(report.directExtraTurns, [{ name: 'Time Warp', kind: 'single' }]);
  assert.deepEqual(report.conditionalExtraTurns, ['Ral Zarek']);
  assert.deepEqual(report.extraTurnReuse, ['Twincast']);
  assert.deepEqual(commanderBracketReport(deck(['Walk the Aeons'])).extraTurnReuse, ['Walk the Aeons']);
  assert.deepEqual(commanderBracketReport(deck(['Twincast'])).extraTurnReuse, []);
  const sideboard = deck(['Kiki-Jiki, Mirror Breaker']);
  sideboard.completeBoards.push('sideboard', 'companion', 'maybeboard');
  sideboard.cards.push(card('Zealous Conscripts', 'sideboard'), card('Armageddon', 'maybeboard'), card('Ancient Tomb', 'companion'));
  const ignored = commanderBracketReport(sideboard);
  assert.equal(ignored.recommendation, 2);
  assert.deepEqual(ignored.combos, []);
  assert.deepEqual(ignored.landDenial, []);
});

test('commander-dependent combos require the correct marked commander', () => {
  const names = ['Aeve, Progenitor Ooze', 'Food Chain'];
  const wrong = commanderBracketReport(deck(names));
  assert.equal(wrong.recommendation, 2);
  assert.deepEqual([wrong.combos, wrong.reviewCombos], [[], []]);
  const unknown = commanderBracketReport(combined(deck(names)));
  assert.equal(unknown.recommendation, 2);
  assert.equal(unknown.commanderNames, null);
  assert.deepEqual(unknown.combos, []);
  assert.deepEqual(unknown.reviewCombos, [{ id: '353-3519', cards: names, commanderMask: 1 }]);
  const confirmed = commanderBracketReport(deck(['Food Chain'], ['Aeve, Progenitor Ooze']));
  assert.equal(confirmed.recommendation, 4);
  assert.deepEqual(confirmed.combos, unknown.reviewCombos);
});

test('normalizes spelling and counts names once across printings, without substring matches', () => {
  const report = commanderBracketReport(deck([' Demonic Tutor ', 'DEMONIC TUTOR', 'Teferi’s Protection', " TEFERI'S   PROTECTION ",
    'Tergrid, God of Fright // Tergrid\'s Lantern', 'Time Warp', 'time warp', 'Fake Ancient Tomb', 'Not Tergrid // Tergrid, God of Fright']));
  assert.equal(report.recommendation, 3);
  assert.deepEqual(report.gameChangers.map(({ name }) => name), ['Demonic Tutor', "Teferi's Protection", 'Tergrid, God of Fright']);
  assert.deepEqual(report.directExtraTurns, [{ name: 'Time Warp', kind: 'single' }]);
});

test('reports unavailable reasons in priority order without using partial evidence', () => {
  assert.equal(commanderBracketReport(null).unavailableReason, 'No saved deck snapshot');
  const partial = { ...deck(fast), completeBoards: ['main'] as Snapshot['completeBoards'] };
  assert.equal(commanderBracketReport({ ...partial, format: 'modern' }).unavailableReason, 'Not a Commander deck');
  const report = commanderBracketReport(partial);
  assert.equal(report.unavailableReason, 'Complete primary deck list required');
  assert.deepEqual(report.permanentFastMana, []);
  const short = deck([], []);
  short.cards[0].quantity = 99;
  assert.equal(commanderBracketReport(short).unavailableReason, 'Expected 100 main-deck and commander copies');
  const duplicate = deck([], ['Same Commander', ' same commander ']);
  const copies = deck([], ['Same Commander']);
  copies.cards[0].quantity--;
  copies.cards[1].quantity++;
  for (const snapshot of [deck([], []), deck([], ['A', 'B', 'C']), duplicate, copies, { ...combined(deck()), format: undefined }]) {
    assert.equal(commanderBracketReport(snapshot).unavailableReason, 'Commander not identified');
  }
});

test('accepts two marked commanders and explicitly declared combined lists without complete tags', () => {
  const separated = deck([], ['Rograkh, Son of Rohgahh', 'Ardenn, Intrepid Archaeologist']);
  const report = commanderBracketReport(separated);
  assert.equal(report.recommendation, 2);
  assert.equal(report.primaryCoverage, 'separated');
  assert.equal(report.formatInferred, true);
  assert.deepEqual(report.commanderNames, ['Ardenn, Intrepid Archaeologist', 'Rograkh, Son of Rohgahh']);
  const declared = commanderBracketReport(combined(deck(['Ancient Tomb'])));
  assert.equal(declared.recommendation, 4);
  assert.equal(declared.primaryCoverage, 'combined');
  assert.equal(declared.formatInferred, false);
  assert.equal(declared.commanderNames, null);
});

test('derived bracket evidence serializes stable facts only and keeps commander requirements aligned', async () => {
  const denial = ['Armageddon', 'Blood Moon', 'Ruination', 'Sunder', 'Winter Orb'].map(name => ({
    name, type_line: 'Sorcery', oracle_text: 'fixture prose that must not ship',
  }));
  const turns = [
    { name: 'Time Warp', type_line: 'Sorcery', oracle_text: 'Take an extra turn after this one.' },
    { name: 'Time Stretch', type_line: 'Sorcery', oracle_text: 'Target player takes two extra turns after this one.' },
    { name: 'Ral Zarek', type_line: 'Legendary Planeswalker', oracle_text: 'Random fixture text.' },
  ];
  const variants = {
    timestamp: '2026-12-01T00:00:00Z', version: 'fixture-1',
    variants: [
      { id: 'combo-z', legalities: { commander: true }, requires: [], uses: [
        { card: { name: 'Thassa’s Oracle' }, quantity: 1, mustBeCommander: true },
        { card: { name: 'Demonic Consultation' }, quantity: 1, mustBeCommander: false },
      ], produces: [{ feature: { name: 'Win the game' } }] },
      { id: 'combo-a', legalities: { commander: true }, requires: [], uses: [
        { card: { name: 'Demonic Consultation' }, quantity: 1, mustBeCommander: false },
        { card: { name: "Thassa's Oracle" }, quantity: 1, mustBeCommander: false },
      ], produces: [{ feature: { name: 'Win the game' } }] },
      { id: 'kiki', legalities: { commander: true }, requires: [], uses: [
        { card: { name: 'Zealous Conscripts' }, quantity: 1, mustBeCommander: false },
        { card: { name: 'Kiki-Jiki, Mirror Breaker' }, quantity: 1, mustBeCommander: false },
      ], produces: [{ feature: { name: 'Infinite creature tokens' } }] },
      { id: 'needs-setup', legalities: { commander: true }, requires: ['another card'], uses: [
        { card: { name: 'Kiki-Jiki, Mirror Breaker' }, quantity: 1, mustBeCommander: false },
        { card: { name: 'Zealous Conscripts' }, quantity: 1, mustBeCommander: false },
      ], produces: [{ feature: { name: 'Infinite creature tokens' } }] },
    ],
  };
  const derive = () => deriveBracketEvidence(denial, turns, Readable.from([JSON.stringify(variants)]), '2026-12-10T09:00:00.000Z');
  const first = await derive();
  const serialized = serializeBracketEvidence(first);
  assert.equal(serialized, serializeBracketEvidence(await derive()));
  const json = JSON.parse(serialized);
  assert.deepEqual(Object.keys(json), ['scryfallRetrievedAt', 'spellbook', 'landDenial', 'extraTurns', 'combos']);
  assert.ok(!serialized.includes('fixture prose'));
  assert.deepEqual(json.combos, [
    ['combo-a', 'Demonic Consultation', "Thassa's Oracle", 0],
    ['combo-z', 'Demonic Consultation', 'Thassa’s Oracle', 2],
    ['kiki', 'Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts', 0],
  ]);
  assert.deepEqual(json.extraTurns, [['Ral Zarek', 'conditional'], ['Time Stretch', 'multiple'], ['Time Warp', 'single']]);
});
