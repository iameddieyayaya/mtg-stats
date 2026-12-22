import type { NextRequest } from 'next/server';
import { comparisonModel, favoriteRows, type DeckComparisonScope } from './analytics';
import { recommendedBracket } from './commander-bracket';
import { comparisonCsv } from './comparison-csv';
import { PRICE_MARKET_COOKIE, priceMarketOf, type Settings, type TrackedDeck } from './types';

export function favoriteExportResponse(request: NextRequest, decks: TrackedDeck[], settings: Pick<Settings, 'mappings' | 'scoringRules'>, scope: DeckComparisonScope = 'favorites') {
  const market = priceMarketOf(request.cookies.get(PRICE_MARKET_COOKIE)?.value);
  const model = comparisonModel(favoriteRows(decks, settings, market, recommendedBracket, scope), request.nextUrl.searchParams);
  return new Response(comparisonCsv(model), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="deck-ledger-comparison.csv"',
      'Cache-Control': 'private, no-store',
    },
  });
}
