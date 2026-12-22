import { runScheduledAccountSync } from '../lib/account-sync';
import { runAnalyzerTick } from '../lib/analyzer-worker';
import { db } from '../lib/store';
import { runSync } from '../lib/sync';

try {
  const result = await runSync('scheduled');
  if (result.status !== 'idle' && result.status !== 'busy') console.log(new Date().toISOString(), result);
  const accounts = await runScheduledAccountSync();
  if (accounts.steps) console.log(new Date().toISOString(), { accounts });
  const analyses = await runAnalyzerTick();
  if (analyses.dispatched || analyses.attempted) console.log(new Date().toISOString(), analyses);
} finally {
  await db().end();
}
