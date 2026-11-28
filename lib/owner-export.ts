import { type Board, type Card, type Printing, type Snapshot, type TagScope } from './types';
import { printingRowKey } from './snapshot';

const MAX_QUANTITY = 100_000;
const headings: Record<string, Board> = {
  'DECKLIST': 'decklist',
  'DECK LIST': 'decklist',
  'DECK': 'main',
  'MAIN': 'main',
  'MAINBOARD': 'main',
  'MAIN DECK': 'main',
  'COMMANDER': 'commander',
  'COMMANDERS': 'commander',
  'COMPANION': 'companion',
  'SIDEBOARD': 'sideboard',
  'MAYBEBOARD': 'maybeboard',
};

function invalid(line: number, reason: string): never {
  // Do not echo imported content: it can contain secrets or attacker-controlled text.
  throw new Error(`Export line ${line}: ${reason}`);
}

function parseCard(line: string, lineNumber: number, board: Board, coveredTags: boolean): Card {
  const match = /^(\d+)(?:x)?\s+(.+)$/.exec(line);
  if (!match) invalid(lineNumber, 'expected a quantity followed by a card name.');
  const quantity = Number(match[1]);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) invalid(lineNumber, 'quantity is outside the supported range.');
  let cardText = match[2].trim();
  let tags: string[] | null = coveredTags ? [] : null;
  const tagStart = cardText.indexOf('#');
  if (tagStart !== -1) {
    if (tagStart === 0 || !/\s/.test(cardText[tagStart - 1])) invalid(lineNumber, 'inline tags must follow the card with whitespace.');
    const tagText = cardText.slice(tagStart + 1);
    const values = tagText.split('#').map(tag => tag.trim());
    if (values.some(tag => !tag || tag.length > 500 || /[\u0000-\u001f\u007f]/.test(tag))) invalid(lineNumber, 'inline tag names must be nonempty and valid.');
    if (values.length > 200) invalid(lineNumber, 'too many inline tags.');
    // A repeated label is still one membership, with its exact original case retained.
    tags = [...new Set(values)];
    cardText = cardText.slice(0, tagStart).trim();
  }

  let finish: Printing['finish'] = null;
  const finishMatch = /\s+\*([A-Za-z]+)\*$/.exec(cardText);
  if (finishMatch) {
    const marker = finishMatch[1].toUpperCase();
    if (marker !== 'F' && marker !== 'E' && marker !== 'N') invalid(lineNumber, 'unsupported printing finish marker.');
    finish = marker === 'F' ? 'foil' : marker === 'E' ? 'etched' : 'nonfoil';
    cardText = cardText.slice(0, finishMatch.index).trim();
  }
  let printing: Printing | null = null;
  const printingMatch = /\s+\(([A-Za-z0-9]+)\)\s+(\S+)$/.exec(cardText);
  if (printingMatch) {
    const collector = printingMatch[2];
    if (!/^[A-Za-z0-9★☆†‡.\-_/]+$/.test(collector) || collector.length > 100) invalid(lineNumber, 'unsupported collector number.');
    printing = { set: printingMatch[1], collector, finish };
    cardText = cardText.slice(0, printingMatch.index).trim();
  } else if (finish !== null) {
    invalid(lineNumber, 'a finish marker requires a set and collector number.');
  }
  // Parenthetical card names are legal; an export-shaped but incomplete printing is not.
  if (/\s\([A-Za-z0-9]{2,8}\)$/.test(cardText) || /\*[^*]*\*/.test(cardText)) invalid(lineNumber, 'incomplete or ambiguous printing metadata.');
  if (!cardText || cardText.length > 500 || /[\u0000-\u001f\u007f]/.test(cardText) || /\s{2,}/.test(cardText)) invalid(lineNumber, 'invalid or ambiguous card name.');
  return { board, name: cardText, quantity, printing, tags };
}

export function parseOwnerExport(input: { name: string; text: string; mode: 'public' | 'owner'; tagScope: TagScope | null }): Snapshot {
  const name = input.name.trim();
  if (!name || name.length > 500) throw new Error('A deck name of at most 500 characters is required.');
  if (input.mode !== 'owner' && input.mode !== 'public') throw new Error('Export mode must be public or owner.');
  if (input.tagScope !== null && !['deck', 'global', 'mixed', 'unknown'].includes(input.tagScope)) throw new Error('Tag scope is invalid.');
  if (!input.text.trim()) throw new Error('The export is empty.');
  if (Buffer.byteLength(input.text, 'utf8') > 8 * 1024 * 1024) throw new Error('The export exceeds the size limit.');
  // Only an owner can attest that all tag memberships have been exported.
  const tagScope = input.mode === 'owner' ? input.tagScope : null;
  const cards: Card[] = [];
  const complete = new Set<Board>();
  const sections = new Set<Board>();
  const merged = new Map<string, Card>();
  let current: Board = input.mode === 'public' ? 'decklist' : 'main';
  let total = 0;
  const lines = input.text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    const heading = headings[line.replace(/:$/, '').trim().toUpperCase()];
    if (heading) {
      if (sections.has(heading)) invalid(index + 1, 'a board section appears more than once.');
      sections.add(heading);
      current = heading;
      complete.add(current); // Explicit empty sections are evidence of completeness, too.
      continue;
    }
    if (/^[^\d].*:$/.test(line)) invalid(index + 1, 'unrecognized board heading.');
    const card = parseCard(line, index + 1, current, tagScope !== null);
    complete.add(current);
    sections.add(current);
    total += card.quantity;
    if (total > MAX_QUANTITY) invalid(index + 1, 'total quantity exceeds the supported limit.');
    // Split printing rows are legitimate. Identical rows combine, but conflicting tags
    // for the same board/card/printing would silently invent membership coverage.
    const key = printingRowKey(card);
    const previous = merged.get(key);
    if (previous) {
      const previousTags = previous.tags === null ? null : [...previous.tags].sort();
      const nextTags = card.tags === null ? null : [...card.tags].sort();
      if (JSON.stringify(previousTags) !== JSON.stringify(nextTags)) invalid(index + 1, 'duplicate card rows have conflicting tags.');
      previous.quantity += card.quantity;
    } else {
      if (cards.length >= 20_000) invalid(index + 1, 'too many distinct card rows.');
      merged.set(key, card);
      cards.push(card);
    }
  }
  if (!cards.some(card => card.board === 'decklist' || card.board === 'main')) throw new Error('The export must include a nonempty deck list or main deck.');
  if (complete.has('decklist') && (complete.has('main') || complete.has('commander'))) throw new Error('Use either an unseparated deck list or separate main and commander boards, not both.');
  return {
    name,
    cards,
    completeBoards: [...complete],
    tagScope,
    colorIdentity: null,
    price: null,
    averageManaValue: null,
    strategy: null,
  };
}
