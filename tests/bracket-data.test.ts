import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import checkedIn from '../lib/bracket-evidence.json';
import { deriveBracketEvidence, serializeBracketEvidence } from '../scripts/update-bracket-data';

const card = (name: string, oracle_text = '', type_line = 'Sorcery') => ({ name, type_line, oracle_text });
const use = (name: string, mustBeCommander = false, quantity = 1) => ({ card: { name }, mustBeCommander, quantity });
const variant = (id: string, uses: ReturnType<typeof use>[], outcome = 'Win the game') => ({
  id, uses, requires: [], legalities: { commander: true }, spoiler: false,
  produces: [{ feature: { name: outcome } }], description: 'Do not publish this description.',
});
const retrievedAt = '2026-12-16T00:00:00Z';

const denial = ['Winter Orb', 'Sunder', 'Blood Moon', 'Armageddon', 'Ruination'].map(name => card(name));
const turns = [
  card('Time Warp', 'Target player takes an extra turn after this one.'),
  card('Time Stretch', 'Target player takes two extra turns after this one.'),
  card('Conditional Spell', 'If you control a creature, take an extra turn after this one.'),
  card('Tagged Enchantment', 'Take an extra turn after this one.', 'Enchantment'),
  card('Two Turns', 'Draw a card. Take two extra turns after this one.\nTake an extra turn after this one.'),
  { ...card('Front // Back'), card_faces: [card('Front', 'Take an extra turn after this one.', 'Creature — Wizard'), card('Back', 'Draw a card.')] },
  { ...card('Front II // Back II'), card_faces: [card('Front II', '', 'Creature — Wizard'), card('Back II', 'Draw a card.\nTake an extra turn after this one.')] },
];
const oracle = [use("Thassa's Oracle"), use('Demonic Consultation')];
const bulk = {
  timestamp: '2026-12-15T17:25:30.123+00:00', version: '7.7.2', variants: [
    variant('9', oracle), variant('2', [...oracle].reverse()),
    variant('kiki', [use('Zealous Conscripts'), use('Kiki-Jiki, Mirror Breaker')], 'Infinite creature tokens'),
    variant('commander', [use('Zeta', true), use('Alpha')], 'Near-infinite mana'),
    variant('repeat', [use('Alpha'), use(' ALPHA ')]),
    variant('quantity', [use('Alpha', false, 2), use('Beta')]),
    { ...variant('template', [use('Alpha'), use('Beta')]), requires: [{ template: { name: 'Third piece' } }] },
    { ...variant('spoiler', [use('Alpha'), use('Beta')]), spoiler: true },
    { ...variant('illegal', [use('Alpha'), use('Beta')]), legalities: { commander: false } },
    variant('outcome', [use('Alpha'), use('Beta')], 'Draw two cards'),
    variant('three-cards', [use('Alpha'), use('Beta'), use('Gamma')]),
  ],
};
const stream = (input: unknown) => Readable.from([Buffer.from(JSON.stringify(input))]);

test('derive compact ordinal evidence from public-shaped inputs, regardless of input order', async () => {
  const evidence = await deriveBracketEvidence(denial, turns, stream(bulk), retrievedAt);
  assert.deepEqual(evidence.extraTurns, [
    ['Conditional Spell', 'conditional'], ['Front // Back', 'conditional'], ['Front II // Back II', 'single'],
    ['Tagged Enchantment', 'conditional'], ['Time Stretch', 'multiple'], ['Time Warp', 'single'], ['Two Turns', 'multiple'],
  ]);
  assert.deepEqual(evidence.combos, [
    ['commander', 'Alpha', 'Zeta', 2], ['2', 'Demonic Consultation', "Thassa's Oracle", 0],
    ['kiki', 'Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts', 0],
  ]);
  const serialized = serializeBracketEvidence(evidence);
  assert.equal(serialized, serializeBracketEvidence(await deriveBracketEvidence([...denial].reverse(), [...turns].reverse(), stream({
    ...bulk, variants: [...bulk.variants].reverse(),
  }), retrievedAt)));
  assert.doesNotMatch(serialized, /oracle_text|description|Do not publish|Draw a card/);
  await assert.rejects(deriveBracketEvidence(denial, turns, stream({ ...bulk, timestamp: '2026-12-15' }), retrievedAt));
  await assert.rejects(deriveBracketEvidence(denial, turns, stream({ ...bulk, variants: [variant('../bad', oracle)] }), retrievedAt));
  assert.throws(() => serializeBracketEvidence({ ...evidence, landDenial: [] }), /missing reference land-denial evidence/);
});

test('checked-in evidence retains the reference matches and only derived facts', () => {
  for (const { name } of denial) assert.ok(checkedIn.landDenial.includes(name));
  assert.ok(checkedIn.extraTurns.some(([name, kind]) => name === 'Time Warp' && kind === 'single'));
  assert.ok(checkedIn.extraTurns.some(([name, kind]) => name === 'Time Stretch' && kind === 'multiple'));
  assert.ok(checkedIn.combos.some(([, a, b, mask]) => a === 'Demonic Consultation' && b === "Thassa's Oracle" && mask === 0));
  assert.ok(checkedIn.combos.some(([, a, b, mask]) => a === 'Kiki-Jiki, Mirror Breaker' && b === 'Zealous Conscripts' && mask === 0));
  assert.doesNotMatch(JSON.stringify(checkedIn), /oracle_text|description|prerequisites/);
});
