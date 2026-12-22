import { setTimeout as sleep } from 'node:timers/promises';
import type { Card, Snapshot } from './types';
import { isScryfallThumbnail, normalizePrintingName as normalizeName, primaryCards, printingLookupKey as key } from './snapshot';

const COLLECTION_URL = 'https://api.scryfall.com/cards/collection';
const BATCH_SIZE = 75;
// Collection endpoint: https://scryfall.com/docs/api/cards/collection (2 requests/sec).
// Serialize across imports too, staying below both this and the general 10 requests/sec limit.
const REQUEST_INTERVAL_MS = 550;
const REQUEST_TIMEOUT_MS = 10_000;
let queue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

type Dependencies = { fetch?: typeof fetch; wait?: (ms: number) => Promise<void>; cachedCards?: readonly Card[]; now?: () => Date; maxLookups?: number };
type RecordValue = Record<string, unknown>;
type Metadata = { manaCost?: string; typeLine?: string; manaValue?: number; modalLand?: boolean };
const record = (value: unknown): value is RecordValue => typeof value === 'object' && value !== null && !Array.isArray(value);
const typeLine = (value: unknown): string | undefined => typeof value === 'string' && value.trim() && value.length <= 500 ? value : undefined;
// Empty is a known absence of mana cost, distinct from missing/null metadata.
const manaCost = (value: unknown): string | undefined => typeof value === 'string' && (value === '' || /^(?:\{[^{}\s]+\})+(?:\s*\/\/\s*(?:\{[^{}\s]+\})+)*$/.test(value)) ? value : undefined;
const completeMetadata = (card: Card) => card.manaCost != null && card.typeLine != null && card.manaValue != null;
const manaValueOf = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

export function canonicalCardMetadata(card: RecordValue, selectedName?: string): Metadata {
  const faces = Array.isArray(card.card_faces) && card.card_faces.every(record) ? card.card_faces : [];
  const manaValue = manaValueOf(card.cmc);
  // Reversible cards are independent faces. A repeated name is usable only
  // when the matching faces agree about the card's gameplay metadata.
  if (card.layout === 'reversible_card') {
    if (selectedName === undefined) return {};
    const name = normalizeName(selectedName);
    let metadata: Metadata | undefined;
    for (const face of faces) {
      if (typeof face.name !== 'string' || normalizeName(face.name) !== name) continue;
      const next = { manaCost: manaCost(face.mana_cost), typeLine: typeLine(face.type_line), manaValue: manaValueOf(face.cmc) };
      if (metadata && (metadata.manaCost !== next.manaCost || metadata.typeLine !== next.typeLine || metadata.manaValue !== next.manaValue)) return {};
      metadata = next;
    }
    return metadata ?? {};
  }
  // Scryfall's top-level cmc is canonical for split/room/adventure and front/back layouts.
  // Never derive mana value from mana symbols or rules text.
  const frontLayouts = ['transform', 'modal_dfc', 'flip', 'double_faced_token', 'adventure', 'meld', 'prepare'];
  const mergedLayouts = ['split', 'aftermath', 'room'];
  const combinedType = typeLine(card.type_line);
  if (frontLayouts.includes(String(card.layout))) {
    const [front, back] = combinedType?.split(' // ', 2) ?? [];
    let modalLand = card.layout !== 'modal_dfc' ? false : undefined;
    if (card.layout === 'modal_dfc') {
      const backType = typeLine(faces[1]?.type_line) ?? back;
      if (backType) modalLand = /(?:^|\s)Land(?:\s|$)/.test(backType.split('—', 1)[0]);
    }
    return {
      manaCost: manaCost(faces[0]?.mana_cost) ?? manaCost(card.mana_cost),
      typeLine: typeLine(faces[0]?.type_line) ?? front,
      manaValue,
      ...(modalLand === undefined ? {} : { modalLand }),
    };
  }
  const result: Metadata = { manaCost: manaCost(card.mana_cost), typeLine: combinedType, manaValue };
  if ((card.layout === 'normal' || mergedLayouts.includes(String(card.layout)))
    && ((typeof card.name === 'string' && card.name.includes('/')) || faces.length > 1)) {
    result.modalLand = false;
  }
  if (mergedLayouts.includes(String(card.layout)) && faces.length > 1) {
    const costs = faces.map(face => manaCost(face.mana_cost));
    const types = faces.map(face => typeLine(face.type_line));
    if (result.manaCost === undefined && costs.every(cost => cost !== undefined)) result.manaCost = costs.filter(cost => cost !== '').join(' // ');
    if (result.typeLine === undefined && types.every(type => type !== undefined)) result.typeLine = [...new Set(types)].join(' // ');
  } else if (faces.length) {
    result.manaCost ??= manaCost(faces[0].mana_cost);
    result.typeLine ??= typeLine(faces[0].type_line);
  }
  return result;
}

function matchesName(card: Card, result: RecordValue): boolean {
  const names: unknown[] = [result.name];
  if (Array.isArray(result.card_faces)) {
    const faces = result.card_faces.filter(record);
    names.push(...faces.map(face => face.name));
    if (faces.every(face => typeof face.name === 'string')) names.push(faces.map(face => face.name).join(' // '));
  }
  return names.some(name => typeof name === 'string' && normalizeName(name) === normalizeName(card.name));
}

function cardThumbnail(result: RecordValue, name: string) {
  if (result.image_status === 'missing' || result.image_status === 'placeholder') return undefined;
  const thumbnail = (images: unknown) => {
    if (!record(images)) return undefined;
    return isScryfallThumbnail(images.thumb) ? images.thumb : isScryfallThumbnail(images.small) ? images.small : undefined;
  };
  const single = thumbnail(result.image_uris);
  if (single || !Array.isArray(result.card_faces)) return single;
  const normalized = normalizeName(name);
  const face = result.card_faces.find(face => record(face) && typeof face.name === 'string' && normalizeName(face.name) === normalized);
  const selected = face ?? result.card_faces[0]; // Combined names show the front face.
  return record(selected) ? thumbnail(selected.image_uris) : undefined;
}

async function lookup(identifiers: { set: string; collector_number: string }[], dependencies: Dependencies): Promise<unknown> {
  const pending = queue.then(async () => {
    const delay = REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt);
    if (delay > 0) await (dependencies.wait ?? sleep)(delay);
    lastRequestAt = Date.now();
    const response = await (dependencies.fetch ?? fetch)(COLLECTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'MTG-Stats/1.0 (card metadata enrichment)' },
      // Printing identifiers only: never transmit deck/profile names, tags, or even card names.
      body: JSON.stringify({ identifiers }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('Card metadata unavailable');
    return response.json();
  });
  queue = pending.catch(() => undefined);
  return pending;
}

function scryfallPriceCents(value: unknown): number | undefined {
  // Decimal strings only, parsed directly into cents: no binary floating point rounding.
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value)) return undefined;
  const [dollars, fraction = ''] = value.split('.');
  const cents = Number(dollars) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

function selectedPrice(card: Card, result: RecordValue, asOf: string): Card['priceUsd'] {
  const finish = card.printing?.finish;
  if (!finish || !record(result.prices) || result.digital === true) return undefined;
  if (Array.isArray(result.games) && !result.games.includes('paper')) return undefined;
  const cents = scryfallPriceCents(result.prices[finish === 'nonfoil' ? 'usd' : finish === 'foil' ? 'usd_foil' : 'usd_etched']);
  if (cents !== undefined) return { cents, asOf };
  // Keep the preferred vendor's fallback unless Scryfall has the exact foil quote.
  if (finish !== 'foil' || card.priceUsd !== undefined) return undefined;
  const fallback = scryfallPriceCents(result.prices.usd);
  return fallback === undefined ? undefined : { cents: fallback, asOf, fallbackFinish: 'nonfoil' };
}

/** Server-side, best-effort enrichment; unavailable metadata never prevents an import. */
export async function enrichCardMetadata(snapshot: Snapshot, dependencies: Dependencies = {}): Promise<Snapshot> {
  const cached = new Map<string, Card>();
  for (const card of dependencies.cachedCards ?? []) {
    if (card.printing && (card.manaCost != null || card.typeLine != null || card.manaValue != null || card.thumbnailUrl)) {
      cached.set(key(card.printing.set, card.printing.collector), card);
    }
  }
  let changed = false;
  const withCached = cached.size === 0 ? snapshot.cards : snapshot.cards.map(card => {
    if (!card.printing || (completeMetadata(card) && card.thumbnailUrl && (card.modalLand !== undefined || !card.name.includes('/')))) return card;
    const previous = cached.get(key(card.printing.set, card.printing.collector));
    if (!previous || normalizeName(card.name) !== normalizeName(previous.name)) return card;
    const manaCost = card.manaCost ?? previous.manaCost;
    const typeLine = card.typeLine ?? previous.typeLine;
    const manaValue = card.manaValue ?? previous.manaValue;
    const thumbnailUrl = card.thumbnailUrl ?? previous.thumbnailUrl;
    const modalLand = card.modalLand ?? previous.modalLand;
    if (manaCost === card.manaCost && typeLine === card.typeLine && manaValue === card.manaValue && thumbnailUrl === card.thumbnailUrl && modalLand === card.modalLand) return card;
    changed = true;
    return { ...card, manaCost, typeLine, manaValue, ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
      ...(modalLand === undefined ? {} : { modalLand }) };
  });
  const primary = new Set(primaryCards({ ...snapshot, cards: withCached }) ?? []);
  const needsPrice = (card: Card) => primary.has(card) && card.printing?.finish != null
    && (card.priceUsd === undefined || card.priceUsd.fallbackFinish === 'nonfoil');
  const needsThumbnail = (card: Card) => primary.has(card) && card.thumbnailUrl === undefined;
  // Older snapshots already have front-face types. Recheck primary multi-face printings whose land option wasn't saved.
  const needsLandFace = (card: Card) => primary.has(card) && card.modalLand === undefined && card.name.includes('/');
  const identifiers = new Map<string, { set: string; collector_number: string }>();
  for (const card of withCached) {
    if (completeMetadata(card) && !needsPrice(card) && !needsThumbnail(card) && !needsLandFace(card)) continue;
    const printing = card.printing;
    if (!printing || !printing.set.trim() || !printing.collector.trim()) continue;
    const set = printing.set.toLowerCase();
    const id = key(set, printing.collector);
    if (dependencies.maxLookups !== undefined && identifiers.size >= dependencies.maxLookups && !identifiers.has(id)) continue;
    identifiers.set(id, { set, collector_number: printing.collector });
  }
  if (!identifiers.size) return changed ? { ...snapshot, cards: withCached } : snapshot;
  const requested = [...identifiers.values()];
  const found = new Map<string, { card: RecordValue; asOf: string }>();
  for (let start = 0; start < requested.length; start += BATCH_SIZE) {
    const batch = requested.slice(start, start + BATCH_SIZE);
    try {
      const response = await lookup(batch, dependencies);
      if (!record(response) || response.object !== 'list' || !Array.isArray(response.data) || response.has_more === true || (response.not_found !== undefined && !Array.isArray(response.not_found))) break;
      const asOf = (dependencies.now?.() ?? new Date()).toISOString();
      const missing = new Set<string>();
      for (const item of (response.not_found ?? []) as unknown[]) {
        if (record(item) && typeof item.set === 'string' && typeof item.collector_number === 'string') missing.add(key(item.set, item.collector_number));
      }
      const batchKeys = new Set(batch.map(item => key(item.set, item.collector_number)));
      for (const item of response.data) {
        if (!record(item) || item.object !== 'card' || typeof item.set !== 'string' || typeof item.collector_number !== 'string') continue;
        const id = key(item.set, item.collector_number);
        if (batchKeys.has(id) && !missing.has(id)) found.set(id, { card: item, asOf });
      }
    } catch {
      // An outage, access denial, rate limit, or malformed body leaves remaining metadata unknown.
      break;
    }
  }
  const cards = withCached.map(card => {
    if (!card.printing || (completeMetadata(card) && !needsPrice(card) && !needsThumbnail(card) && !needsLandFace(card))) return card;
    const retrieved = found.get(key(card.printing.set, card.printing.collector));
    if (!retrieved || !matchesName(card, retrieved.card)) return card;
    const metadata = canonicalCardMetadata(retrieved.card, card.name);
    const priceUsd = needsPrice(card) ? selectedPrice(card, retrieved.card, retrieved.asOf) : undefined;
    const thumbnailUrl = needsThumbnail(card) ? cardThumbnail(retrieved.card, card.name) : undefined;
    if ((card.manaCost != null || metadata.manaCost === undefined)
        && (card.typeLine != null || metadata.typeLine === undefined)
        && (card.manaValue != null || metadata.manaValue === undefined)
        && (card.modalLand !== undefined || metadata.modalLand === undefined)
        && priceUsd === undefined && thumbnailUrl === undefined) return card;
    changed = true;
    return {
      ...card, manaCost: card.manaCost ?? metadata.manaCost,
      typeLine: card.typeLine ?? metadata.typeLine, manaValue: card.manaValue ?? metadata.manaValue,
      ...(card.modalLand === undefined && metadata.modalLand !== undefined ? { modalLand: metadata.modalLand } : {}),
      ...(priceUsd === undefined ? {} : { priceUsd }),
      ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
    };
  });
  return changed ? { ...snapshot, cards } : snapshot;
}
