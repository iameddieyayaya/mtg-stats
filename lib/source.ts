import { z } from 'zod';
import { directMoxfieldProfile, moxfieldDeckUrl, moxfieldFavoritesUrl, moxfieldListingUrl, moxfieldMatchesProfile, normalizeMoxfieldDeck, normalizeMoxfieldFavorites, normalizeMoxfieldPage, type AccountInventoryPage } from './moxfield';
import { BOARDS, COLORS, MOXFIELD_PRICE_VENDORS, PROFILE, type DeckSummary, type Snapshot, type SourceStatus } from './types';
import { isScryfallThumbnail, printingRowKey } from './snapshot';

export type { AccountInventoryDeck, AccountInventoryPage } from './moxfield';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_QUANTITY = 100_000;
const text = z.string().trim().min(1).max(500);
const board = z.enum(BOARDS);
const unitPriceSchema = z.object({
  cents: z.number().int().nonnegative(),
  asOf: z.iso.datetime({ offset: true }),
  fallbackFinish: z.literal('nonfoil').optional(),
}).strict();
const snapshotSchema = z.object({
  name: text,
  format: z.string().trim().min(1).max(100).toLowerCase().optional(),
  cards: z.array(z.object({
    board,
    name: text,
    quantity: z.number().int().positive().max(MAX_QUANTITY),
    printing: z.object({
      set: text,
      collector: text,
      finish: z.enum(['nonfoil', 'foil', 'etched']).nullable(),
    }).strict().nullable(),
    tags: z.array(text).max(200).nullable().default(null),
    manaCost: z.string().max(500).regex(/^(?:(?:\{[A-Z0-9+∞-]+(?:\/[A-Z0-9+-]+)*\})+(?: \/\/ (?:\{[A-Z0-9+∞-]+(?:\/[A-Z0-9+-]+)*\})+)*)?$/u).nullable().optional(),
    manaValue: z.number().finite().nonnegative().nullable().optional(),
    typeLine: text.nullable().optional(),
    modalLand: z.boolean().optional(),
    thumbnailUrl: z.string().refine(isScryfallThumbnail).optional(),
    priceUsd: unitPriceSchema.extend({ vendor: z.enum(MOXFIELD_PRICE_VENDORS).optional() }).optional(),
    cardKingdomPriceUsd: unitPriceSchema.optional(),
  }).strict().refine(card => card.printing?.finish === 'foil' || (!card.priceUsd?.fallbackFinish && !card.cardKingdomPriceUsd?.fallbackFinish))).min(1).max(20_000),
  completeBoards: z.array(board).min(1).max(BOARDS.length),
  tagScope: z.enum(['deck', 'global', 'mixed', 'unknown']).nullable().default(null),
  colorIdentity: z.array(z.enum(COLORS)).max(COLORS.length).nullable(),
  price: z.object({
    amount: z.number().finite().nonnegative(), currency: text, vendor: text,
    basis: z.literal('primary-selected-printings').optional(),
    asOf: z.iso.datetime({ offset: true }).optional(),
  }).strict().nullable(),
  averageManaValue: z.object({
    withLands: z.number().finite().nonnegative().nullable(),
    withoutLands: z.number().finite().nonnegative().nullable(),
  }).strict().nullable(),
  strategy: z.string().max(20_000).nullable(),
}).strict();
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const summariesSchema = z.array(z.object({ id: idSchema, name: text }).strict()).max(10_000);

export class SourceError extends Error {
  readonly retryAt?: Date;

  constructor(message: string, retryAt?: Date) {
    super(message);
    this.name = 'SourceError';
    this.retryAt = retryAt;
  }
}

function configuredUrl(kind: 'deck' | 'profile', profile = PROFILE): URL | null {
  const template = process.env[kind === 'deck' ? 'MOXFIELD_APPROVED_DECK_URL' : 'MOXFIELD_APPROVED_PROFILE_URL'];
  if (!template || (kind === 'deck' && !template.includes('{id}'))) return null;
  if (kind === 'profile' && !template.includes('{profile}') && profile !== PROFILE) return null;
  // Placeholders are only values, never a way to substitute the destination host.
  try {
    const url = new URL(template.replaceAll('{id}', 'deck-id').replaceAll('{profile}', encodeURIComponent(profile)));
    if (url.username || url.password || url.hash) return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return null;
    const authority = template.match(/^[a-z]+:\/\/([^/?#]+)/i)?.[1];
    if (!authority || authority.includes('{') || /\{[^}]*\}/.test(template.replaceAll('{id}', '').replaceAll('{profile}', ''))) return null;
    return url;
  } catch {
    return null;
  }
}

export function sourceStatus(profile = PROFILE): SourceStatus {
  const direct = directMoxfieldProfile();
  const favorites = direct !== null && moxfieldMatchesProfile(direct, PROFILE);
  return {
    refresh: configuredUrl('deck') !== null || favorites,
    discovery: configuredUrl('profile', profile) !== null || (direct !== null && moxfieldMatchesProfile(direct, profile)),
    favorites,
  };
}

export function discoveryScope() {
  return { anyProfile: configuredUrl('profile', 'MoxfieldUser') !== null, defaultProfile: configuredUrl('profile') !== null, direct: directMoxfieldProfile() };
}

function retryAfter(value: string | null): Date {
  const now = Date.now();
  if (value && /^\d+$/.test(value.trim())) {
    const delay = Number(value) * 1000;
    if (Number.isFinite(delay) && delay <= 8.64e15 - now) return new Date(now + delay);
  }
  if (value && /[A-Za-z]{3}/.test(value)) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(Math.max(now, parsed));
  }
  return new Date(now + 15 * 60 * 1000);
}

async function request(url: string | URL, direct = false): Promise<unknown> {
  if (typeof window !== 'undefined') throw new SourceError('Approved sources are available only on the server.');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (!direct && process.env.MOXFIELD_APPROVED_TOKEN) headers.Authorization = `Bearer ${process.env.MOXFIELD_APPROVED_TOKEN}`;
  const userAgent = process.env.MOXFIELD_APPROVED_USER_AGENT ?? (direct ? 'DeckLedger/1.0' : undefined);
  if (userAgent) headers['User-Agent'] = userAgent;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { method: 'GET', headers, redirect: 'error', cache: 'no-store', signal: controller.signal });
    if (response.status === 429) throw new SourceError('Approved source rate limit reached. Refresh will resume after the retry time.', retryAfter(response.headers.get('retry-after')));
    if (!response.ok) throw new SourceError(`Approved source returned HTTP ${response.status}.`);
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize > MAX_BYTES) throw new SourceError('Approved source response exceeds the size limit.');
    if (!response.body) throw new SourceError('Approved source returned an empty response.');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel();
          throw new SourceError('Approved source response exceeds the size limit.');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown;
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError(controller.signal.aborted ? 'Approved source request timed out.' : 'Approved source could not be read. Check its configuration and JSON response.');
  } finally {
    clearTimeout(timeout);
  }
}

async function requestFeed(kind: 'deck' | 'profile', id?: string, profile = PROFILE) {
  if (!configuredUrl(kind, profile)) throw new SourceError(`Approved ${kind} source is not configured with a valid URL for this profile.`);
  const template = process.env[kind === 'deck' ? 'MOXFIELD_APPROVED_DECK_URL' : 'MOXFIELD_APPROVED_PROFILE_URL']!;
  return request(template.replaceAll('{id}', encodeURIComponent(id ?? '')).replaceAll('{profile}', encodeURIComponent(profile)));
}

export async function fetchDeck(id: string): Promise<Snapshot> {
  if (!idSchema.safeParse(id).success) throw new SourceError('Deck ID is invalid.');
  const approved = directMoxfieldProfile();
  let raw: unknown;
  if (configuredUrl('deck')) {
    raw = await requestFeed('deck', id);
  } else if (approved && moxfieldMatchesProfile(approved, PROFILE)) {
    const data = await request(moxfieldDeckUrl(id), true);
    try { raw = normalizeMoxfieldDeck(data, id, approved); }
    catch (error) { throw new SourceError(error instanceof Error ? error.message : 'Moxfield deck could not be normalized.'); }
  } else {
    throw new SourceError('No approved deck source is configured.');
  }
  return validateSnapshot(raw);
}

function validateSnapshot(raw: unknown): Snapshot {
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success) throw new SourceError('Approved deck response does not match the required snapshot format.');
  const snapshot = parsed.data;
  const complete = new Set(snapshot.completeBoards);
  if (complete.size !== snapshot.completeBoards.length || (snapshot.colorIdentity && new Set(snapshot.colorIdentity).size !== snapshot.colorIdentity.length)) {
    throw new SourceError('Approved deck response contains duplicate coverage or colors.');
  }
  if ((complete.has('decklist') || snapshot.cards.some(card => card.board === 'decklist'))
      && (complete.has('main') || complete.has('commander') || snapshot.cards.some(card => card.board === 'main' || card.board === 'commander'))) {
    throw new SourceError('Approved deck response mixes an unseparated deck list with separate main or commander boards.');
  }
  const required = snapshot.cards.filter(card => (card.board === 'decklist' || card.board === 'main') && complete.has(card.board));
  if (!required.length) throw new SourceError('Approved deck response must contain a complete, nonempty deck list or main deck.');
  let quantity = 0;
  const seen = new Set<string>();
  for (const card of snapshot.cards) {
    quantity += card.quantity;
    const key = printingRowKey(card);
    if (seen.has(key)) throw new SourceError('Approved deck response contains ambiguous duplicate cards.');
    if (card.tags) {
      const distinct = new Set(card.tags);
      if (distinct.size !== card.tags.length) card.tags = [...distinct];
    }
    seen.add(key);
  }
  if (quantity > MAX_QUANTITY) throw new SourceError('Approved deck response exceeds the quantity limit.');
  // A readable deck list is still current when the feed cannot supply all primary tags.
  if (snapshot.cards.some(card => (card.board === 'main' || card.board === 'commander' || card.board === 'decklist') && card.tags === null)) snapshot.tagScope = null;
  return snapshot;
}

export async function fetchFavorites(): Promise<DeckSummary[]> {
  const approved = directMoxfieldProfile();
  if (!approved || !moxfieldMatchesProfile(approved, PROFILE)) throw new SourceError('No approved Favorites source is configured.');
  const raw = await request(moxfieldFavoritesUrl(approved), true);
  try { return normalizeMoxfieldFavorites(raw, approved); }
  catch (error) { throw new SourceError(error instanceof Error ? error.message : 'Moxfield Favorites could not be read.'); }
}

function validateAccountProfile(profile: string): string {
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(profile) || !/[A-Za-z0-9]/.test(profile)) throw new SourceError('Moxfield profile is invalid.');
  return profile;
}

export async function fetchAccountInventoryPage(profile: string, page: number): Promise<AccountInventoryPage> {
  validateAccountProfile(profile);
  if (!Number.isInteger(page) || page < 1 || page > 100) throw new SourceError('Moxfield listing page is invalid.');
  const raw = await request(moxfieldListingUrl(profile, page), true);
  try { return normalizeMoxfieldPage(raw, profile, page); }
  catch (error) { throw new SourceError(error instanceof Error ? error.message : 'Moxfield listing could not be normalized.'); }
}

export async function fetchAccountFavorites(profile: string): Promise<DeckSummary[]> {
  validateAccountProfile(profile);
  const raw = await request(moxfieldFavoritesUrl(profile), true);
  try { return normalizeMoxfieldFavorites(raw, profile); }
  catch (error) { throw new SourceError(error instanceof Error ? error.message : 'Moxfield Favorites could not be read.'); }
}

export async function fetchAccountDeck(profile: string, id: string): Promise<Snapshot> {
  validateAccountProfile(profile);
  if (!idSchema.safeParse(id).success) throw new SourceError('Deck ID is invalid.');
  const raw = await request(moxfieldDeckUrl(id), true);
  let snapshot: Snapshot;
  try { snapshot = normalizeMoxfieldDeck(raw, id, profile, true); }
  catch (error) { throw new SourceError(error instanceof Error ? error.message : 'Moxfield deck could not be normalized.'); }
  return validateSnapshot(snapshot);
}

export async function fetchProfile(profile = PROFILE, beforeNextPage?: () => Promise<void>): Promise<DeckSummary[]> {
  const approved = directMoxfieldProfile();
  if (!configuredUrl('profile', profile) && approved && moxfieldMatchesProfile(approved, profile)) {
    const decks: DeckSummary[] = [];
    const observed = new Set<string>();
    let total = 0;
    let pages = 1;
    for (let page = 1; page <= pages; page++) {
      if (page > 1) {
        if (!beforeNextPage) throw new SourceError('Paginated Moxfield discovery must run through the sync scheduler.');
        await beforeNextPage();
      }
      const data = await request(moxfieldListingUrl(approved, page), true);
      try {
        const listing = normalizeMoxfieldPage(data, approved, page);
        if (page === 1) {
          total = listing.totalResults;
          pages = listing.totalPages;
        }
        if (listing.totalResults !== total || listing.totalPages !== pages || listing.observedIds.some(id => observed.has(id))) {
          throw new Error('Moxfield listing changed during discovery; previous listings were retained.');
        }
        for (const id of listing.observedIds) observed.add(id);
        decks.push(...listing.decks.map(({ id, name }) => ({ id, name })));
      } catch (error) {
        throw new SourceError(error instanceof Error ? error.message : 'Moxfield listing could not be normalized.');
      }
    }
    return decks;
  }
  const parsed = summariesSchema.safeParse(await requestFeed('profile', undefined, profile));
  if (!parsed.success) throw new SourceError('Approved profile response must be a complete array of deck IDs and names.');
  const seen = new Set<string>();
  for (const deck of parsed.data) {
    if (seen.has(deck.id)) throw new SourceError('Approved profile response contains duplicate deck IDs.');
    seen.add(deck.id);
  }
  return parsed.data;
}
