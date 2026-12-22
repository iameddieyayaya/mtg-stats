import type { AnalyzerDeck } from './analyzer-deck';
import { ANALYZER_IDS, type AnalyzerField, type AnalyzerId, type AnalyzerMode } from './analyzer-types';

export type AnalyzerOutcome =
  | { kind: 'completed'; score: number | null; bracket?: number; resultUrl?: string; breakdown: AnalyzerField[] }
  | { kind: 'retry'; retryAfterMs?: number }
  | { kind: 'failed' }
  | { kind: 'blocked' };

export type ActiveAnalyzerProvider = {
  id: AnalyzerId;
  mode: AnalyzerMode;
  intervalMs: number;
  analyze(deck: AnalyzerDeck, signal: AbortSignal): Promise<AnalyzerOutcome>;
};
export type BrowserAnalyzerProvider = { id: AnalyzerId; mode: 'live'; intervalMs: number };
export type AnalyzerProvider = ActiveAnalyzerProvider | BrowserAnalyzerProvider | { id: AnalyzerId; mode: null; message: string };

function mockEnabled(flag: string | undefined) {
  return flag === 'mock' && process.env.VERCEL_ENV !== 'production'
    && (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test');
}

function browserRegistration(id: AnalyzerId, mode: string | undefined, approved: string | undefined, interval: string | undefined): BrowserAnalyzerProvider | null {
  if (mode !== 'browser' || approved !== 'yes' || !interval || !/^[1-9]\d*$/.test(interval)) return null;
  const intervalMs = Number(interval);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 86_400_000) return null;
  return { id, mode: 'live', intervalMs };
}

function edhPowerLevel(): AnalyzerProvider {
  const live = browserRegistration('edh-power-level', process.env.EDH_POWER_LEVEL_MODE, process.env.EDH_POWER_LEVEL_BROWSER_APPROVED, process.env.EDH_POWER_LEVEL_INTERVAL_MS);
  if (live) return live;
  if (!mockEnabled(process.env.EDH_POWER_LEVEL_MODE)) {
    return { id: 'edh-power-level', mode: null, message: 'EDH Power Level automation is not enabled.' };
  }
  return {
    id: 'edh-power-level', mode: 'mock', intervalMs: 1000,
    async analyze(deck, signal) {
      signal.throwIfAborted();
      return { kind: 'completed', score: 1 + (parseInt(deck.hash.slice(0, 4), 16) % 91) / 10,
        breakdown: [
          { label: 'Result source', value: 'Local test fixture · not calculated by EDH Power Level' },
          { label: 'Distinct card entries', value: String(deck.cards.length) },
          { label: 'Marked commanders', value: String(deck.cards.filter(card => card.board === 'commander').length) },
        ] };
    },
  };
}

function edhcheck(): AnalyzerProvider {
  const live = browserRegistration('edhcheck', process.env.EDHCHECK_MODE, process.env.EDHCHECK_BROWSER_APPROVED, process.env.EDHCHECK_INTERVAL_MS);
  if (live) return live;
  if (!mockEnabled(process.env.EDHCHECK_MODE)) {
    return { id: 'edhcheck', mode: null, message: 'EDHcheck automation is not enabled.' };
  }
  return {
    id: 'edhcheck', mode: 'mock', intervalMs: 1000,
    async analyze(deck, signal) {
      signal.throwIfAborted();
      return { kind: 'completed', score: 1 + (parseInt(deck.hash.slice(4, 8), 16) % 91) / 10,
        breakdown: [
          { label: 'Result source', value: 'Local test fixture · not calculated by EDHcheck' },
          { label: 'Primary deck copies', value: String(deck.cards.reduce((count, card) => count + card.quantity, 0)) },
          { label: 'Primary board layout', value: deck.cards[0]?.board === 'decklist' ? 'Combined' : 'Separated' },
        ] };
    },
  };
}

// Web requests register and enqueue providers; only analyzer workers supply browser runners.
export function analyzerProviders(): Record<AnalyzerId, AnalyzerProvider> {
  return { 'edh-power-level': edhPowerLevel(), edhcheck: edhcheck() };
}

export function enabledAnalyzerIds(): AnalyzerId[] {
  const providers = analyzerProviders();
  return ANALYZER_IDS.filter(id => providers[id].mode !== null);
}
