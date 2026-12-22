import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { accountSession } from '@/lib/account-auth';
import { getAccountCollectionCounts, getAccountWorkspace, listAccountDecks } from '@/lib/account-store';
import { dashboardAnalytics } from '@/lib/analytics';
import { recommendedBracket } from '@/lib/commander-bracket';
import { DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES, PRICE_MARKET_COOKIE, priceMarketOf, type Settings } from '@/lib/types';
import { readAnalyzerSettings, readAnalyzerSummaries } from '@/lib/analyzer-store';
import { enabledAnalyzerIds } from '@/lib/analyzer-providers';
import { queueAccountSync } from '../account-actions';
import { AnalyzerSettings } from '../analyzer-panels';
import { Dashboard } from '../dashboard';

export const maxDuration = 150;

type Flash = { notice?: string; error?: string; view?: string };

export default async function AccountDashboard({ searchParams }: { searchParams: Promise<Flash> }) {
  const session = await accountSession(await headers());
  if (!session) redirect('/sign-in');
  const [workspace, cookieStore, flash] = await Promise.all([getAccountWorkspace(session.user.id), cookies(), searchParams]);
  const counts = workspace ? await getAccountCollectionCounts(session.user.id, workspace.profile) : { all: 0, favorites: 0 };
  const view = flash.view === 'favorites' || (flash.view !== 'all' && counts.favorites > 0) ? 'favorites' : 'all';
  const syncing = Boolean(workspace?.syncRun && !workspace.retryWaiting);
  const decks = workspace ? await listAccountDecks(session.user.id, workspace.profile, view) : [];
  const displayed = workspace?.syncRun && !workspace.lastSyncAt && !decks.some(deck => deck.remoteSnapshot || deck.importedSnapshot) ? [] : decks;
  const scope = workspace ? { kind: 'account' as const, userId: session.user.id, profile: workspace.profile } : null;
  const [analyzerSummaries, analyzerSettings] = scope ? await Promise.all([
    readAnalyzerSummaries(scope, displayed), readAnalyzerSettings(scope),
  ]) : [{}, null];
  const priceMarket = priceMarketOf(cookieStore.get(PRICE_MARKET_COOKIE)?.value);
  const settings: Settings = {
    profile: workspace?.profile ?? '',
    mappings: DEFAULT_MAPPINGS,
    scoringRules: DEFAULT_SCORING_RULES,
    intervalMinutes: 60,
    scheduled: false,
    lastRun: null,
    lastSuccess: workspace?.lastSyncAt ?? null,
    nextRun: null,
  };
  return <Dashboard
    data={{ ...dashboardAnalytics(displayed, settings, priceMarket, recommendedBracket, view), decks: [], settings, priceMarket, discovery: null, source: { refresh: false, discovery: false, favorites: false } }}
    deckBase="/dashboard/decks"
    exportBase="/api/dashboard/export"
    account="personal"
    analyzerSummaries={analyzerSummaries}
    enabledAnalyzers={workspace ? enabledAnalyzerIds() : []}
    analyzerSettings={scope && analyzerSettings ? <AnalyzerSettings settings={analyzerSettings} personal profile={scope.profile} /> : null}
    workspace={{
      profile: workspace?.profile ?? null, totalDecks: counts.all, totalFavorites: counts.favorites,
      lastSyncAt: workspace?.lastSyncAt ?? null, syncing, failed: workspace?.retryWaiting || Boolean(workspace?.syncError && !workspace.syncRun), view,
    }}
    refreshWorkspace={workspace ? queueAccountSync : undefined}
    notice={flash.notice}
    error={flash.error}
  />;
}
