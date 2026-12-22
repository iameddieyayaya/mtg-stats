import { BOARD_NAMES, BOARDS, CARD_KINGDOM_PRICE_VENDOR, CARD_TYPES, COLORS, COUNT_ROLES, DEVOTION_COLORS, SCORED_ROLES, SCORE_LABELS, TAG_COLUMNS, deckLabel, isScoredRole, normalizeTag, type Card, type ManaColor, type PriceMarket, type ScoredRole, type Settings, type Snapshot, type TagColumn, type TrackedDeck, type WeightedTag } from './types';
import { normalizePrintingName, primaryCards } from './snapshot';

type Value = string | number | null;
type Column = { id: string; label: string; group: 'Deck Info' | 'Devotion' | 'Card Types' | 'Moxfield Tags'; numeric?: boolean; aggregate?: 'sum' | 'mean' | 'median'; optional?: boolean };
export const SYNC_STATUSES = ['Paused', 'Refresh failed', 'Synced', 'Imported', 'No snapshot'] as const;
type SyncStatus = typeof SYNC_STATUSES[number];
type PriceCoverage = { pricedCopies: number; totalCopies: number | null; partial: boolean };
type PriceContributor = { card: Card; unitCents: number; totalCents: number; source: string; fallbackFinish?: 'nonfoil' };
export type AnalyticsRow = { id: string; values: Record<string, Value>; colorIdentity: ManaColor[] | null; syncStatus: SyncStatus; curve: number[] | null; pricing: PriceCoverage };
type FavoriteCard = Pick<Card, 'name' | 'thumbnailUrl'>;
type FavoriteCardMembership = FavoriteCard & { deckIds: string[] };
type FavoriteIdentity = { identity: string; name: string; basicLand: boolean; deckIds: string[]; nonland?: FavoriteCardMembership };
export type FavoriteCardIndex = { cards: FavoriteIdentity[]; primaryDeckIds: string[]; completeDeckIds: string[] };
export type SharedFavoriteCards = { entries: (FavoriteCard & { deckCount: number })[]; completeDecks: number };
export const CURVE_BINS = ['0', '1', '2', '3', '4', '5', '6', '7+'] as const;
export type MetricStats = { known: number; min: number | null; max: number | null; median: number | null };

const comparisonTypes = { Creature: 'Creatures', Sorcery: 'Sorceries', Instant: 'Instants', Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands' } as const;

export const COLUMNS: Column[] = [
  { id: 'name', label: 'Deck', group: 'Deck Info' },
  { id: 'identity', label: 'Commander Color Identity', group: 'Deck Info' },
  { id: 'source', label: 'Snapshot Source', group: 'Deck Info', optional: true },
  { id: 'syncStatus', label: 'Sync Status', group: 'Deck Info', optional: true },
  { id: 'deckCopies', label: 'Deck Copies', group: 'Deck Info', numeric: true, aggregate: 'median', optional: true },
  { id: 'price', label: 'Deck Price (USD)', group: 'Deck Info', numeric: true, aggregate: 'sum' },
  { id: 'mvWithoutLands', label: 'Avg. Mana Value (Without Lands)', group: 'Deck Info', numeric: true, aggregate: 'mean' },
  { id: 'mvWithLands', label: 'Avg. Mana Value (With Lands)', group: 'Deck Info', numeric: true, aggregate: 'mean', optional: true },
  { id: 'power', label: 'Estimated Power', group: 'Deck Info', numeric: true, aggregate: 'median' },
  { id: 'bracket', label: 'Commander Bracket', group: 'Deck Info', numeric: true },
  { id: 'strategy', label: 'Strategy', group: 'Deck Info', optional: true },
  ...BOARDS.filter(board => board !== 'decklist').map(id => ({ id, label: BOARD_NAMES[id], group: 'Deck Info' as const, numeric: true, aggregate: 'median' as const, optional: true })),
  ...['Rank', 'Uniqueness'].map(label => ({ id: label.toLowerCase(), label, group: 'Deck Info' as const, numeric: true, optional: true })),
  ...Object.entries(comparisonTypes).map(([type, label]) => ({ id: `type${type}`, label, group: 'Card Types' as const, numeric: true, aggregate: 'median' as const })),
  ...TAG_COLUMNS.map(id => ({ id, label: isScoredRole(id) ? SCORE_LABELS[id] : id, group: 'Moxfield Tags' as const, numeric: true, aggregate: 'median' as const, optional: !isScoredRole(id) && !COUNT_ROLES.some(role => role === id) })),
  ...DEVOTION_COLORS.map(color => ({ id: `devotion${color}`, label: `${color} Devotion`, group: 'Devotion' as const, numeric: true, aggregate: 'median' as const, optional: true })),
];
export const DEFAULT_COLUMNS = COLUMNS.filter(column => !column.optional);

export const activeSnapshot = (deck: TrackedDeck) => deck.remoteSnapshot ?? deck.importedSnapshot;

// Only canonical cost symbols count: rules text and color identity are not costs.
function manaSymbols(cost: string | null | undefined): string[] | null {
  if (typeof cost !== 'string') return null;
  if (cost === '') return [];
  const symbols: string[] = [];
  for (const face of cost.split(' // ')) {
    if (!/^(?:\{(?:\d+|[WUBRGCSXYZ∞]|H[WUBRG]|[WUBRGC]\/[WUBRGC](?:\/P)?|[WUBRGC]\/P|2\/[WUBRG])\})+$/.test(face)) return null;
    symbols.push(...face.match(/\{[^}]+\}/g)!);
  }
  return symbols;
}

const TYPE_WORDS = new Set([
  ...CARD_TYPES, 'Kindred', 'Tribal', 'Conspiracy', 'Dungeon', 'Plane',
  'Phenomenon', 'Scheme', 'Vanguard', 'Basic', 'Legendary', 'Snow', 'World',
  'Ongoing', 'Elite', 'Host',
]);
const BASE_TYPES = new Set([...CARD_TYPES, 'Kindred', 'Tribal', 'Conspiracy', 'Dungeon', 'Plane', 'Phenomenon', 'Scheme', 'Vanguard']);

function cardTypes(typeLine: string | null | undefined): Set<string> | null {
  if (typeof typeLine !== 'string' || !typeLine.trim()) return null;
  const types = new Set<string>();
  for (const face of typeLine.split(' // ')) {
    const words = face.split('—')[0].trim().split(/\s+/);
    if (!words.every(word => TYPE_WORDS.has(word)) || !words.some(word => BASE_TYPES.has(word))) return null;
    for (const word of words) types.add(word);
  }
  return types;
}

type ManaScope = { average: number | null; curve: number[] | null; copies: number | null };
const newManaScope = (complete: boolean) => ({ complete, known: complete, copies: 0, total: 0, curve: Array<number>(CURVE_BINS.length).fill(0) });

function observeMana(scope: ReturnType<typeof newManaScope>, quantity: number, value: number | null | undefined) {
  scope.copies += quantity;
  if (value == null || !Number.isFinite(value) || value < 0 || !Number.isFinite(value * quantity)) {
    scope.known = false;
    return;
  }
  scope.total += value * quantity;
  scope.curve[Math.min(Math.floor(value), CURVE_BINS.length - 1)] += quantity;
}

function finishMana({ complete, known, copies, total, curve }: ReturnType<typeof newManaScope>): ManaScope {
  return {
    average: known && copies > 0 && Number.isFinite(total) ? total / copies : null,
    curve: known ? curve : null,
    copies: complete ? copies : null,
  };
}

function primaryMetrics(cards: Card[] | null) {
  const devotion = Object.fromEntries(DEVOTION_COLORS.map(color => [`devotion${color}`, 0]));
  const types = Object.fromEntries(CARD_TYPES.map(type => [`type${type}`, 0]));
  let knownDevotion = Boolean(cards);
  let knownTypes = Boolean(cards);
  const withLands = newManaScope(Boolean(cards));
  const withoutLands = newManaScope(Boolean(cards));
  for (const card of cards ?? []) {
    const validQuantity = Number.isSafeInteger(card.quantity) && card.quantity > 0;
    const symbols = manaSymbols(card.manaCost);
    const words = cardTypes(card.typeLine);
    if (!symbols || !validQuantity) knownDevotion = false;
    if (!words || !validQuantity) knownTypes = false;
    if (validQuantity) observeMana(withLands, card.quantity, card.manaValue);
    else withLands.complete = withLands.known = false;
    if (!words || !validQuantity) withoutLands.complete = withoutLands.known = false;
    else if (!words.has('Land')) observeMana(withoutLands, card.quantity, card.manaValue);
    if (symbols && validQuantity) {
      for (const symbol of symbols) {
        for (const color of COLORS) {
          if (symbol.includes(color)) devotion[`devotion${color}`] += card.quantity;
        }
        if (symbol === '{C}') devotion.devotionC += card.quantity;
      }
    }
    if (words && validQuantity) {
      for (const type of CARD_TYPES) {
        if (words.has(type) || (type === 'Land' && card.modalLand === true)) types[`type${type}`] += card.quantity;
      }
    }
  }
  const values: Record<string, number | null> = Object.fromEntries([
    ...Object.entries(devotion).map(([id, count]) => [id, knownDevotion ? count : null]),
    ...Object.entries(types).map(([id, count]) => [id, knownTypes ? count : null]),
  ]);
  return { values, mana: { withLands: finishMana(withLands), withoutLands: finishMana(withoutLands) } };
}

export function manaDetails(snapshot: Snapshot | null) {
  return primaryMetrics(snapshot && primaryCards(snapshot)).mana;
}

type TagSettings = Pick<Settings, 'mappings' | 'scoringRules'>;
type TagContributor = Card & { matched: WeightedTag[]; chosen: WeightedTag; contribution: number; conflict: boolean };
type TagBreakdown = { value: number | null; cards: TagContributor[] };

// Configured weights have at most two decimal places. Add hundredths before
// dividing so scores and formulas do not display floating-point artifacts.
const pointScale = 100;
const pointUnits = (points: number) => Math.round(points * pointScale);

function tagBreakdowns<T extends TagColumn>(snapshot: Snapshot | null, primary: Card[] | null, { mappings, scoringRules }: TagSettings, includeCards: boolean, requested: readonly T[]) {
  const scope = snapshot?.tagScope && primary?.every(card => card.tags !== null) ? snapshot.tagScope : null;
  const columns = {} as Record<T, TagBreakdown>;
  for (const key of requested) {
    const column: TagColumn = key;
    const scored = isScoredRole(column);
    const weights = scored
      ? new Map(scoringRules[column]?.map(({ tag, weight }) => [normalizeTag(tag), weight]))
      : new Map(mappings[column].map(tag => [normalizeTag(tag), 1]));
    const cards: TagContributor[] = [];
    let total = 0;
    if (!scope || !primary || !weights.size) {
      columns[key] = { value: null, cards };
      continue;
    }
    // The default Plan and Flavor mappings are prefixes; custom labels stay exact.
    const prefix = column === 'Plan' ? 'p-' : column === 'Flavor' ? 'f-' : null;
    const matchPrefix = prefix !== null && weights.has(prefix) ? prefix : null;
    for (const card of primary) {
      let chosenWeight: number | undefined;
      let chosenTag = '';
      let firstKey: string | undefined;
      let conflict = false;
      let matched: WeightedTag[] | undefined;
      for (const tag of card.tags ?? []) {
        const key = normalizeTag(tag);
        const weight = weights.get(key) ?? (matchPrefix && key.startsWith(matchPrefix) ? 1 : undefined);
        if (weight === undefined) continue;
        if (chosenWeight === undefined || weight > chosenWeight) {
          chosenWeight = weight;
          chosenTag = tag;
        }
        if (includeCards) {
          (matched ??= []).push({ tag, weight });
          firstKey ??= key;
          if (scored && firstKey !== key) conflict = true;
        }
      }
      if (chosenWeight === undefined) continue;
      const contribution = card.quantity * pointUnits(chosenWeight);
      total += contribution;
      if (matched) cards.push({ ...card, matched, chosen: { tag: chosenTag, weight: chosenWeight }, contribution: contribution / pointScale, conflict });
    }
    columns[key] = { value: total / pointScale, cards };
  }
  return { columns, scope };
}

export function tagDetails(deck: TrackedDeck, settings: TagSettings) {
  const snapshot = activeSnapshot(deck);
  const details = tagBreakdowns(snapshot, snapshot && primaryCards(snapshot), settings, true, TAG_COLUMNS);
  const source = details.scope ? deck.remoteSnapshot ? 'Approved feed' : 'Owner export' : null;
  return { ...details, source };
}

export const ROLE_MANA_BUCKETS = [...CURVE_BINS, 'Lands', 'Unknown mana value'] as const;
type RoleManaContributor = Pick<TagContributor, 'name' | 'quantity' | 'matched' | 'chosen' | 'contribution'>;
type RoleManaBucket = { points: number; cards: RoleManaContributor[] };
type RoleManaCurve = { value: null; buckets: null; early: null } | {
  value: number;
  buckets: RoleManaBucket[];
  early: { points: number; fraction: number } | null;
};

export function roleManaCurve(deck: TrackedDeck, settings: TagSettings, role: ScoredRole): RoleManaCurve {
  const snapshot = activeSnapshot(deck);
  const { value, cards } = tagBreakdowns(snapshot, snapshot && primaryCards(snapshot), settings, true, [role]).columns[role];
  if (value === null) return { value: null, buckets: null, early: null };

  const lands = CURVE_BINS.length;
  const buckets = ROLE_MANA_BUCKETS.map((): RoleManaBucket => ({ points: 0, cards: [] }));
  let earlyUnits = 0;
  for (const { typeLine, manaValue, name, quantity, matched, chosen, contribution } of cards) {
    const index = cardTypes(typeLine)?.has('Land') ? lands
      : manaValue != null && Number.isFinite(manaValue) && manaValue >= 0 ? Math.min(Math.floor(manaValue), lands - 1)
      : lands + 1;
    const bucket = buckets[index];
    const units = pointUnits(contribution);
    bucket.points += units;
    bucket.cards.push({ name, quantity, matched, chosen, contribution });
    if (index <= 2) earlyUnits += units;
  }
  for (const bucket of buckets) bucket.points /= pointScale;
  return { value, buckets, early: value === 0 ? null : { points: earlyUnits / pointScale, fraction: earlyUnits / pointUnits(value) } };
}

export function scoreFormula({ value, cards }: TagBreakdown): string | null {
  if (value === null) return null;
  if (!cards.length) return '0';
  const copiesByWeight = new Map<number, number>();
  for (const { quantity, chosen: { weight } } of cards) {
    copiesByWeight.set(weight, (copiesByWeight.get(weight) ?? 0) + quantity);
  }
  const terms = [...copiesByWeight].sort(([a], [b]) => b - a).map(([weight, quantity]) => `(${quantity} × ${weight})`);
  return `${terms.join(' + ')} = ${value}`;
}

function priceBreakdown(snapshot: Snapshot | null, primary: Card[] | null, includeContributors: boolean, market: PriceMarket) {
  let cents = 0;
  let pricedCopies = 0;
  let totalCopies = 0;
  let asOf: string | null = null;
  let source: string | null = null;
  const contributors: PriceContributor[] = [];
  const unpriced: Card[] = [];
  if (!primary || !primary.every(card => Number.isSafeInteger(card.quantity) && card.quantity > 0)) {
    return { cents: null, pricedCopies, totalCopies: null, source, asOf, partial: false, reported: false, contributors, unpriced };
  }
  const cardKingdom = market === 'card-kingdom';
  const reported = snapshot?.price;
  const reportedCents = reported ? Math.round(reported.amount * 100) : NaN;
  if (reported?.basis === 'primary-selected-printings' && reported.currency === 'USD' && reported.vendor
      && /\bcard kingdom\b/i.test(reported.vendor) === cardKingdom
      && reported.asOf && Number.isFinite(Date.parse(reported.asOf)) && Number.isSafeInteger(reportedCents) && reportedCents >= 0) {
    totalCopies = primary.reduce((copies, card) => copies + card.quantity, 0);
    return { cents: reportedCents, pricedCopies: totalCopies, totalCopies, source: reported.vendor, asOf: reported.asOf, partial: false, reported: true, contributors, unpriced };
  }
  for (const card of primary) {
    totalCopies += card.quantity;
    const saved = card.priceUsd;
    const legacyCardKingdom = saved?.vendor === CARD_KINGDOM_PRICE_VENDOR;
    const quote = cardKingdom ? card.cardKingdomPriceUsd ?? (legacyCardKingdom ? saved : undefined) : legacyCardKingdom ? undefined : saved;
    const totalCents = (quote?.cents ?? NaN) * card.quantity;
    if (!card.printing?.finish || !quote || !Number.isSafeInteger(quote.cents) || quote.cents < 0
        || !Number.isFinite(Date.parse(quote.asOf)) || !Number.isSafeInteger(cents + totalCents)) {
      if (includeContributors) unpriced.push(card);
      continue;
    }
    cents += totalCents;
    pricedCopies += card.quantity;
    if (includeContributors) {
      const vendor = cardKingdom ? CARD_KINGDOM_PRICE_VENDOR : saved?.vendor ?? 'Scryfall';
      source = source === null || source === vendor ? vendor : 'Mixed sources';
      if (asOf === null || quote.asOf > asOf) asOf = quote.asOf;
      contributors.push({ card, unitCents: quote.cents, totalCents, source: vendor, ...(quote.fallbackFinish ? { fallbackFinish: quote.fallbackFinish } : {}) });
    }
  }
  if (includeContributors) contributors.sort((a, b) => b.totalCents - a.totalCents || a.card.name.localeCompare(b.card.name));
  return { cents: pricedCopies ? cents : null, pricedCopies, totalCopies, source, asOf, partial: pricedCopies > 0 && pricedCopies < totalCopies, reported: false, contributors, unpriced };
}

export function priceDetails(snapshot: Snapshot | null, market: PriceMarket = 'tcgplayer') {
  const details = priceBreakdown(snapshot, snapshot && primaryCards(snapshot), true, market);
  // With contributors, cents is the sum of their quotes, not a provider deck total.
  if (!details.contributors.length || details.cents === null) return { ...details, topFive: null };
  const entries = details.contributors.slice(0, 5);
  const subtotalCents = entries.reduce((sum, { totalCents }) => sum + totalCents, 0);
  return {
    ...details,
    topFive: {
      entries, subtotalCents, pricedSubtotalCents: details.cents,
      percentage: details.cents === 0 ? null : subtotalCents / details.cents * 100,
    },
  };
}

export function analyticsRow(deck: TrackedDeck, settings: TagSettings, market: PriceMarket = 'tcgplayer'): AnalyticsRow {
  const snapshot = activeSnapshot(deck);
  const colorIdentity = snapshot?.colorIdentity ?? null;
  const primary = snapshot && primaryCards(snapshot);
  const metrics = primaryMetrics(primary);
  const syncStatus: SyncStatus = deck.paused ? 'Paused' : deck.lastError ? 'Refresh failed' : deck.remoteSnapshot ? 'Synced' : deck.importedSnapshot ? 'Imported' : 'No snapshot';
  const { cents, pricedCopies, totalCopies, partial } = priceBreakdown(snapshot, primary, false, market);
  const tags = tagBreakdowns(snapshot, primary, settings, false, TAG_COLUMNS);
  const values: Record<string, Value> = {
    name: deckLabel(deck), identity: colorIdentity ? colorIdentity.join(' · ') || 'Colorless' : null,
    strategy: deck.strategy ?? snapshot?.strategy ?? null, rank: null,
    source: deck.remoteSnapshot ? 'Approved feed' : deck.importedSnapshot ? 'Text export' : null,
    syncStatus,
    price: cents,
    mvWithLands: metrics.mana.withLands.average,
    mvWithoutLands: metrics.mana.withoutLands.average,
    deckCopies: metrics.mana.withLands.copies,
    power: null, bracket: null, uniqueness: null,
    ...metrics.values,
  };
  for (const board of BOARDS) {
    if (board === 'decklist') continue;
    values[board] = snapshot?.completeBoards.includes(board)
      ? snapshot.cards.reduce((n, card) => n + (card.board === board ? card.quantity : 0), 0) : null;
  }
  for (const column of TAG_COLUMNS) values[column] = tags.columns[column].value;
  return { id: deck.id, values, colorIdentity, syncStatus, curve: metrics.mana.withoutLands.curve, pricing: { pricedCopies, totalCopies, partial } };
}

export type DeckComparisonScope = 'favorites' | 'all';

export function favoriteRows(decks: TrackedDeck[], settings: TagSettings, market: PriceMarket = 'tcgplayer', bracketFor?: (snapshot: Snapshot | null) => number | null, scope: DeckComparisonScope = 'favorites') {
  const rows: AnalyticsRow[] = [];
  let manaTotal = 0;
  let manaKnown = 0;
  for (const deck of decks) {
    if (scope === 'favorites' && !deck.isFavorite) continue;
    const row = analyticsRow(deck, settings, market);
    if (bracketFor) row.values.bracket = bracketFor(activeSnapshot(deck));
    rows.push(row);
    const mv = row.values.mvWithoutLands;
    if (deck.isFavorite && typeof mv === 'number') {
      manaTotal += mv;
      manaKnown++;
    }
  }
  if (!manaKnown) return rows;
  // F$10 is fixed to the full Favorites roster, even when the table is filtered.
  const favoriteMeanMv = manaTotal / manaKnown;
  for (const { values } of rows) {
    const { 'Card Draw': draw, Ramp: ramp, Removal: removal, Protection: protection, Plan: plan,
      Flavor: flavor, 'Win Cons': winCons, typeLand: lands, mvWithoutLands: mv } = values;
    if (typeof draw === 'number' && typeof ramp === 'number' && typeof removal === 'number'
        && typeof protection === 'number' && typeof plan === 'number' && typeof flavor === 'number'
        && typeof winCons === 'number' && typeof lands === 'number' && typeof mv === 'number') {
      values.power = (draw + 0.9 * ramp + 0.8 * removal + 0.7 * protection + plan + 0.75 * flavor + 1.5 * winCons + lands)
        * (5 + mv - favoriteMeanMv);
    }
  }
  return rows;
}

export function favoriteCardIndex(decks: readonly TrackedDeck[], scope: DeckComparisonScope = 'favorites'): FavoriteCardIndex {
  const byName = new Map<string, FavoriteIdentity>();
  const primaryDeckIds: string[] = [];
  const completeDeckIds: string[] = [];
  const seenDeckIds = new Set<string>();
  for (const deck of decks) {
    if ((scope === 'favorites' && !deck.isFavorite) || seenDeckIds.has(deck.id)) continue;
    seenDeckIds.add(deck.id);
    const snapshot = activeSnapshot(deck);
    const cards = snapshot && primaryCards(snapshot);
    if (!cards) continue;
    primaryDeckIds.push(deck.id);
    let complete = true;
    for (const card of cards) {
      const types = cardTypes(card.typeLine);
      if (!types) complete = false;
      const identity = normalizePrintingName(card.name);
      let entry = byName.get(identity);
      const land = types?.has('Land') ?? false;
      const basicLand = land && (types?.has('Basic') ?? false);
      if (!entry) {
        entry = { identity, name: card.name, basicLand, deckIds: [] };
        byName.set(identity, entry);
      } else if (basicLand) entry.basicLand = true;
      if (entry.deckIds.at(-1) !== deck.id) entry.deckIds.push(deck.id);
      if (types && !land) {
        const nonland = entry.nonland ??= { name: card.name, deckIds: [] };
        if (!nonland.thumbnailUrl && card.thumbnailUrl) nonland.thumbnailUrl = card.thumbnailUrl;
        if (nonland.deckIds.at(-1) !== deck.id) nonland.deckIds.push(deck.id);
      }
    }
    if (complete) completeDeckIds.push(deck.id);
  }
  const cards = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return { cards, primaryDeckIds, completeDeckIds };
}

export function dashboardAnalytics(decks: TrackedDeck[], settings: TagSettings, market: PriceMarket, bracketFor?: (snapshot: Snapshot | null) => number | null, scope: DeckComparisonScope = 'favorites') {
  return {
    rows: favoriteRows(decks, settings, market, bracketFor, scope),
    favoriteCards: favoriteCardIndex(decks, scope),
    roleManaByDeck: Object.fromEntries(decks.filter(deck => scope === 'all' || deck.isFavorite).map(deck => [
      deck.id, Object.fromEntries(SCORED_ROLES.map(role => [role, roleManaCurve(deck, settings, role)])),
    ])),
  };
}

export function sharedFavoriteCards(index: FavoriteCardIndex, rows: readonly Pick<AnalyticsRow, 'id'>[]): SharedFavoriteCards {
  const ids = new Set(rows.map(row => row.id));
  let completeDecks = 0;
  for (const id of index.completeDeckIds) {
    if (ids.has(id)) completeDecks++;
  }
  const entries: SharedFavoriteCards['entries'] = [];
  if (ids.size >= 2) {
    for (const { nonland } of index.cards) {
      if (!nonland || nonland.deckIds.length < 2) continue;
      const { name, thumbnailUrl, deckIds } = nonland;
      let deckCount = 0;
      for (const id of deckIds) {
        if (ids.has(id)) deckCount++;
      }
      if (deckCount >= 2) entries.push({ name, deckCount, ...(thumbnailUrl ? { thumbnailUrl } : {}) });
    }
    entries.sort((a, b) => b.deckCount - a.deckCount || a.name.localeCompare(b.name, 'en') ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  return { entries, completeDecks };
}

type OverlapCard = Pick<FavoriteIdentity, 'identity' | 'name'>;
type DeckOverlap = {
  leftId: string; rightId: string; complete: boolean;
  sharedCount: number; unionCount: number; percentage: number;
  shared: OverlapCard[]; leftOnly: OverlapCard[]; rightOnly: OverlapCard[];
};

export function favoriteDeckOverlaps(index: FavoriteCardIndex, selectedIds: readonly string[], includeBasicLands = false): DeckOverlap[] {
  const ids = [...new Set(selectedIds)];
  if (ids.length < 2) return [];
  const members = new Map(ids.map(id => [id, new Set<OverlapCard>()]));
  const primaryDeckIds = new Set(index.primaryDeckIds);
  for (const card of index.cards) {
    if (!includeBasicLands && card.basicLand) continue;
    for (const id of card.deckIds) members.get(id)?.add(card);
  }
  const pairs: DeckOverlap[] = [];
  for (const [i, leftId] of ids.entries()) {
    for (let j = i + 1; j < ids.length; j++) {
      const rightId = ids[j];
      const left = members.get(leftId)!;
      const right = members.get(rightId)!;
      const shared: OverlapCard[] = [];
      const leftOnly: OverlapCard[] = [];
      const rightOnly: OverlapCard[] = [];
      for (const card of left) (right.has(card) ? shared : leftOnly).push(card);
      for (const card of right) if (!left.has(card)) rightOnly.push(card);
      const sharedCount = shared.length;
      const unionCount = left.size + rightOnly.length;
      pairs.push({
        leftId, rightId, complete: primaryDeckIds.has(leftId) && primaryDeckIds.has(rightId),
        sharedCount, unionCount, percentage: unionCount === 0 ? 0 : sharedCount / unionCount * 100,
        shared, leftOnly, rightOnly,
      });
    }
  }
  return pairs;
}

const comparisonFilterKeys = ['search', 'color', 'status'] as const;
type RowFilters = Partial<Record<(typeof comparisonFilterKeys)[number], string>>;

function filterRows(rows: AnalyticsRow[], { search, color, status }: RowFilters) {
  const query = search?.trim().toLowerCase();
  return rows.filter(row =>
    (!query || ['name', 'strategy'].some(id => String(row.values[id] ?? '').toLowerCase().includes(query))) &&
    (!color || (color === 'unknown' ? row.colorIdentity === null : color === 'C' ? row.colorIdentity?.length === 0 :
      COLORS.some(candidate => candidate === color && row.colorIdentity?.includes(candidate)))) &&
    (!status || row.syncStatus === status));
}

function meanColumn(id: string) {
  return id === 'mvWithLands' || id === 'mvWithoutLands';
}

export function summarize(rows: AnalyticsRow[], metrics = medianMetrics(rows)): Record<string, Value> {
  return Object.fromEntries(COLUMNS.map(({ id, aggregate }) => {
    if (!aggregate) return [id, null];
    if (aggregate === 'median') return [id, metrics[id].median];
    let total = 0;
    let known = 0;
    for (const row of rows) {
      const value = row.values[id];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      total += value;
      known++;
    }
    return [id, !known ? null : aggregate === 'mean' ? total / known : total];
  }));
}

function numericStats(values: (Value | undefined)[], scored = false): MetricStats {
  const numbers = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  const known = numbers.length;
  const mid = Math.floor(known / 2);
  const median = !known ? null : known % 2 ? numbers[mid] : scored
    ? (pointUnits(numbers[mid - 1]) + pointUnits(numbers[mid])) / (2 * pointScale)
    : (numbers[mid - 1] + numbers[mid]) / 2;
  return {
    known,
    min: numbers[0] ?? null,
    max: numbers.at(-1) ?? null,
    median,
  };
}

export function metricStats(rows: AnalyticsRow[], id: string) {
  return numericStats(rows.map(row => row.values[id]), isScoredRole(id));
}

export function heatBand(value: Value, { min, max, median }: MetricStats) {
  if (typeof value !== 'number' || min === null || max === null || median === null || value === median) return 0;
  const distance = value < median ? (value - median) / (median - min) : (value - median) / (max - median);
  return distance < -0.5 ? -2 : distance < 0 ? -1 : distance > 0.5 ? 2 : 1;
}

const medianColumns = COLUMNS.filter(column => column.aggregate === 'median');

function medianMetrics(rows: AnalyticsRow[]) {
  return Object.fromEntries(medianColumns.map(({ id }) => [id, metricStats(rows, id)]));
}

export function comparisonBenchmark(rows: AnalyticsRow[]) {
  return {
    sample: rows.length,
    metrics: medianMetrics(rows),
    curve: CURVE_BINS.map((_, index) => numericStats(rows.map(row => row.curve?.[index]))),
  };
}

// Both adapters receive projected Favorites, never the saved card inventory.
type ComparisonRequest = { filters?: RowFilters; columnIds?: readonly string[] };

function comparisonRequest(query: URLSearchParams): ComparisonRequest {
  const filters: RowFilters = {};
  for (const key of comparisonFilterKeys) {
    const value = query.get(key);
    if (value !== null) filters[key] = value;
  }
  return { filters, columnIds: query.getAll('column') };
}

export function comparisonModel(favorites: AnalyticsRow[], request: ComparisonRequest | URLSearchParams = {}) {
  const { filters, columnIds } = request instanceof URLSearchParams ? comparisonRequest(request) : request;
  const rows = filters ? filterRows(favorites, filters) : favorites;
  const exact = columnIds?.length ? new Set(columnIds) : null;
  const columns = exact ? COLUMNS.filter(({ id }) => id === 'name' || exact.has(id)) : DEFAULT_COLUMNS;
  const priceCoverage = { pricedCopies: 0, totalCopies: 0 as number | null, partial: false, pricedDecks: 0, totalDecks: rows.length };
  const manaCoverage = { mvWithLands: 0, mvWithoutLands: 0 };
  for (const row of rows) {
    const { pricedCopies, totalCopies, partial } = row.pricing;
    priceCoverage.pricedCopies += pricedCopies;
    if (priceCoverage.totalCopies !== null) priceCoverage.totalCopies = totalCopies === null ? null : priceCoverage.totalCopies + totalCopies;
    const hasPrice = typeof row.values.price === 'number';
    if (hasPrice) priceCoverage.pricedDecks++;
    if (!hasPrice || partial) priceCoverage.partial = true;
    if (typeof row.values.mvWithLands === 'number') manaCoverage.mvWithLands++;
    if (typeof row.values.mvWithoutLands === 'number') manaCoverage.mvWithoutLands++;
  }
  priceCoverage.partial &&= priceCoverage.pricedDecks > 0;
  const benchmark = comparisonBenchmark(rows);
  return {
    rows, columns, summary: summarize(rows, benchmark.metrics), benchmark,
    priceCoverage, manaCoverage,
    retainSelection(ids: string[]) {
      const matches = (id: string) => rows.some(row => row.id === id);
      // Preserve the state reference when no checked deck needs pruning.
      return ids.every(matches) ? ids : ids.filter(matches);
    },
    exportHref(base: '/api/export' | '/api/dashboard/export' = '/api/export') {
      const query = new URLSearchParams();
      for (const key of comparisonFilterKeys) {
        const value = filters?.[key];
        if (value !== undefined) query.set(key, value);
      }
      for (const { id } of columns) query.append('column', id);
      return `${base}?${query}`;
    },
  };
}

export type ComparisonModel = ReturnType<typeof comparisonModel>;

type ColorLeader = { id: string; name: string; pips: number; coloredPips: number };
export type ColorLeaderGroup = { color: ManaColor; decks: ColorLeader[] };
const coloredDevotionIds = COLORS.map(color => `devotion${color}`);

export function colorLeaders(rows: AnalyticsRow[]): ColorLeaderGroup[] {
  const leaders: ColorLeaderGroup[] = COLORS.map(color => ({ color, decks: [] }));
  for (const { id, values } of rows) {
    if (typeof values.devotionC !== 'number') continue;
    let coloredPips = 0;
    for (const key of coloredDevotionIds) {
      const pips = values[key];
      if (typeof pips !== 'number') {
        coloredPips = 0;
        break;
      }
      coloredPips += pips;
    }
    if (!coloredPips) continue;
    for (let index = 0; index < leaders.length; index++) {
      const pips = values[coloredDevotionIds[index]];
      if (typeof pips !== 'number' || pips <= 0) continue;
      const { decks } = leaders[index];
      const best = decks[0];
      // Compare the fractions before rounding; equal shares keep every deck.
      const order = best ? pips * best.coloredPips - best.pips * coloredPips : 1;
      if (order < 0) continue;
      if (order > 0) decks.length = 0;
      decks.push({ id, name: String(values.name), pips, coloredPips });
    }
  }
  return leaders;
}

export function devotionDistribution(rows: AnalyticsRow[]) {
  const totals = DEVOTION_COLORS.map(() => 0);
  let known = 0;
  for (const row of rows) {
    const counts = DEVOTION_COLORS.map(color => row.values[`devotion${color}`]);
    if (!counts.every((count): count is number => typeof count === 'number')) continue;
    known++;
    counts.forEach((count, index) => { totals[index] += count; });
  }
  const symbols = totals.reduce((sum, count) => sum + count, 0);
  return {
    known, symbols,
    colors: DEVOTION_COLORS.map((color, index) => ({
      color, count: known ? totals[index] : null,
      percent: symbols ? totals[index] / symbols * 100 : null,
    })),
  };
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function displayValue(columnId: string, value: Value): string {
  if (value === null) return 'Unavailable';
  if (typeof value === 'number' && columnId === 'price') return usd.format(value / 100);
  if (typeof value === 'number' && meanColumn(columnId)) return value.toFixed(2);
  if (typeof value === 'number' && columnId === 'power') return value.toFixed(0);
  return String(value);
}

