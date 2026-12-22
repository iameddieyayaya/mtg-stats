import type { Locator, Page } from 'playwright-core';
import type { AnalyzerField } from './analyzer-types';

export type BrowserAnalysis = { score: number; bracket?: number; resultUrl?: string; breakdown: AnalyzerField[] };
export class ProviderBlocked extends Error {}
export class ProviderInvalid extends Error {}
export class ProviderRetry extends Error {
  constructor(readonly retryAfterMs?: number) { super('Provider temporarily unavailable.'); }
}

const challenge = /verify (?:that )?you are (?:a )?human|checking your browser|attention required|access denied|automated access (?:is )?(?:denied|blocked)|sign in to (?:continue|analy[sz]e)|complete (?:the )?captcha/i;

export async function waitForProviderResult(page: Page, result: Locator): Promise<void> {
  const blocked = page.getByText(challenge).or(page.locator('[id="challenge-form"], iframe[src*="challenges.cloudflare.com"]'));
  await result.or(blocked).filter({ visible: true }).first().waitFor({ state: 'visible' });
  for (const item of await blocked.all()) if (await item.isVisible()) throw new ProviderBlocked('Provider requires verification or sign-in.');
  await result.waitFor({ state: 'visible' });
}
