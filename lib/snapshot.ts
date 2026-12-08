import type { Card, Snapshot } from './types';

/** Complete primary boards only; companion, sideboard and maybeboard never contribute. */
export function primaryCards(snapshot: Snapshot): Card[] | null {
  if (snapshot.completeBoards.includes('decklist')) return snapshot.cards.filter(card => card.board === 'decklist');
  if (!snapshot.completeBoards.includes('main') || !snapshot.completeBoards.includes('commander')) return null;
  return snapshot.cards.filter(card => card.board === 'main' || card.board === 'commander');
}

/** Exact physical printing; collector-number punctuation and case remain significant. */
export const printingLookupKey = (set: string, collector: string) => JSON.stringify([set.toLowerCase(), collector]);

/** Parsing policy stays with each caller: imports merge identical rows, feeds reject them. */
export const printingRowKey = (card: Card) => JSON.stringify([card.board, card.name.toLowerCase(), card.printing?.set.toLowerCase() ?? null, card.printing?.collector ?? null, card.printing?.finish ?? null]);

export const normalizePrintingName = (name: string) => name.normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s*\/+\s*/g, ' // ').replace(/\s+/g, ' ').trim().toLowerCase();

export const isScryfallThumbnail = (value: unknown): value is string =>
  typeof value === 'string' && /^https:\/\/cards\.scryfall\.io\/(?:thumb|small)\/(?:front|back)\/[a-f0-9]\/[a-f0-9]\/[a-f0-9-]{36}\.(?:webp|jpg)(?:\?\d+)?$/.test(value);
