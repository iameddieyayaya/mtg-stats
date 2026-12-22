import { analyzerProviders } from '@/lib/analyzer-providers';
import { analyzerTransaction } from '@/lib/analyzer-store';
import { isCronScheduler } from '@/lib/auth';

export const runtime = 'nodejs';
export const maxDuration = 150;

function limit(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const start = Date.now();
  if (!isCronScheduler(request.headers.get('authorization'))) return new Response('Unauthorized', { status: 401 });
  if (process.env.VERCEL_ENV === 'preview' && process.env.ANALYZER_PREVIEW_SMOKE === 'yes') {
    const { probeServerlessAnalyzerBrowser } = await import('@/lib/analyzer-serverless');
    const report = await probeServerlessAnalyzerBrowser();
    console.info('Analyzer preview Chromium readiness:', report.sandboxed.status, report.offline?.status ?? 'not run');
    return json(report);
  }
  // A preview deployment cannot run real jobs even if it inherits production flags or a database.
  if (process.env.VERCEL_ENV !== 'production' || !Object.values(analyzerProviders()).some(provider => provider.mode === 'live')) {
    return json({ status: 'disabled', dispatched: 0, attempted: 0 });
  }
  const deadline = start + limit(process.env.ANALYZER_EXECUTION_MS, 115_000, 10_000, 130_000);
  const maxJobs = limit(process.env.ANALYZER_BATCH_SIZE, 2, 1, 8);
  const jobTimeoutMs = limit(process.env.ANALYZER_JOB_TIMEOUT_MS, 35_000, 5_000, 35_000);
  try {
    return await analyzerTransaction(async client => {
      // Release the slot on transaction end, including an instance crash. Job rows and
      // rate reservations use separate transactions so progress survives this request.
      const { rows: [slot] } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock(542801, 712) AS locked');
      if (!slot.locked) return json({ status: 'busy', dispatched: 0, attempted: 0 });
      const [{ runBrowserAnalyzerTick }, { launchServerlessAnalyzerBrowser }] = await Promise.all([
        import('@/lib/analyzer-browser-worker'), import('@/lib/analyzer-serverless'),
      ]);
      // Do not claim a job or reserve provider capacity unless Chromium can start sandboxed.
      const browser = await launchServerlessAnalyzerBrowser();
      try {
        const result = await runBrowserAnalyzerTick({ maxJobs, deadline, jobTimeoutMs }, browser);
        return json({ status: 'done', ...result, elapsedMs: Date.now() - start });
      } finally {
        await browser.close();
      }
    });
  } catch {
    // Driver/browser errors can contain request addresses or connection information.
    console.error('Analyzer schedule tick failed; persisted job leases remain recoverable.');
    return json({ status: 'unavailable' }, 503);
  }
}
