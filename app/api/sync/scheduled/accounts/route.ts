import { runScheduledAccountSync } from '@/lib/account-sync';
import { runAnalyzerTick } from '@/lib/analyzer-worker';
import { isScheduler } from '@/lib/auth';

export const maxDuration = 150;

export async function POST(request: Request) {
  if (!isScheduler(request.headers.get('authorization'))) return new Response('Unauthorized', { status: 401 });
  const result = await runScheduledAccountSync();
  await runAnalyzerTick();
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
