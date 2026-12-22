export const BRACKET_RULES_DATE = '2026-12-14';
export const BRACKET_RULES_URL = 'https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-december-14-2026';

export const BRACKET_NAMES = {
  1: 'Exhibition', 2: 'Battlecruiser', 3: 'Clash', 4: 'High-Power', 5: 'Unlimited',
} as const;

export const FAST_MANA_CATEGORY = 'Permanent Fast Mana';

export const GAME_CHANGERS = {
  Disruption: [
    'Aura Shards', 'Braids, Cabal Minion', 'Cyclonic Rift', 'Drannith Magistrate', 'Farewell',
    'Fierce Guardianship', 'Force of Will', 'Glacial Chasm', 'Grand Arbiter Augustin IV', 'Humility',
    'Narset, Parter of Veils', 'Notion Thief', 'Opposition Agent', 'Orcish Bowmasters',
    "Teferi's Protection", 'Tergrid, God of Fright', 'The Tabernacle at Pendrell Vale',
  ],
  Tutors: [
    'Crop Rotation', 'Demonic Consultation', 'Demonic Tutor', 'Enlightened Tutor', 'Entomb', 'Gamble',
    'Gifts Ungiven', 'Imperial Seal', 'Intuition', 'Mystical Tutor', 'Natural Order',
    'Survival of the Fittest', 'Tainted Pact', 'Vampiric Tutor', 'Worldly Tutor',
  ],
  'Resource Advantage': [
    "Bolas's Citadel", 'Field of the Dead', 'Griselbrand', "Jeska's Will", 'Mana Drain', 'Necropotence',
    'Rhystic Study', 'Seedborn Muse', 'Smothering Tithe', 'Sylvan Primordial', 'The One Ring',
  ],
  [FAST_MANA_CATEGORY]: [
    'Ancient Tomb', 'Chrome Mox', "Gaea's Cradle", 'Gemstone Caverns', 'Grim Monolith', "Lion's Eye Diamond",
    'Mana Vault', "Mishra's Workshop", 'Mox Amber', 'Mox Diamond', 'Mox Opal', "Serra's Sanctum",
  ],
  'Combo Pieces': ['Ad Nauseam', 'Displacer Kitten', "Thassa's Oracle", 'Underworld Breach'],
} as const;

export type GameChangerCategory = keyof typeof GAME_CHANGERS;

export const EXTRA_TURN_REUSE = [
  'Archaeomancer', 'Eternal Witness', 'Fork', 'Mnemonic Wall', 'Mystic Sanctuary', "Narset's Reversal",
  'Regrowth', 'Reverberate', 'Snapcaster Mage', 'Twincast', 'Underworld Breach', 'Walk the Aeons',
] as const;
