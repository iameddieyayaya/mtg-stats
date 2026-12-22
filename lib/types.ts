export const PROFILE = 'Philthy_Mofo';
export const PROFILE_URL = `https://moxfield.com/users/${PROFILE}`;
export const profileUrl = (profile: string) => `https://moxfield.com/users/${encodeURIComponent(profile)}`;
export const deckUrl = (id: string) => `https://moxfield.com/decks/${id}`;
export const DEMO_DECK_PREFIX = 'deckledger-demo-';
export const COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export type ManaColor = (typeof COLORS)[number];
export const COLOR_NAMES: Record<ManaColor, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
export const DEVOTION_COLORS = [...COLORS, 'C'] as const;
export type DevotionColor = (typeof DEVOTION_COLORS)[number];
export const DEVOTION_NAMES: Record<DevotionColor, string> = { ...COLOR_NAMES, C: 'Colorless' };
export const CARD_TYPES = ['Land', 'Creature', 'Artifact', 'Enchantment', 'Instant', 'Sorcery', 'Planeswalker', 'Battle'] as const;
export type CardType = (typeof CARD_TYPES)[number];
export const BOARDS = ['decklist', 'main', 'commander', 'companion', 'sideboard', 'maybeboard'] as const;
export type Board = (typeof BOARDS)[number];
export const BOARD_NAMES: Record<Board, string> = { decklist: 'Deck list (roles not separated)', main: 'Main deck', commander: 'Commander', companion: 'Companion', sideboard: 'Sideboard', maybeboard: 'Maybeboard' };
export const SCORED_ROLES = ['Card Draw', 'Ramp', 'Removal', 'Protection', 'Win Cons'] as const;
export type ScoredRole = (typeof SCORED_ROLES)[number];
export const COUNT_ROLES = ['Plan', 'Flavor'] as const;
export const OTHER_TAG_COLUMNS = ['Vegetables', 'Win Conditions'] as const;
export const TAG_COLUMNS = [...SCORED_ROLES, OTHER_TAG_COLUMNS[0], ...COUNT_ROLES, OTHER_TAG_COLUMNS[1]] as const;
export const SCORE_LABELS: Record<ScoredRole, string> = {
  'Card Draw': 'Draw', Ramp: 'Ramp', Removal: 'Removal', Protection: 'Protection', 'Win Cons': 'Win Cons',
};
export const isScoredRole = (role: unknown): role is ScoredRole => SCORED_ROLES.some(candidate => candidate === role);
export const normalizeTag = (tag: string) => tag.trim().normalize('NFC').toLowerCase();
export type WeightedTag = { tag: string; weight: number };
export type ScoringRules = Record<ScoredRole, WeightedTag[]>;
export const DEFAULT_SCORING_RULES: ScoringRules = {
  'Card Draw': [{ tag: 'Card Draw', weight: 1 }, { tag: 'Card Draw-', weight: 0.5 }],
  Ramp: [{ tag: 'Ramp', weight: 1 }, { tag: 'Ramp-', weight: 0.5 }],
  Removal: [{ tag: 'Removal-', weight: 0.5 }, { tag: 'Removal', weight: 1 }, { tag: 'Removal+', weight: 1.5 }],
  Protection: [{ tag: 'Protection', weight: 1 }, { tag: 'Protection-', weight: 0.5 }],
  'Win Cons': [{ tag: 'Win Con', weight: 1 }, { tag: 'Win Con-', weight: 0.5 }],
};
export type TagColumn = (typeof TAG_COLUMNS)[number];
// Existing settings may still carry unused mappings for weighted roles.
export type Mappings = Record<Exclude<TagColumn, ScoredRole>, string[]> & Partial<Record<ScoredRole, string[]>>;
export const DEFAULT_MAPPINGS: Mappings = {
  'Card Draw': ['Card Draw'], Ramp: ['Ramp'], Removal: ['Removal'], Protection: ['Protection'],
  Vegetables: ['Vegetables'], Plan: ['P-'], Flavor: ['F-'], 'Win Conditions': ['Win Conditions'],
};
export type TagScope = 'deck' | 'global' | 'mixed' | 'unknown';

export type Printing = { set: string; collector: string; finish: 'nonfoil' | 'foil' | 'etched' | null };
export const MOXFIELD_PRICE_VENDOR = 'Moxfield (TCGplayer)';
export const CARD_KINGDOM_PRICE_VENDOR = 'Moxfield (Card Kingdom)';
export const MOXFIELD_PRICE_VENDORS = [MOXFIELD_PRICE_VENDOR, CARD_KINGDOM_PRICE_VENDOR] as const;
export const PRICE_MARKETS = { tcgplayer: 'TCGplayer Market', 'card-kingdom': 'Card Kingdom' } as const;
export type PriceMarket = keyof typeof PRICE_MARKETS;
export const PRICE_MARKET_COOKIE = 'deck_ledger_price_market';
export const priceMarketOf = (value: unknown): PriceMarket => value === 'card-kingdom' ? value : 'tcgplayer';
type UnitPrice = { cents: number; asOf: string; fallbackFinish?: 'nonfoil' };
export type Card = {
  board: Board;
  name: string;
  quantity: number;
  printing: Printing | null;
  tags: string[] | null;
  // Missing/null metadata is unknown. An empty mana cost means the card has no mana cost.
  manaCost?: string | null;
  manaValue?: number | null;
  typeLine?: string | null;
  // A modal double-faced card can be played as a land without changing its front-face type.
  modalLand?: boolean;
  thumbnailUrl?: string;
  // USD quote for this printing. A nonfoil fallback can price a foil copy. An unlabeled vendor is Scryfall.
  priceUsd?: UnitPrice & { vendor?: (typeof MOXFIELD_PRICE_VENDORS)[number] };
  cardKingdomPriceUsd?: UnitPrice;
};
export type Snapshot = {
  name: string;
  format?: string;
  cards: Card[];
  // Only boards the source confirms complete, including explicit empty boards.
  completeBoards: Board[];
  // Null means tag coverage is unknown, even if individual tags were observed.
  tagScope: TagScope | null;
  colorIdentity: ManaColor[] | null;
  price: { amount: number; currency: string; vendor: string; basis?: 'primary-selected-printings'; asOf?: string } | null;
  averageManaValue: { withLands: number | null; withoutLands: number | null } | null;
  strategy: string | null;
};
export type DeckSummary = { id: string; name: string };
export type TrackedDeck = {
  id: string;
  displayName: string | null;
  strategy: string | null;
  isFavorite: boolean;
  paused: boolean;
  remoteSnapshot: Snapshot | null;
  importedSnapshot: Snapshot | null;
  importedAt: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  lastAttempt: string | null;
};
export type Settings = {
  profile: string;
  intervalMinutes: number;
  scheduled: boolean;
  mappings: Mappings;
  scoringRules: ScoringRules;
  lastRun: string | null;
  lastSuccess: string | null;
  nextRun: string | null;
};
export type Discovery = { decks: DeckSummary[]; checkedAt: string | null; error: string | null };
export type SourceStatus = { refresh: boolean; discovery: boolean; favorites: boolean };
export const deckLabel = (deck: TrackedDeck) => deck.remoteSnapshot?.name ?? deck.importedSnapshot?.name ?? deck.displayName ?? `Deck ${deck.id}`;
