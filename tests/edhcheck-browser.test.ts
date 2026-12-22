import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { analyzeEdhcheck } from '../lib/analyzers/edhcheck';
import { ProviderBlocked, ProviderInvalid } from '../lib/analyzer-browser-result';
import type { AnalyzerDeck } from '../lib/analyzer-deck';

const ORIGIN = 'http://edhcheck.fixture';
const deck: AnalyzerDeck = { hash: 'fixture', cards: [
  { name: 'Forest', quantity: 99, board: 'main' },
  { name: 'Synthetic Commander', quantity: 1, board: 'commander' },
] };
let browser: Browser;
before(async () => {
  browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_CHROMIUM_EXECUTABLE || undefined });
});
after(async () => { await browser?.close(); });

// Public-shaped, synthetic-only fixture. No provider URLs or real decklists are requested.
const result = `<h1>Synthetic Commander Bracket 4</h1>
<div><span>Power Level</span><span>High Casual</span><span>7.2</span><span>out of 10</span></div>
<div><div><span>WotC Bracket</span><button>i</button></div><div><span>4</span><span>High-Power</span></div><p>High-Power: a qualifying two-card combo.</p></div>
<div><h2>Breakdown</h2>
<div><button aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');this.nextElementSibling.hidden=false">Game Changers (1)</button><div hidden>Synthetic Game Changer</div></div>
<div><button aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');this.nextElementSibling.hidden=false">Infinite Combos (1)</button><div hidden>Synthetic A + Synthetic B: infinite tokens</div></div>
<div><button aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');this.nextElementSibling.hidden=false">Tutors (2)</button><div hidden>Synthetic Tutor</div></div>
</div><div><span>Speed</span><span>6.4</span></div>
<button onclick="window.published=true">Save</button><button onclick="window.published=true">Share</button>`;

async function fixture(html = result, path = '/analyze/?src=local') {
  const page = await browser.newPage();
  page.setDefaultTimeout(1_000);
  await page.route('**/*', route => {
    assert.equal(new URL(route.request().url()).origin, ORIGIN, 'Fixtures must never contact a real provider.');
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><main>
  <textarea aria-label="Deck input — paste a raw decklist"></textarea><button id="analyze">Analyze Deck</button>
  <p>Marketing power 9.9, Bracket 5, not an analysis.</p></main><script>
  document.querySelector('#analyze').onclick=()=>{window.submitted=document.querySelector('textarea').value;
  history.replaceState(null,'',${JSON.stringify(path)});queueMicrotask(()=>{document.querySelector('main').innerHTML=${JSON.stringify(html)}})};
  </script>` });
  });
  return page;
}

test('EDHcheck fills commander first, renders and parses separate power/bracket plus expanded evidence', async () => {
  const page = await fixture();
  try {
    const parsed = await analyzeEdhcheck(page, deck, ORIGIN);
    assert.equal(await page.evaluate('window.submitted'), '1 Synthetic Commander\n99 Forest');
    assert.equal(parsed.score, 7.2);
    assert.equal(parsed.bracket, 4);
    assert.equal(parsed.resultUrl, undefined);
    assert.ok(parsed.breakdown.some(field => field.label === 'Power classification' && field.value === 'High Casual'));
    assert.ok(parsed.breakdown.some(field => field.label === 'Bracket classification' && field.value === 'High-Power'));
    assert.ok(parsed.breakdown.some(field => field.value.includes('infinite tokens')));
    assert.ok(parsed.breakdown.some(field => field.value.includes('Synthetic Game Changer')));
    assert.equal(await page.evaluate('window.published'), undefined);
  } finally { await page.close(); }
});
test('EDHcheck fails closed before navigation when commander roles cannot be preserved', async () => {
  const page = await fixture();
  try {
    for (const cards of [deck.cards.map(card => ({ ...card, board: 'decklist' as const })),
      [...deck.cards, { name: 'Synthetic Partner', quantity: 1, board: 'commander' as const }]]) {
      await assert.rejects(analyzeEdhcheck(page, { hash: 'fixture', cards }, ORIGIN), ProviderInvalid);
      assert.equal(page.url(), 'about:blank');
    }
  } finally { await page.close(); }
});

test('EDHcheck rejects incomplete input before navigating', async () => {
  const page = await fixture();
  try {
    await assert.rejects(analyzeEdhcheck(page, { hash: 'fixture', cards: [
      { name: 'Synthetic Commander', quantity: 1, board: 'commander' },
      { name: 'Forest', quantity: 98, board: 'main' },
    ] }, ORIGIN), ProviderInvalid);
    assert.equal(page.url(), 'about:blank');
  } finally { await page.close(); }
});

test('EDHcheck rejects a provider-selected different commander', async () => {
  const page = await fixture(result.replace('Synthetic Commander Bracket', 'Wrong Commander Bracket'));
  try { await assert.rejects(analyzeEdhcheck(page, deck, ORIGIN), ProviderInvalid); }
  finally { await page.close(); }
});

test('EDHcheck rejects out-of-range, malformed and missing scores without guessing from bracket', async () => {
  for (const score of ['10.5', 'NaN', '', '7.2 / 10']) {
    const page = await fixture(result.replace('<span>7.2</span>', `<span>${score}</span>`));
    try { await assert.rejects(analyzeEdhcheck(page, deck, ORIGIN)); }
    finally { await page.close(); }
  }
});

test('EDHcheck rejects ambiguous scores and incomplete or inconsistent bracket results', async () => {
  const variants = [
    result.replace('<span>7.2</span>', '<span>7.2</span><span>6.5</span>'),
    result.replace('<span>4</span>', '<span>9</span>'),
    result.replace('Commander Bracket 4', 'Commander Bracket 3'),
    result.replace('<span>out of 10</span>', ''),
  ];
  for (const html of variants) {
    const page = await fixture(html);
    try { await assert.rejects(analyzeEdhcheck(page, deck, ORIGIN)); }
    finally { await page.close(); }
  }
});

test('EDHcheck retains a measured zero when optional classification, bracket and breakdown are absent', async () => {
  const page = await fixture(`<h1>Synthetic Commander</h1>
    <div><span>Power Level</span><span>0</span><span>out of 10</span></div>`);
  try {
    const parsed = await analyzeEdhcheck(page, deck, ORIGIN);
    assert.equal(parsed.score, 0);
    assert.equal(parsed.bracket, undefined);
    assert.deepEqual(parsed.breakdown, []);
  } finally { await page.close(); }
});

test('EDHcheck recognizes a challenge instead of treating it as a score', async () => {
  const page = await fixture('<h1>Verify you are human</h1><p>CAPTCHA</p>');
  try { await assert.rejects(analyzeEdhcheck(page, deck, ORIGIN), ProviderBlocked); }
  finally { await page.close(); }
});

test('EDHcheck never returns transient, input-bearing or foreign result URLs', async () => {
  for (const path of ['/analyze/?list=private-input', '/analyze/?deck=opaque123&list=private-input', '/analyze/?src=local', '/decks/opaque123/']) {
    const page = await fixture(result, path);
    try { assert.equal((await analyzeEdhcheck(page, deck, ORIGIN)).resultUrl, undefined); }
    finally { await page.close(); }
  }
});

test('EDHcheck bounds retained result text', async () => {
  const page = await fixture(result.replace('Synthetic Game Changer', 'x'.repeat(5000)));
  try {
    const parsed = await analyzeEdhcheck(page, deck, ORIGIN);
    assert.ok(parsed.breakdown.length <= 40);
    assert.ok(parsed.breakdown.every(field => field.label.length <= 150 && field.value.length <= 1000));
  } finally { await page.close(); }
});
