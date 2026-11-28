import { comparisonModel, favoriteRows } from '@/lib/analytics';
import { comparisonCsv } from '@/lib/comparison-csv';
import { sessionRole } from '@/lib/auth';
import { getSettings, listTracked } from '@/lib/store';

export async function GET(request: Request) {
  if (!await sessionRole()) return new Response('Unauthorized', { status: 401 });
  const [decks, { settings }] = await Promise.all([listTracked(), getSettings()]);
  const query = new URL(request.url).searchParams;
  const model = comparisonModel(favoriteRows(decks, settings), {
    columnIds: query.getAll('column'),
    filters: {
      search: query.get('search') ?? undefined,
      color: query.get('color') ?? undefined,
      status: query.get('status') ?? undefined,
    },
  });
  return new Response(comparisonCsv(model), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="deck-ledger-comparison.csv"',
      'Cache-Control': 'private, no-store',
    },
  });
}
