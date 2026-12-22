import { chromium, type Browser, type Page, type Response } from 'playwright-core';
import type { AnalyzerDeck } from './analyzer-deck';
import { ProviderBlocked, ProviderInvalid, ProviderRetry, type BrowserAnalysis } from './analyzer-browser-result';
import { analyzerProviders, type ActiveAnalyzerProvider, type AnalyzerOutcome } from './analyzer-providers';
import type { AnalyzerId } from './analyzer-types';
import { runAnalyzerTick, type AnalyzerBatchOptions } from './analyzer-worker';
import { analyzeEdhPowerLevel } from './analyzers/edh-power-level';
import { analyzeEdhcheck } from './analyzers/edhcheck';

const browserFlows: Record<AnalyzerId, {
  origin: string;
  supportHosts: readonly string[];
  analyze(page: Page, deck: AnalyzerDeck): Promise<BrowserAnalysis>;
}> = {
  'edh-power-level': {
    origin: 'https://edhpowerlevel.com',
    supportHosts: ['api.scryfall.com', 'cards.scryfall.io', 'getcards-4zjvieuafa-uc.a.run.app', 'backend.commanderspellbook.com', 'commanderspellbook.com'],
    analyze: analyzeEdhPowerLevel,
  },
  edhcheck: {
    origin: 'https://edhcheck.com',
    // The public page, not this worker, submits to the provider's own UI backend.
    supportHosts: ['analyzedeck-srql2eb7fq-uc.a.run.app', 'api.scryfall.com', 'cards.scryfall.io', 'svgs.scryfall.io'],
    analyze: analyzeEdhcheck,
  },
};

function retryAfter(value: string | undefined) {
  if (!value) return 15 * 60_000;
  const ms = /^[0-9]+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 15 * 60_000;
}

async function browse(browser: Promise<Browser>, id: AnalyzerId, deck: AnalyzerDeck, signal: AbortSignal): Promise<AnalyzerOutcome> {
  const flow = browserFlows[id];
  const origin = new URL(flow.origin);
  const instance = await browser;
  signal.throwIfAborted();
  const context = await instance.newContext({ serviceWorkers: 'block', acceptDownloads: false });
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  try {
    const page = await context.newPage();
    page.on('response', (response: Response) => {
      const url = URL.parse(response.url());
      const type = response.request().resourceType();
      if (!url || (type !== 'document' && type !== 'xhr' && type !== 'fetch')
        || (url.origin !== origin.origin && !flow.supportHosts.includes(url.hostname))) return;
      if (response.status() === 401 || response.status() === 403 || response.status() === 451) reject(new ProviderBlocked());
      else if (response.status() === 429) reject(new ProviderRetry(retryAfter(response.headers()['retry-after'])));
      else if (response.status() >= 500) reject(new ProviderRetry());
    });
    page.setDefaultTimeout(20_000);
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => {
      const request = route.request();
      const url = URL.parse(request.url());
      if (!url || url.protocol !== 'https:') return route.abort();
      if (url.hostname === 'challenges.cloudflare.com' || url.hostname === 'firebaseappcheck.googleapis.com'
        || (['www.google.com', 'www.recaptcha.net', 'www.gstatic.com'].includes(url.hostname) && url.pathname.startsWith('/recaptcha/'))) {
        reject(new ProviderBlocked());
        return route.abort();
      }
      if (request.isNavigationRequest() && url.origin !== origin.origin) {
        // An initial iframe navigation can precede Playwright's creation of its frame.
        try {
          if (request.frame() === page.mainFrame()) reject(new ProviderBlocked());
        } catch {
          // Still deny the navigation.
        }
        return route.abort();
      }
      if (url.origin === origin.origin) return route.continue();
      if (!flow.supportHosts.includes(url.hostname)) return route.abort();
      const { referer: _referer, ...headers } = request.headers();
      return route.continue({ headers });
    });
    // No provider logins, reused sessions, browser fingerprint overrides, or challenge interaction.
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    const result = await Promise.race([flow.analyze(page, deck), promise]);
    if (new URL(page.url()).origin !== origin.origin) return { kind: 'blocked' };
    return { kind: 'completed', ...result };
  } catch (error) {
    if (error instanceof ProviderBlocked) return { kind: 'blocked' };
    if (error instanceof ProviderInvalid) return { kind: 'failed' };
    if (error instanceof ProviderRetry) return { kind: 'retry', retryAfterMs: error.retryAfterMs };
    // Do not include Playwright's error message: it can contain a submitted list in a URL.
    return { kind: 'retry' };
  } finally {
    signal.removeEventListener('abort', abort);
    await context.close().catch(() => {});
  }
}

const browserOptions = { chromiumSandbox: true, timeout: 8_000 };

function requireLocalWorker() {
  if (process.env.VERCEL === '1') throw new Error('Use the scheduled analyzer endpoint on Vercel.');
}

export async function checkAnalyzerBrowser() {
  requireLocalWorker();
  const browser = await chromium.launch(browserOptions);
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent('<title>Deck Ledger worker</title>', { timeout: 5_000 });
    if (await page.title() !== 'Deck Ledger worker') throw new Error('Chromium did not render the offline readiness page.');
  } finally {
    await browser.close();
  }
}

/** Each tick reuses one browser but creates a separate context per deck. */
export async function runBrowserAnalyzerTick(batch?: AnalyzerBatchOptions, sharedBrowser?: Browser) {
  if (!sharedBrowser) requireLocalWorker();
  let browser = sharedBrowser ? Promise.resolve(sharedBrowser) : undefined;
  const runners: ActiveAnalyzerProvider[] = [];
  for (const provider of Object.values(analyzerProviders())) {
    if (provider.mode === null) continue;
    runners.push('analyze' in provider ? provider : {
      ...provider,
      analyze(deck, signal) {
        signal.throwIfAborted();
        browser ??= chromium.launch(browserOptions);
        return browse(browser, provider.id, deck, signal);
      },
    });
  }
  try {
    return await runAnalyzerTick(runners, batch);
  } finally {
    if (!sharedBrowser) await browser?.then(instance => instance.close()).catch(() => {});
  }
}
