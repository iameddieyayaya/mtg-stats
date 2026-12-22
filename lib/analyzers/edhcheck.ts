import type { Page } from 'playwright-core';
import type { AnalyzerDeck } from '../analyzer-deck';
import { analyzerResultUrl, type AnalyzerField } from '../analyzer-types';
import { ProviderInvalid, waitForProviderResult, type BrowserAnalysis } from '../analyzer-browser-result';

const ORIGIN = 'https://edhcheck.com';
const tidy = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Public UI only. Never saves, shares, or reads the provider's transient handoff state. */
export async function analyzeEdhcheck(page: Page, deck: AnalyzerDeck, origin = ORIGIN): Promise<BrowserAnalysis> {
  const commanders = deck.cards.filter(card => card.board === 'commander');
  // The published input tip guarantees only the first-line commander. Do not invent
  // partner syntax or let EDHcheck guess a commander from a combined export.
  if (commanders.length !== 1 || commanders[0].quantity !== 1 || deck.cards.some(card => card.board === 'decklist')) {
    throw new ProviderInvalid('EDHcheck requires exactly one explicitly marked commander; combined lists and partner roles are not supported by its documented first-line input.');
  }
  const cards = [...commanders, ...deck.cards.filter(card => card.board === 'main')];
  if (cards.some(card => /[\r\n]/.test(card.name) || !card.name.trim() || !Number.isSafeInteger(card.quantity) || card.quantity < 1)
    || cards.reduce((total, card) => total + card.quantity, 0) !== 100) {
    throw new ProviderInvalid('EDHcheck requires a complete 100-card primary list.');
  }
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const input = page.getByRole('textbox', { name: 'Deck input — paste a raw decklist', exact: true });
  await waitForProviderResult(page, input);
  await input.fill(cards.map(card => `${card.quantity} ${card.name}`).join('\n'));
  await page.getByRole('button', { name: 'Analyze Deck', exact: true }).click();

  const main = page.getByRole('main');
  const power = main.getByText('Power Level', { exact: true }).locator('..');
  const ready = power.locator('span').filter({ hasText: /^\d+(?:\.\d+)?$/ });
  await waitForProviderResult(page, ready);
  if (await ready.count() !== 1) throw new ProviderInvalid('EDHcheck returned an ambiguous power score.');
  const score = Number(await ready.innerText());
  if (!Number.isFinite(score) || score < 0 || score > 10) throw new ProviderInvalid('EDHcheck returned an invalid power score.');
  const classification = tidy((await power.locator(':scope > span').allTextContents())[1] ?? '');
  if (!/out of 10/i.test(await power.innerText())) throw new ProviderInvalid('EDHcheck power result is incomplete.');

  const heading = main.getByRole('heading', { level: 1 });
  const headingText = tidy(await heading.innerText());
  const commander = commanders[0].name.toLowerCase();
  if (headingText.toLowerCase() !== commander && !headingText.toLowerCase().startsWith(`${commander} bracket `)) {
    throw new ProviderInvalid('EDHcheck did not preserve the marked commander.');
  }

  const breakdown: AnalyzerField[] = [];
  const add = (label: string, value: string) => {
    label = tidy(label).slice(0, 150);
    value = tidy(value).slice(0, 1000);
    if (label && value && breakdown.length < 40) breakdown.push({ label, value });
  };
  if (/[A-Za-z]/.test(classification) && !/^out of 10$/i.test(classification)) add('Power classification', classification);
  let bracket: number | undefined;
  const bracketCard = main.getByText('WotC Bracket', { exact: true }).last().locator('../..');
  if (await bracketCard.isVisible()) {
    const bracketNumber = bracketCard.locator('span:visible').filter({ hasText: /^[1-5]$/ });
    if (await bracketNumber.count() !== 1) throw new ProviderInvalid('EDHcheck bracket result is incomplete or ambiguous.');
    bracket = Number(await bracketNumber.innerText());
    if (headingText.toLowerCase().startsWith(`${commander} bracket `)
      && !new RegExp(`\\bBracket ${bracket}\\b`, 'i').test(headingText)) throw new ProviderInvalid('EDHcheck bracket results disagree.');
    add('Bracket classification', tidy(await bracketNumber.locator('..').innerText()).replace(/^[1-5]\s*/, ''));
    const explanation = bracketCard.locator('p:visible');
    if (await explanation.count() === 1) add('Bracket explanation', await explanation.innerText());
  }
  const section = main.getByRole('heading', { name: 'Breakdown', exact: true }).locator('..');
  // Expand only result disclosures, never the unrelated Save/Share controls.
  const disclosures = section.locator('button[aria-expanded]');
  const count = await disclosures.count();
  if (count > 30) throw new ProviderInvalid('EDHcheck breakdown changed unexpectedly.');
  for (let index = 0; index < count; index++) {
    const button = disclosures.nth(index);
    const label = tidy(await button.innerText());
    if (await button.getAttribute('aria-expanded') === 'false') await button.click();
    add(label, await button.locator('..').innerText());
  }
  // Some providers omit empty categories. Absence is not evidence of zero combos.
  for (const name of ['Combos', 'Infinite Combos', 'Game Changers']) {
    const category = main.getByRole('heading', { name, exact: true });
    if (await category.count() === 1) add(name, await category.locator('..').innerText());
  }
  for (const label of ['Speed', 'Consistency', 'Saltiness', 'Avg CMC', 'Tutors', 'Ramp', 'Draw', 'Salt Score']) {
    const metric = main.getByText(label, { exact: true });
    if (await metric.count() === 1) add(label, await metric.locator('..').innerText());
  }

  const resultUrl = analyzerResultUrl('edhcheck', page.url());
  return { score, breakdown, ...(bracket === undefined ? {} : { bracket }), ...(resultUrl ? { resultUrl } : {}) };
}
