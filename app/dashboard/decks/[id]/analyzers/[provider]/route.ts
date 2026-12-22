import { readAnalyzerReport } from '@/lib/analyzer-store';
import { isAnalyzerId } from '@/lib/analyzer-types';
import { deckLabel } from '@/lib/types';
import { loadAccountDeck } from '../../load-deck';

export const runtime = 'nodejs';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; provider: string }> }) {
  const { provider } = await params;
  const { deck, scope } = await loadAccountDeck(params);
  if (!isAnalyzerId(provider)) return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  const reports = await readAnalyzerReport(scope, deck);
  return Response.json({ deckName: deckLabel(deck), report: reports[provider] }, {
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
}
