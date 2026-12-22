import { runAnalyzerTick } from '@/lib/analyzer-worker';
import { isScheduler } from '@/lib/auth';
import { runSync } from '@/lib/sync';

export async function POST(request: Request) {
  if (!isScheduler(request.headers.get('authorization'))) return new Response('Unauthorized', { status: 401 });
  const result = await runSync('scheduled');
  await runAnalyzerTick();
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
