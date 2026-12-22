import {
  DEFAULT_MAPPINGS,
  DEFAULT_SCORING_RULES,
  type Board,
  type Card,
  type ManaColor,
  type Settings,
  type Snapshot,
  type SourceStatus,
  type TrackedDeck,
} from './types';

// Fictional, source-controlled illustrations: no player decks, provider requests,
// printing identifiers, images, market quotes, or claimed collection timestamps.
// Complete boards describe each entire SAMPLE, not a legal 100-card Commander deck.
function card(
  name: string,
  manaCost: string,
  manaValue: number,
  typeLine: string,
  tags: string[] = [],
  quantity = 1,
  board: Board = 'main',
): Card {
  return { board, name, quantity, printing: null, tags, manaCost, manaValue, typeLine };
}

function sample(
  id: string,
  name: string,
  colorIdentity: ManaColor[],
  description: string,
  cards: Card[],
): TrackedDeck {
  const copies = cards.reduce((sum, entry) => sum + entry.quantity, 0);
  const strategy = `Fictional ${copies}-card sample · not a complete Commander deck. ${description}`;
  const snapshot: Snapshot = {
    name,
    format: 'commander',
    cards,
    completeBoards: ['main', 'commander'],
    tagScope: 'deck',
    colorIdentity,
    price: null,
    averageManaValue: null,
    strategy,
  };
  return {
    id,
    displayName: name,
    strategy,
    isFavorite: true,
    paused: true,
    remoteSnapshot: null,
    importedSnapshot: snapshot,
    importedAt: null,
    lastSuccess: null,
    lastError: null,
    lastAttempt: null,
  };
}

export const DEMO_DECKS: TrackedDeck[] = [
  sample(
    'deckledger-demo-000001',
    'River Engine',
    ['U', 'G'],
    'Landfall, steady card flow, and a broad mana curve. Tags are illustrative editorial choices.',
    [
      card('Tatyova, Benthic Druid', '{3}{G}{U}', 5, 'Legendary Creature — Merfolk Druid', ['Card Draw', 'P-Landfall'], 1, 'commander'),
      card('Sol Ring', '{1}', 1, 'Artifact', ['Ramp', 'Vegetables']),
      card('Llanowar Elves', '{G}', 1, 'Creature — Elf Druid', ['Ramp', 'Vegetables']),
      card('Growth Spiral', '{G}{U}', 2, 'Instant', ['Card Draw', 'Ramp', 'P-Landfall']),
      card('Rampant Growth', '{1}{G}', 2, 'Sorcery', ['Ramp', 'Vegetables']),
      card('Cultivate', '{2}{G}', 3, 'Sorcery', ['Ramp', 'P-Landfall']),
      card('Beast Within', '{2}{G}', 3, 'Instant', ['Removal', 'Vegetables']),
      card('Harmonize', '{2}{G}{G}', 4, 'Sorcery', ['Card Draw', 'Vegetables']),
      card('Counterspell', '{U}{U}', 2, 'Instant', ['Protection', 'Vegetables']),
      card('Acidic Slime', '{3}{G}{G}', 5, 'Creature — Ooze', ['Removal']),
      card('Rampaging Baloths', '{4}{G}{G}', 6, 'Creature — Beast', ['Win Con', 'Win Conditions', 'P-Landfall']),
      card('Forest', '', 0, 'Basic Land — Forest', [], 5),
      card('Island', '', 0, 'Basic Land — Island', [], 4),
    ],
  ),
  sample(
    'deckledger-demo-000002',
    'Midnight Chorus',
    ['B'],
    'Small creatures, sacrifice, and life-drain payoffs. Tags are illustrative editorial choices.',
    [
      card('Ayara, First of Locthwain', '{B}{B}{B}', 3, 'Legendary Creature — Elf Noble', ['Card Draw', 'Win Con', 'P-Sacrifice'], 1, 'commander'),
      card('Sol Ring', '{1}', 1, 'Artifact', ['Ramp', 'Vegetables']),
      card('Viscera Seer', '{B}', 1, 'Creature — Vampire Wizard', ['P-Sacrifice']),
      card('Village Rites', '{B}', 1, 'Instant', ['Card Draw', 'P-Sacrifice']),
      card('Mind Stone', '{2}', 2, 'Artifact', ['Ramp', 'Card Draw-', 'Vegetables']),
      card('Zulaport Cutthroat', '{1}{B}', 2, 'Creature — Human Rogue Ally', ['Win Con', 'Win Conditions', 'P-Sacrifice']),
      card('Sign in Blood', '{B}{B}', 2, 'Sorcery', ['Card Draw', 'Vegetables']),
      card('Feed the Swarm', '{1}{B}', 2, 'Sorcery', ['Removal', 'Vegetables']),
      card('Read the Bones', '{2}{B}', 3, 'Sorcery', ['Card Draw', 'Vegetables']),
      card('Ravenous Chupacabra', '{2}{B}{B}', 4, 'Creature — Beast Horror', ['Removal']),
      card('Gray Merchant of Asphodel', '{3}{B}{B}', 5, 'Creature — Zombie', ['Win Con', 'Win Conditions']),
      card('Swamp', '', 0, 'Basic Land — Swamp', [], 9),
    ],
  ),
  sample(
    'deckledger-demo-000003',
    'Spark Brigade',
    ['R'],
    'Goblins, token pressure, and damage-based interaction. Tags are illustrative editorial choices.',
    [
      card('Krenko, Mob Boss', '{2}{R}{R}', 4, 'Legendary Creature — Goblin Warrior', ['P-Goblins', 'Win Con'], 1, 'commander'),
      card('Sol Ring', '{1}', 1, 'Artifact', ['Ramp', 'Vegetables']),
      card('Skirk Prospector', '{R}', 1, 'Creature — Goblin', ['Ramp', 'P-Goblins']),
      card('Faithless Looting', '{R}', 1, 'Sorcery', ['Card Draw-', 'Vegetables']),
      card('Lightning Bolt', '{R}', 1, 'Instant', ['Removal', 'Vegetables']),
      card('Arcane Signet', '{2}', 2, 'Artifact', ['Ramp', 'Vegetables']),
      card('Abrade', '{1}{R}', 2, 'Instant', ['Removal', 'Vegetables']),
      card('Thrill of Possibility', '{1}{R}', 2, 'Instant', ['Card Draw-', 'Vegetables']),
      card('Goblin Warchief', '{1}{R}{R}', 3, 'Creature — Goblin Warrior', ['P-Goblins']),
      card('Outpost Siege', '{3}{R}', 4, 'Enchantment', ['Card Draw', 'P-Goblins']),
      card('Siege-Gang Commander', '{3}{R}{R}', 5, 'Creature — Goblin', ['Removal', 'Win Con', 'Win Conditions', 'P-Goblins']),
      card('Mountain', '', 0, 'Basic Land — Mountain', [], 9),
    ],
  ),
];

export const DEMO_SETTINGS: Settings = {
  profile: '',
  intervalMinutes: 60,
  scheduled: false,
  mappings: DEFAULT_MAPPINGS,
  scoringRules: DEFAULT_SCORING_RULES,
  lastRun: null,
  lastSuccess: null,
  nextRun: null,
};

export const DEMO_SOURCE: SourceStatus = {
  refresh: false,
  discovery: false,
  favorites: false,
};

export function demoDeck(id: string): TrackedDeck | undefined {
  return DEMO_DECKS.find(deck => deck.id === id);
}
