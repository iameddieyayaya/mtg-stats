import { readAnalyzerReport } from '@/lib/analyzer-store';
import { isAnalyzerId, LEGACY_ANALYZER_SCOPE } from '@/lib/analyzer-types';
import { deckLabel } from '@/lib/types';
import { loadLegacyDeck } from '../../load-deck';

export const runtime = 'nodejs';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; provider: string }> }) {
  const { provider } = await params;
  const { deck, owner } = await loadLegacyDeck(params);
  if (!owner || !isAnalyzerId(provider)) return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  const reports = await readAnalyzerReport(LEGACY_ANALYZER_SCOPE, deck);
  return Response.json({ deckName: deckLabel(deck), report: reports[provider] }, {
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
}
