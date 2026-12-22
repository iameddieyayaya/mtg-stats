import { createHash } from 'node:crypto';
import { normalizePrintingName, primaryCards } from './snapshot';
import type { Snapshot } from './types';

type AnalyzerCard = { name: string; quantity: number; board: 'main' | 'commander' | 'decklist' };
export type AnalyzerDeck = { hash: string; cards: AnalyzerCard[] };

/** Only card names, quantities, and board roles may cross the provider seam. */
export function analyzerDeck(snapshot: Snapshot | null): AnalyzerDeck | null {
  if (!snapshot || (snapshot.format !== undefined && snapshot.format !== 'commander')) return null;
  const primary = primaryCards(snapshot);
  if (!primary) return null;
  const combined = snapshot.completeBoards.includes('decklist');
  if (combined && snapshot.format !== 'commander') return null;

  let total = 0;
  let commanders = 0;
  const entries = new Map<string, AnalyzerCard>();
  for (const { name, quantity, board } of primary) {
    if (board !== 'main' && board !== 'commander' && board !== 'decklist') return null;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || (total += quantity) > 100) return null;
    const normalized = normalizePrintingName(name);
    if (!normalized || normalized.length > 500) return null;
    const key = `${board}:${normalized}`;
    const prior = entries.get(key);
    if (board === 'commander' && (quantity !== 1 || prior || ++commanders > 2)) return null;
    if (prior) prior.quantity += quantity;
    else entries.set(key, { board, name: name.trim(), quantity });
  }
  if (total !== 100 || (!combined && commanders === 0)) return null;
  const cards = [...entries.keys()].sort().map(key => entries.get(key)!);
  // Version the canonical representation; future changes must not reuse incompatible cache entries.
  const canonical = cards.map(card => ({ ...card, name: normalizePrintingName(card.name) }));
  const hash = createHash('sha256').update('deck-ledger-analyzer-v1\n').update(JSON.stringify(canonical)).digest('hex');
  return { hash, cards };
}

export function analyzerCommanderCount(deck: AnalyzerDeck) {
  return deck.cards.reduce((count, card) => count + Number(card.board === 'commander'), 0);
}
