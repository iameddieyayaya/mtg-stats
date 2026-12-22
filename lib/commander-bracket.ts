import data from './bracket-evidence.json';
import { EXTRA_TURN_REUSE, FAST_MANA_CATEGORY, GAME_CHANGERS, type GameChangerCategory } from './commander-bracket-rules';
import { normalizePrintingName, primaryCards } from './snapshot';
import type { Snapshot } from './types';

type Recommendation = 2 | 3 | 4 | 5;
type UnavailableReason = 'No saved deck snapshot' | 'Not a Commander deck' | 'Complete primary deck list required'
  | 'Expected 100 main-deck and commander copies' | 'Commander not identified';

type BracketReason =
  | { bracket: 5; code: 'mass-land-denial' | 'game-changers-over-six' | 'fast-mana-over-three' }
  | { bracket: 4; code: 'game-changers-over-three' | 'fast-mana' | 'two-card-combo' | 'multiple-extra-turns' }
  | { bracket: 3; code: 'game-changers' };
type Combo = { id: string; cards: [string, string]; commanderMask: number };
type ExtraTurnKind = 'single' | 'multiple' | 'conditional';

export type CommanderBracketReport = {
  recommendation: Recommendation | null;
  unavailableReason: UnavailableReason | null;
  commanderNames: string[] | null;
  primaryCoverage: 'separated' | 'combined' | null;
  formatInferred: boolean;
  reasons: BracketReason[];
  gameChangers: { name: string; category: GameChangerCategory }[];
  permanentFastMana: string[];
  directExtraTurns: { name: string; kind: Exclude<ExtraTurnKind, 'conditional'> }[];
  conditionalExtraTurns: string[];
  extraTurnReuse: string[];
  combos: Combo[];
  reviewCombos: Combo[];
  landDenial: string[];
};

// The maintainer script validates and writes these tuples. Never import this module from a client component.
const extraTurnRows = data.extraTurns as [string, ExtraTurnKind][];
const comboRows = data.combos as [string, string, string, number][];
export const BRACKET_EVIDENCE_DATES = { scryfallRetrievedAt: data.scryfallRetrievedAt, spellbook: data.spellbook };

const knownNames = new Set<string>();
for (const names of Object.values(GAME_CHANGERS)) for (const name of names) knownNames.add(normalizePrintingName(name));
for (const name of EXTRA_TURN_REUSE) knownNames.add(normalizePrintingName(name));
for (const name of data.landDenial) knownNames.add(normalizePrintingName(name));
for (const [name] of extraTurnRows) knownNames.add(normalizePrintingName(name));
for (const [, a, b] of comboRows) {
  knownNames.add(normalizePrintingName(a));
  knownNames.add(normalizePrintingName(b));
}

function cardKey(name: string) {
  const key = normalizePrintingName(name);
  const separator = key.indexOf(' // ');
  if (separator !== -1) {
    const front = key.slice(0, separator);
    if (knownNames.has(front)) return front;
  }
  return key;
}

const gameChangers = new Map<string, CommanderBracketReport['gameChangers'][number]>();
for (const category of Object.keys(GAME_CHANGERS) as GameChangerCategory[]) {
  for (const name of GAME_CHANGERS[category]) gameChangers.set(cardKey(name), { name, category });
}
const extraTurns = new Map(extraTurnRows.map(([name, kind]) => [cardKey(name), { name, kind }]));
const reuse = new Map(EXTRA_TURN_REUSE.map(name => [cardKey(name), name]));
const landDenial = new Map(data.landDenial.map(name => [cardKey(name), name]));

const byFirstCard = new Map<string, Map<string, Combo[]>>();
const requirementCount = [0, 1, 1, 2];
for (const [id, a, b, mask] of comboRows) {
  let first = cardKey(a), second = cardKey(b);
  if (first === second) continue;
  let cards: Combo['cards'] = [a, b];
  let commanderMask = mask;
  if (first > second) {
    [first, second] = [second, first];
    cards = [b, a];
    commanderMask = ((mask & 1) << 1) | (mask >> 1);
  }
  let seconds = byFirstCard.get(first);
  if (!seconds) byFirstCard.set(first, seconds = new Map());
  let variants = seconds.get(second);
  if (!variants) seconds.set(second, variants = []);
  variants.push({ id, cards, commanderMask });
}
for (const [first, seconds] of byFirstCard) {
  byFirstCard.set(first, new Map([...seconds.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
  for (const variants of seconds.values()) {
    variants.sort((a, b) => requirementCount[a.commanderMask] - requirementCount[b.commanderMask] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}

export function commanderBracketReport(snapshot: Snapshot | null): CommanderBracketReport {
  const report: CommanderBracketReport = {
    recommendation: null, unavailableReason: null, commanderNames: null, primaryCoverage: null, formatInferred: false,
    reasons: [], gameChangers: [], permanentFastMana: [], directExtraTurns: [], conditionalExtraTurns: [],
    extraTurnReuse: [], combos: [], reviewCombos: [], landDenial: [],
  };
  const unavailable = (reason: UnavailableReason) => {
    report.unavailableReason = reason;
    return report;
  };
  if (!snapshot) return unavailable('No saved deck snapshot');
  if (snapshot.format !== undefined && snapshot.format !== 'commander') return unavailable('Not a Commander deck');
  const primary = primaryCards(snapshot);
  if (!primary) return unavailable('Complete primary deck list required');
  const combined = snapshot.completeBoards.includes('decklist');
  report.primaryCoverage = combined ? 'combined' : 'separated';
  if (primary.reduce((copies, card) => copies + card.quantity, 0) !== 100) return unavailable('Expected 100 main-deck and commander copies');

  const commanderByKey = new Map<string, string>();
  if (combined) {
    if (!snapshot.format) return unavailable('Commander not identified');
  } else {
    const commanders = primary.filter(card => card.board === 'commander');
    if (commanders.length < 1 || commanders.length > 2 || commanders.some(card => card.quantity !== 1)) return unavailable('Commander not identified');
    for (const card of commanders) commanderByKey.set(cardKey(card.name), card.name);
    if (commanderByKey.size !== commanders.length) return unavailable('Commander not identified');
    report.commanderNames = [...commanderByKey.keys()].sort().map(key => commanderByKey.get(key)!);
    report.formatInferred = snapshot.format === undefined;
  }

  const keys = new Set(primary.map(card => cardKey(card.name)));
  const orderedKeys = [...keys].sort();
  let hasMultipleExtraTurns = false;
  for (const key of orderedKeys) {
    const gameChanger = gameChangers.get(key);
    if (gameChanger) {
      report.gameChangers.push(gameChanger);
      if (gameChanger.category === FAST_MANA_CATEGORY) report.permanentFastMana.push(gameChanger.name);
    }
    const turn = extraTurns.get(key);
    if (turn?.kind === 'conditional') report.conditionalExtraTurns.push(turn.name);
    else if (turn) {
      report.directExtraTurns.push({ name: turn.name, kind: turn.kind });
      hasMultipleExtraTurns ||= turn.kind === 'multiple';
    }
    const denial = landDenial.get(key);
    if (denial) report.landDenial.push(denial);

    const seconds = byFirstCard.get(key);
    if (!seconds) continue;
    for (const [second, variants] of seconds) {
      if (!keys.has(second)) continue;
      const commanders = Number(commanderByKey.has(key)) + 2 * Number(commanderByKey.has(second));
      const match = variants.find(({ commanderMask }) => (commanderMask & commanders) === commanderMask);
      if (match) report.combos.push(match);
      else if (combined) report.reviewCombos.push(variants[0]);
    }
  }
  if (report.directExtraTurns.length) {
    for (const key of orderedKeys) {
      const enabler = reuse.get(key);
      if (enabler) report.extraTurnReuse.push(enabler);
    }
  }

  const { reasons, gameChangers: { length: total }, permanentFastMana: { length: fast } } = report;
  if (report.landDenial.length) reasons.push({ bracket: 5, code: 'mass-land-denial' });
  if (total >= 7) reasons.push({ bracket: 5, code: 'game-changers-over-six' });
  if (fast >= 4) reasons.push({ bracket: 5, code: 'fast-mana-over-three' });
  if (total >= 4) reasons.push({ bracket: 4, code: 'game-changers-over-three' });
  if (fast >= 1) reasons.push({ bracket: 4, code: 'fast-mana' });
  if (report.combos.length) reasons.push({ bracket: 4, code: 'two-card-combo' });
  if (hasMultipleExtraTurns || report.directExtraTurns.length >= 2) reasons.push({ bracket: 4, code: 'multiple-extra-turns' });
  if (total >= 1) reasons.push({ bracket: 3, code: 'game-changers' });
  report.recommendation = reasons[0]?.bracket ?? 2;
  return report;
}

export function recommendedBracket(snapshot: Snapshot | null): Recommendation | null {
  return commanderBracketReport(snapshot).recommendation;
}
