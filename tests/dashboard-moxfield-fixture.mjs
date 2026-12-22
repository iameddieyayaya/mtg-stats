import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const fetchLocal = globalThis.fetch.bind(globalThis);
const profile = 'browser.fixture';
const decks = [
  { publicId: 'B'.repeat(22), name: 'Browser Favorite' },
  { publicId: 'C'.repeat(22), name: 'Browser Collection Deck' },
].map(deck => ({ ...deck, format: 'commander', visibility: 'public',
  createdByUser: { userName: profile }, lastUpdatedAt: '2026-09-01T10:00:00Z' }));

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.href === 'https://api.scryfall.com/cards/collection') return Response.json({ object: 'list', data: [] });
  if (url.origin !== 'https://api2.moxfield.com') {
    assert.equal(url.hostname, '127.0.0.1', 'The test server must not contact external services.');
    return fetchLocal(input, init);
  }
  if (url.pathname === '/v2/decks/search-sfw') {
    assert.equal(url.searchParams.get('authorUserNames'), profile);
    const pageSize = Number(url.searchParams.get('pageSize'));
    assert.ok(pageSize === 12 || pageSize === 100);
    if (pageSize === 100) await delay(2000, undefined, { signal: init?.signal });
    return Response.json({ pageNumber: 1, pageSize, totalResults: 2, totalPages: 1, data: decks,
      ...(pageSize === 12 ? { pinned: decks.slice(0, 1) } : {}) });
  }
  const deck = decks.find(({ publicId }) => url.pathname === `/v3/decks/all/${publicId}`);
  assert.ok(deck, 'Unexpected fixture deck');
  return Response.json({ ...deck, colorIdentity: ['G'], boards: {
    mainboard: { count: 99, cards: {
      land: { quantity: 97, card: { name: 'Forest', type_line: 'Basic Land — Forest', mana_cost: '', cmc: 0 } },
      tomb: { quantity: 1, card: { name: 'Ancient Tomb', type_line: 'Land', mana_cost: '', cmc: 0 } },
      spell: { quantity: 1, card: { name: 'Cultivate', type_line: 'Sorcery', mana_cost: '{2}{G}', cmc: 3 } },
    } }, commanders: { count: 1, cards: {
      commander: { quantity: 1, card: { name: 'Goreclaw, Terror of Qal Sisma', type_line: 'Legendary Creature — Bear', mana_cost: '{3}{G}', cmc: 4 } },
    } },
  } });
};
