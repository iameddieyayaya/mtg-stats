import type { NextRequest } from 'next/server';
import { comparisonModel, favoriteRows } from '@/lib/analytics';
import { comparisonCsv } from '@/lib/comparison-csv';
import { loginMode, sessionRole } from '@/lib/auth';
import { getSettings, listTracked } from '@/lib/store';
import { PRICE_MARKET_COOKIE, priceMarketOf } from '@/lib/types';

export async function GET(request: NextRequest) {
  if (loginMode() === 'demo' && !await sessionRole(request)) return new Response('Unauthorized', { status: 401 });
  const [decks, { settings }] = await Promise.all([listTracked(), getSettings()]);
  const market = priceMarketOf(request.cookies.get(PRICE_MARKET_COOKIE)?.value);
  const model = comparisonModel(favoriteRows(decks, settings, market), request.nextUrl.searchParams);
  return new Response(comparisonCsv(model), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="deck-ledger-comparison.csv"',
      'Cache-Control': 'private, no-store',
    },
  });
}
