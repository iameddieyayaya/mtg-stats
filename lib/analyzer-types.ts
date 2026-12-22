export const ANALYZERS = { 'edh-power-level': 'EDH Power Level', edhcheck: 'EDHcheck' } as const;
export type AnalyzerId = keyof typeof ANALYZERS;
export const ANALYZER_IDS = Object.keys(ANALYZERS) as AnalyzerId[];
export const isAnalyzerId = (value: unknown): value is AnalyzerId => typeof value === 'string' && Object.hasOwn(ANALYZERS, value);

export type AnalyzerMode = 'mock' | 'live';

export function analyzerAccepts(mode: AnalyzerMode | null, id: AnalyzerId, commanders: number) {
  return mode === 'mock' || (mode === 'live' && commanders > 0 && (id !== 'edhcheck' || commanders === 1));
}

export function analyzerResultUrl(id: AnalyzerId, raw: string | null | undefined): string | null {
  // Power Level prefill and EDHcheck ?list= URLs contain decklists, not durable results.
  const url = id === 'edhcheck' && raw ? URL.parse(raw) : null;
  if (!url || url.origin !== 'https://edhcheck.com' || url.username || url.password || url.hash
    || !/^\/analyze\/?$/.test(url.pathname) || url.searchParams.size !== 1) return null;
  return /^[A-Za-z0-9_-]{8,128}$/.test(url.searchParams.get('deck') ?? '') ? url.href : null;
}
export type AnalyzerStatus = 'Pending' | 'Analyzing' | 'Completed' | 'Outdated' | 'Unavailable' | 'Failed';
export type AnalyzerScope = { kind: 'legacy' } | { kind: 'account'; userId: string; profile: string };
export const LEGACY_ANALYZER_SCOPE = { kind: 'legacy' } as const satisfies AnalyzerScope;
export type AnalyzerField = { label: string; value: string };
export type AnalyzerSummary = { status: AnalyzerStatus; score: number | null; mock: boolean; stale: boolean };
export type AnalyzerReport = AnalyzerSummary & {
  message: string | null;
  completedAt: string | null;
  updatedAt: string | null;
  nextAttemptAt: string | null;
  breakdown: AnalyzerField[];
  bracket: number | null;
  resultUrl: string | null;
};
export type AnalyzerSetting = { mode: AnalyzerMode | null; consented: boolean; hasConsent?: boolean; message: string | null };
