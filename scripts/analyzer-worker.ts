import { checkAnalyzerBrowser, runBrowserAnalyzerTick } from '../lib/analyzer-browser-worker';
import { analyzerProviders } from '../lib/analyzer-providers';
import { db } from '../lib/store';

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check') {
    const migrations = ['008_deck_analyzers.sql', '009_analyzer_browser_results.sql', '012_account_inventory_analyzers.sql'];
    const { rows: [schema] } = await db().query<{ applied: number }>(
      'SELECT count(*)::int AS applied FROM deck_ledger_migrations WHERE name = ANY($1::text[])', [migrations],
    );
    if (schema.applied !== migrations.length) throw new Error('Database is missing analyzer migrations. Apply them before starting the worker.');
    await checkAnalyzerBrowser();
    const live = Object.values(analyzerProviders()).filter(provider => provider.mode === 'live').map(provider => provider.id);
    console.log(`Analyzer database and sandboxed Chromium are ready (offline check). Live providers: ${live.join(', ') || 'none'}.`);
  } else {
    if (args.length) throw new Error('Usage: npm run analyzers:worker -- [--check]');
    const result = await runBrowserAnalyzerTick();
    if (result.dispatched || result.attempted) console.log(result);
  }
} finally {
  if (process.env.DATABASE_URL) await db().end();
}
