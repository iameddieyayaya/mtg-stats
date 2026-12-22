import { z } from 'zod';
import { canonicalCardMetadata } from './card-metadata';
import { COLORS, MOXFIELD_PRICE_VENDOR, type Card, type DeckSummary, type Printing, type Snapshot } from './types';

const host = 'https://api2.moxfield.com';
export const LIST_PAGE_SIZE = 100;
const MAX_LIST_PAGES = 100;
const FAVORITES_PAGE_SIZE = 12;
const primaryBoards = { mainboard: 'main', commanders: 'commander', companions: 'companion', sideboard: 'sideboard', maybeboard: 'maybeboard' } as const;
const deckId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const text = z.string().trim().min(1).max(500);
const owner = z.object({ userName: text });
const boardRow = z.object({ quantity: z.number().int().positive().max(100_000), finish: z.string().nullish(), card: z.looseObject({ name: text, set: text.nullish(), cn: text.nullish() }) });
const deckBoard = z.object({ count: z.number().int().nonnegative().max(100_000), cards: z.record(z.string(), boardRow) });
const deckSchema = z.object({
  publicId: deckId,
  name: text,
  format: z.unknown().optional(),
  visibility: z.enum(['public', 'unlisted']),
  createdByUser: owner,
  boards: z.object({
    mainboard: deckBoard,
    commanders: deckBoard.optional(),
    companions: deckBoard.optional(),
    sideboard: deckBoard.optional(),
    maybeboard: deckBoard.optional(),
  }),
  authorTags: z.unknown().optional(),
  colorIdentity: z.array(z.enum(COLORS)).max(COLORS.length).nullish(),
});
const tagMapSchema = z.record(z.string().min(1).max(500), z.array(text).max(200));
export type AccountInventoryDeck = DeckSummary & { revision: string | null };
export interface AccountInventoryPage {
  decks: AccountInventoryDeck[];
  observedIds: string[];
  totalPages: number;
  totalResults: number;
}

const modificationTimestamp = z.iso.datetime({ offset: true });
const listingDeck = z.object({
  publicId: deckId, name: text, visibility: z.string(), createdByUser: owner, format: text,
  lastUpdatedAt: z.unknown().optional(), updatedAt: z.unknown().optional(),
});
const pageSchema = z.object({
  pageNumber: z.number().int().positive(),
  pageSize: z.literal(LIST_PAGE_SIZE),
  totalPages: z.number().int().min(0).max(MAX_LIST_PAGES),
  totalResults: z.number().int().min(0).max(LIST_PAGE_SIZE * MAX_LIST_PAGES),
  data: z.array(listingDeck).max(LIST_PAGE_SIZE),
});
const favoritesSchema = pageSchema.extend({
  pageNumber: z.literal(1),
  pageSize: z.literal(FAVORITES_PAGE_SIZE),
  totalPages: z.number().int().min(0).max(Math.ceil(LIST_PAGE_SIZE * MAX_LIST_PAGES / FAVORITES_PAGE_SIZE)),
  data: z.array(listingDeck).max(FAVORITES_PAGE_SIZE),
  pinned: z.array(listingDeck).max(100),
});
const finishes: Record<string, Printing['finish']> = { nonFoil: 'nonfoil', foil: 'foil', etched: 'etched' };
const sourcePrices = z.object({ usd: z.unknown(), usd_foil: z.unknown(), ck: z.unknown(), ck_foil: z.unknown() }).partial();

function moxfieldPriceCents(value: unknown): number | undefined {
  if (typeof value !== 'number' || value < 0) return undefined;
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && cents / 100 === value ? cents : undefined;
}

function moxfieldQuote(nonfoil: unknown, foil: unknown, finish: 'foil' | 'nonfoil', asOf: string): Card['cardKingdomPriceUsd'] {
  const cents = moxfieldPriceCents(finish === 'foil' ? foil : nonfoil);
  if (cents !== undefined) return { cents, asOf };
  if (finish !== 'foil') return undefined;
  const fallback = moxfieldPriceCents(nonfoil);
  return fallback === undefined ? undefined : { cents: fallback, asOf, fallbackFinish: 'nonfoil' };
}

function moxfieldPrices(card: Record<string, unknown>, finish: Printing['finish'], asOf: string): Pick<Card, 'priceUsd' | 'cardKingdomPriceUsd'> {
  if (finish !== 'nonfoil' && finish !== 'foil') return {};
  if (card.digital === true || (Array.isArray(card.games) && !card.games.includes('paper'))) return {};
  const { data } = sourcePrices.safeParse(card.prices);
  if (!data) return {};
  const tcgplayer = moxfieldQuote(data.usd, data.usd_foil, finish, asOf);
  const cardKingdom = moxfieldQuote(data.ck, data.ck_foil, finish, asOf);
  return {
    ...(tcgplayer ? { priceUsd: { ...tcgplayer, vendor: MOXFIELD_PRICE_VENDOR } } : {}),
    ...(cardKingdom ? { cardKingdomPriceUsd: cardKingdom } : {}),
  };
}

export function directMoxfieldProfile() {
  const profile = process.env.MOXFIELD_DIRECT_PROFILE?.trim();
  return profile && /^[A-Za-z0-9_-]{1,64}$/.test(profile) ? profile : null;
}

export function moxfieldMatchesProfile(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

export const moxfieldDeckUrl = (id: string) => new URL(`/v3/decks/all/${encodeURIComponent(id)}`, host);

export function moxfieldListingUrl(profile: string, page: number) {
  const url = new URL('/v2/decks/search-sfw', host);
  url.search = new URLSearchParams({ pageNumber: String(page), pageSize: String(LIST_PAGE_SIZE), sortType: 'updated', sortDirection: 'descending', authorUserNames: profile }).toString();
  return url;
}

export function moxfieldFavoritesUrl(profile: string) {
  const url = moxfieldListingUrl(profile, 1);
  url.searchParams.set('pageSize', String(FAVORITES_PAGE_SIZE));
  url.searchParams.set('includePinned', 'true');
  url.searchParams.set('showIllegal', 'true');
  url.searchParams.set('board', 'mainboard');
  return url;
}

function isOwnedPublicDeck(deck: z.infer<typeof listingDeck>, profile: string) {
  return deck.visibility === 'public' && moxfieldMatchesProfile(deck.createdByUser.userName, profile) && deck.format.toLowerCase() !== 'package';
}

export function normalizeMoxfieldFavorites(raw: unknown, profile: string): DeckSummary[] {
  const result = favoritesSchema.safeParse(raw);
  if (!result.success) throw new Error('Moxfield did not return a valid Favorites list.');
  const { data, pinned, totalPages, totalResults } = result.data;
  const expectedPages = Math.ceil(totalResults / FAVORITES_PAGE_SIZE);
  if ((totalPages !== expectedPages && !(expectedPages === 0 && totalPages === 1)) || data.length !== Math.min(totalResults, FAVORITES_PAGE_SIZE)) {
    throw new Error('Moxfield returned an incomplete Favorites listing.');
  }
  const decks: DeckSummary[] = [];
  const ids = new Set<string>();
  for (const deck of pinned) {
    if (ids.has(deck.publicId)) throw new Error('Moxfield returned duplicate Favorites.');
    ids.add(deck.publicId);
    if (isOwnedPublicDeck(deck, profile)) decks.push({ id: deck.publicId, name: deck.name });
  }
  return decks;
}

export function normalizeMoxfieldPage(raw: unknown, profile: string, page: number): AccountInventoryPage {
  const result = pageSchema.safeParse(raw);
  if (!result.success) throw new Error('Moxfield returned an invalid public listing.');
  const value = result.data;
  const expectedPages = Math.ceil(value.totalResults / LIST_PAGE_SIZE);
  const expectedLength = Math.max(0, Math.min(LIST_PAGE_SIZE, value.totalResults - (page - 1) * LIST_PAGE_SIZE));
  if (!Number.isInteger(page) || page < 1 || page > Math.max(1, value.totalPages) || value.pageNumber !== page || (value.totalPages !== expectedPages && !(expectedPages === 0 && value.totalPages === 1)) || value.data.length !== expectedLength) {
    throw new Error('Moxfield listing pagination changed during discovery.');
  }
  const observedIds = value.data.map(deck => deck.publicId);
  if (new Set(observedIds).size !== observedIds.length) throw new Error('Moxfield returned duplicate public listing IDs.');
  const decks: AccountInventoryDeck[] = value.data
    .filter(deck => isOwnedPublicDeck(deck, profile))
    .map(deck => {
      // First-party lastUpdatedAt, or updatedAt, must be an actual RFC 3339 timestamp.
      // Missing/malformed markers stay null; discovery time is never a deck revision.
      const timestamp = [deck.lastUpdatedAt, deck.updatedAt]
        .map(value => modificationTimestamp.safeParse(value))
        .find(result => result.success);
      return { id: deck.publicId, name: deck.name, revision: timestamp?.success ? new Date(timestamp.data).toISOString() : null };
    });
  return { decks, observedIds, totalPages: value.totalPages, totalResults: value.totalResults };
}

export function normalizeMoxfieldDeck(raw: unknown, id: string, profile: string, publicOnly = false): Snapshot {
  const result = deckSchema.safeParse(raw);
  if (!result.success) throw new Error('Moxfield returned an invalid deck snapshot.');
  const deck = result.data;
  if (deck.publicId !== id || !moxfieldMatchesProfile(deck.createdByUser.userName, profile)) {
    throw new Error('This deck does not belong to the Moxfield account authorized for direct refresh.');
  }
  if (publicOnly && deck.visibility !== 'public') throw new Error('Moxfield account sync requires a public deck.');
  if (publicOnly && typeof deck.format === 'string' && deck.format.trim().toLowerCase() === 'package') throw new Error('Moxfield account sync excludes packages.');
  const tagMap = tagMapSchema.safeParse(deck.authorTags);
  const cards: Card[] = [];
  const completeBoards: Snapshot['completeBoards'] = [];
  const priceAsOf = new Date().toISOString();
  for (const key of Object.keys(primaryBoards) as (keyof typeof primaryBoards)[]) {
    const source = deck.boards[key];
    if (!source) continue;
    const board = primaryBoards[key];
    completeBoards.push(board);
    let copies = 0;
    for (const entry of Object.values(source.cards)) {
      copies += entry.quantity;
      const { name, set, cn } = entry.card;
      const labels = tagMap.success && Object.hasOwn(tagMap.data, name) ? tagMap.data[name] : [];
      const printing = set && cn ? { set, collector: cn, finish: entry.finish ? finishes[entry.finish] ?? null : null } : null;
      cards.push({
        board, name, quantity: entry.quantity,
        printing,
        tags: tagMap.success ? [...new Set(labels)] : null,
        ...canonicalCardMetadata(entry.card, name),
        ...(printing && (board === 'main' || board === 'commander') ? moxfieldPrices(entry.card, printing.finish, priceAsOf) : {}),
      });
    }
    if (copies !== source.count) throw new Error('Moxfield returned an incomplete deck board.');
  }
  const format = typeof deck.format === 'string' ? deck.format.trim() : '';
  return {
    name: deck.name, cards, completeBoards, tagScope: tagMap.success ? 'deck' : null,
    ...(format && format.length <= 100 ? { format: format.toLowerCase() } : {}),
    colorIdentity: deck.colorIdentity ?? null, price: null, averageManaValue: null, strategy: null,
  };
}
