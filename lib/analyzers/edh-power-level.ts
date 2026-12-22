import type { Page } from 'playwright-core';
import type { AnalyzerDeck } from '../analyzer-deck';
import { ProviderInvalid, ProviderRetry, waitForProviderResult, type BrowserAnalysis } from '../analyzer-browser-result';

const PROVIDER_ORIGIN = 'https://edhpowerlevel.com';
const ROOT = '#edh-power-level main.edh-power-level';
const METRICS = [
  ['res-tipping-point', 'Tipping Point'],
  ['res-efficiency', 'Efficiency'],
  ['res-impact', 'Impact'],
  ['res-score', 'Score'],
] as const;
const NUMBER = /^\d+(?:\.\d+)?$/;

/**
 * Public integration: https://edhpowerlevel.com/button/ (tilde lines, + spaces, ~Z~ terminator).
 * Current public frontend main-CpuLeVuN.js and index-CX9sxcgk.js accept Commander/Mainboard
 * headings. Headings avoid the older button snippet stripping [Commander] annotations.
 * AnalyzerDeck contains primary boards only: sideboards, considering, and other optional boards
 * are deliberately never sent, even though the provider's parser supports them.
 */
export function encodeEdhPowerLevelDeck(deck: AnalyzerDeck): string {
  const commanders = deck.cards.filter(card => card.board === 'commander');
  // The upstream parser otherwise silently guesses the first card as commander at 100 copies.
  if (commanders.length < 1 || commanders.length > 2 || deck.cards.some(card => card.board === 'decklist')) {
    throw new ProviderInvalid('EDH Power Level requires identified commanders; combined lists are not submitted.');
  }
  let total = 0;
  const lines = (board: 'commander' | 'main') => deck.cards.filter(card => card.board === board).map(card => {
    // These characters are delimiters/metadata in the public parser, not ordinary name text.
    // Reject ambiguous names rather than silently truncating, injecting lines, or changing cards.
    if (!card.name.trim() || card.name !== card.name.trim() || card.name.length > 500 || /[\x00-\x1f\x7f~%()\[\]<>*^]/.test(card.name)
      || !Number.isSafeInteger(card.quantity) || card.quantity < 1 || (board === 'commander' && card.quantity !== 1)) {
      throw new ProviderInvalid('A card cannot be represented losslessly in the provider decklist format.');
    }
    total += card.quantity;
    return `${card.quantity} ${card.name}`;
  });
  const list = ['Commander', ...lines('commander'), 'Mainboard', ...lines('main')];
  if (total !== 100 || deck.cards.some(card => card.board !== 'main' && card.board !== 'commander')) {
    throw new ProviderInvalid('EDH Power Level requires a complete 100-card primary list.');
  }
  return encodeURIComponent(list.join('~')).replace(/%20/g, '+') + '~Z~';
}

/** Only interacts with the documented public page; never calls its internal data endpoints. */
export async function analyzeEdhPowerLevel(page: Page, deck: AnalyzerDeck, origin = PROVIDER_ORIGIN): Promise<BrowserAnalysis> {
  const encoded = encodeEdhPowerLevelDeck(deck);
  const response = await page.goto(`${origin}/?d=${encoded}`, { waitUntil: 'domcontentloaded' });
  if (response?.status() === 429 || (response?.status() ?? 0) >= 500) {
    throw new ProviderRetry();
  }
  const root = page.locator(ROOT);
  const errors = root.locator('.area-input .alert-danger:visible, .errors:visible');
  const score = page.locator(`${ROOT}:not(:has(.loader.shown:visible)) .results-wrap .results-dash .res-power-level .val > .text-total:visible`);
  await waitForProviderResult(page, score.or(errors).first());
  if (await errors.count()) throw new ProviderInvalid('EDH Power Level reported an incomplete or invalid deck scan.');
  if (await score.count() !== 1) throw new ProviderInvalid('EDH Power Level returned an ambiguous power level.');

  const dashboard = root.locator('.results-wrap .results-dash');
  if (await dashboard.count() !== 1) throw new ProviderInvalid('EDH Power Level returned an ambiguous result.');
  const power = dashboard.locator('.res-power-level');
  const label = (await power.locator('.lab').innerText()).replace(/\s+/g, ' ').trim();
  const displayed = (await power.locator('.val').innerText()).replace(/\s+/g, ' ').trim();
  const powerText = (await score.innerText()).trim();
  if (!/^(?:⚡\s*)?Power Level$/.test(label) || !NUMBER.test(powerText) || displayed.length > 1000
    || !/^\d+(?:\.\d+)?\s*\/\s*10$/.test(displayed) || Number(powerText) < 1 || Number(powerText) > 10) {
    throw new ProviderInvalid('EDH Power Level did not return a measured 1–10 power level.');
  }
  const breakdown: BrowserAnalysis['breakdown'] = [{ label: 'Power Level', value: displayed }];
  for (const [selector, metricLabel] of METRICS) {
    const metric = dashboard.locator(`.${selector} .val > .text-total:visible`);
    if (await metric.count() !== 1) throw new ProviderInvalid('EDH Power Level returned a partial breakdown.');
    const value = (await metric.innerText()).trim();
    if (!NUMBER.test(value) || !Number.isFinite(Number(value)) || value.length > 1000) {
      throw new ProviderInvalid('EDH Power Level returned an invalid breakdown.');
    }
    breakdown.push({ label: metricLabel, value });
  }
  // Use only the explicit recommendation, never the minimum bracket or unrelated page text.
  const recommended = root.locator('.results-wrap .area-bracket .bracket.recommended:visible > .title > strong');
  let bracket: number | undefined;
  if (await recommended.count()) {
    if (await recommended.count() !== 1) throw new ProviderInvalid('EDH Power Level returned ambiguous brackets.');
    const text = (await recommended.innerText()).trim();
    if (!/^[1-5]$/.test(text)) throw new ProviderInvalid('EDH Power Level returned an invalid bracket.');
    bracket = Number(text);
    breakdown.push({ label: 'Recommended bracket', value: text });
  }
  // Observed share links embed the entire deck in ?d=. Never persist that cross-workspace payload.
  // No opaque result permalink is documented or exposed by the inspected public frontend.
  return { score: Number(powerText), ...(bracket === undefined ? {} : { bracket }), breakdown };
}
