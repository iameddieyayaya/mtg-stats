import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { chromium, type Page } from 'playwright';
import { analyzerDeck, type AnalyzerDeck } from '../lib/analyzer-deck';
import { ProviderBlocked, ProviderInvalid, ProviderRetry } from '../lib/analyzer-browser-result';
import { analyzeEdhPowerLevel, encodeEdhPowerLevelDeck } from '../lib/analyzers/edh-power-level';
import type { Snapshot } from '../lib/types';

const ORIGIN = 'http://edh-power-level.fixture';
const deck: AnalyzerDeck = {
  hash: 'synthetic-not-a-real-deck',
  cards: [
    { name: "Captain's Compass, Jr.", quantity: 1, board: 'commander' },
    { name: 'Fixture Front // Fixture Back', quantity: 1, board: 'main' },
    { name: 'Fixture & Élan: Two + Three', quantity: 1, board: 'main' },
    { name: 'Fixture Plains', quantity: 97, board: 'main' },
  ],
};
const expectedList = "Commander~1 Captain's Compass, Jr.~Mainboard~1 Fixture Front // Fixture Back~1 Fixture & Élan: Two + Three~97 Fixture Plains";
const expectedEncoded = "Commander~1+Captain's+Compass%2C+Jr.~Mainboard~1+Fixture+Front+%2F%2F+Fixture+Back~1+Fixture+%26+%C3%89lan%3A+Two+%2B+Three~97+Fixture+Plains~Z~";

function result(score = '7.25', bracket = '4') {
  return `<div class="results-wrap"><div class="results-dash">
    <div class="result res-power-level"><span class="lab">⚡Power Level</span><span class="val"><span class="text-total">${score}</span> <small>/ 10</small></span></div>
    <div class="result res-tipping-point"><span class="lab">⚖️Tipping Point</span><span class="val"><span class="text-total">4</span></span></div>
    <div class="result res-efficiency"><span class="lab">⏱️Efficiency</span><span class="val"><span class="text-total">9.60</span> / 10</span></div>
    <div class="result res-impact"><span class="lab">💥Impact</span><span class="val"><span class="text-total">88.2</span></span></div>
    <div class="result res-score"><span class="lab">🎯Score</span><span class="val"><span class="text-total">84.67</span></span></div>
    </div><div class="area-bracket"><div class="bracket min br2"><div class="title"><strong>2</strong></div></div>
    ${bracket ? `<div class="bracket recommended br${bracket}"><div class="title"><strong>${bracket}</strong></div></div>` : ''}</div></div>`;
}

async function fixture(t: TestContext, content: string, status = 200): Promise<Page> {
  // No skip/fallback: parent provisions a real Chromium or TEST_CHROMIUM_EXECUTABLE.
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_EXECUTABLE || undefined, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(1_000);
  page.setDefaultNavigationTimeout(1_000);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, ORIGIN, 'Fixtures must never contact a real provider.');
    assert.equal(url.pathname, '/');
    assert.equal(url.search.slice(3), expectedEncoded.replace(/'/g, '%27'), 'Exact documented encoding after browser URL serialization.');
    assert.equal(decodeURIComponent(url.searchParams.get('d')!.slice(0, -3)).replace(/~/g, '\n'), expectedList.replace(/~/g, '\n'));
    assert.equal(route.request().method(), 'GET');
    await route.fulfill({ status, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>
      <aside>Ad: Power Level 10 / 10. Bracket 5. Score 999.</aside>
      <div id="edh-power-level"><main class="edh-power-level">${content}</main></div>
      </body></html>` });
  });
  return page;
}

test('public d encoder preserves punctuation, multiface names, quantities, headings, and terminator', () => {
  assert.equal(encodeEdhPowerLevelDeck(deck), expectedEncoded);
  const partners: AnalyzerDeck = { hash: 'partners', cards: [
    { name: 'Fixture A', quantity: 1, board: 'commander' },
    { name: 'Fixture B', quantity: 1, board: 'commander' },
    { name: 'Fixture Plains', quantity: 98, board: 'main' },
  ] };
  assert.equal(encodeEdhPowerLevelDeck(partners), 'Commander~1+Fixture+A~1+Fixture+B~Mainboard~98+Fixture+Plains~Z~');
});

test('canonical analyzer payload deliberately excludes sideboards and other optional boards', () => {
  const cards = deck.cards.map(card => ({ ...card, printing: null, tags: null }));
  const snapshot: Snapshot = {
    name: 'Synthetic fixture', format: 'commander', cards: [
      ...cards,
      { name: 'Never Send Sideboard', quantity: 1, board: 'sideboard', printing: null, tags: null },
      { name: 'Never Send Maybeboard', quantity: 1, board: 'maybeboard', printing: null, tags: null },
    ],
    completeBoards: ['main', 'commander', 'sideboard', 'maybeboard'],
    tagScope: null, colorIdentity: null, price: null, averageManaValue: null, strategy: null,
  };
  const payload = analyzerDeck(snapshot);
  assert.ok(payload);
  const encoded = encodeEdhPowerLevelDeck(payload);
  assert.doesNotMatch(encoded, /Never|Sideboard|Maybeboard/);
});

test('encoder rejects upstream delimiter injection, metadata and commander guessing before navigation', () => {
  for (const name of ['Fixture~Commander', 'Fixture\n1 Injected', 'Fixture (SET)', 'Fixture [Commander]', 'Fixture <tag>', 'Fixture^tag^', 'Fixture*foil*', 'Fixture%20Encoded']) {
    const cards = deck.cards.map((card, i) => i === 1 ? { ...card, name } : card);
    assert.throws(() => encodeEdhPowerLevelDeck({ ...deck, cards }), ProviderInvalid);
  }
  const combined: AnalyzerDeck = { hash: 'combined', cards: [{ name: 'Fixture Plains', quantity: 100, board: 'decklist' }] };
  assert.throws(() => encodeEdhPowerLevelDeck(combined), /identified commanders/);
  assert.throws(() => encodeEdhPowerLevelDeck({ ...deck, cards: deck.cards.slice(0, 2) }), /complete 100-card/);
});

test('browser waits for measured visible results, separates linear Score and bracket, and never saves deck URLs', async t => {
  const page = await fixture(t, `<div class="loader shown">Loading</div><div id="pending"></div>
    <button id="finish">Complete synthetic scan</button>
    <script>document.querySelector('#finish').addEventListener('click', () => {
      document.querySelector('.loader').className = 'loader hidden';
      document.querySelector('#pending').innerHTML = ${JSON.stringify(result())};
    });</script>`);
  const pending = analyzeEdhPowerLevel(page, deck, ORIGIN);
  await page.getByRole('button', { name: 'Complete synthetic scan' }).click();
  const analysis = await pending;
  assert.equal(analysis.score, 7.25);
  assert.equal(analysis.bracket, 4);
  assert.equal(analysis.resultUrl, undefined);
  assert.deepEqual(analysis.breakdown, [
    { label: 'Power Level', value: '7.25 / 10' },
    { label: 'Tipping Point', value: '4' },
    { label: 'Efficiency', value: '9.60' },
    { label: 'Impact', value: '88.2' },
    { label: 'Score', value: '84.67' },
    { label: 'Recommended bracket', value: '4' },
  ]);
  assert.ok(page.url().includes('?d='));
  assert.ok(analysis.breakdown.every(field => field.label.length <= 150 && field.value.length <= 1000));
});

test('browser leaves bracket absent rather than deriving it from scores or minimum brackets', async t => {
  const page = await fixture(t, result('6.5', ''));
  const analysis = await analyzeEdhPowerLevel(page, deck, ORIGIN);
  assert.equal(analysis.score, 6.5);
  assert.equal(analysis.bracket, undefined);
});

test('browser rejects malformed, placeholder, unbounded, duplicate and partial results', async t => {
  const invalid = [
    result('Not measured'), result('7.2 estimated'), result('0'), result('10.1'), result('NaN'),
    result().replace('res-impact', 'unrecognized-impact'),
    result().replace('88.2', 'Advertisement 88.2'),
    result().replace('88.2', '8'.repeat(1001)),
    result().replace('⚡Power Level', 'Advertisement Power Level'),
    result().replace('/ 10</small>', '/ 100</small>'),
    result('7.25', '9'), result() + result(),
    `<div class="area-input"><div class="alert-danger">ERROR: Not all card data was loaded.</div></div>${result()}`,
    `<div class="errors">Deck Scan Warning! Missing cards.</div>${result()}`,
  ];
  for (const content of invalid) {
    await t.test(content.slice(0, 60), async child => {
      const page = await fixture(child, content);
      await assert.rejects(analyzeEdhPowerLevel(page, deck, ORIGIN), ProviderInvalid);
    });
  }
});

test('browser does not treat ad text, generic score markup or hidden results as a measurement', async t => {
  for (const content of [
    '<p>Power Level 8 / 10</p><span class="score">8</span>',
    `<div style="display:none">${result()}</div>`,
    '<div class="results-wrap"><div class="results-dash"><div class="res-power-level"><span class="lab">Power Level</span><span class="val">7 / 10</span></div></div></div>',
  ]) {
    await t.test(content.slice(0, 60), async child => {
      const page = await fixture(child, content);
      await assert.rejects(analyzeEdhPowerLevel(page, deck, ORIGIN), /Timeout/);
    });
  }
});

test('browser stops at a recognizable challenge without attempting circumvention', async t => {
  const page = await fixture(t, '<h1>Verify you are human</h1><form id="challenge-form"></form>');
  await assert.rejects(analyzeEdhPowerLevel(page, deck, ORIGIN), ProviderBlocked);
});

test('browser classifies public-page rate limiting and service errors as retryable', async t => {
  for (const status of [429, 503]) {
    await t.test(String(status), async child => {
      const page = await fixture(child, 'Temporarily unavailable', status);
      await assert.rejects(analyzeEdhPowerLevel(page, deck, ORIGIN), ProviderRetry);
    });
  }
});
