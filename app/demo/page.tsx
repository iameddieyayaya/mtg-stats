import Link from 'next/link';
import { cookies } from 'next/headers';
import { dashboardAnalytics } from '@/lib/analytics';
import { loginConfigured, loginMode, sessionRole } from '@/lib/auth';
import { recommendedBracket } from '@/lib/commander-bracket';
import { DEMO_DECKS, DEMO_SETTINGS, DEMO_SOURCE } from '@/lib/demo-fixtures';
import { getSettings, listTracked } from '@/lib/store';
import { sourceStatus } from '@/lib/source';
import { PRICE_MARKET_COOKIE, deckLabel, priceMarketOf } from '@/lib/types';
import { readAnalyzerSettings, readAnalyzerSummaries } from '@/lib/analyzer-store';
import { enabledAnalyzerIds } from '@/lib/analyzer-providers';
import { LEGACY_ANALYZER_SCOPE } from '@/lib/analyzer-types';
import { AnalyzerSettings } from '../analyzer-panels';
import { mutate } from '../actions';
import { Dashboard } from '../dashboard';
import styles from '../secondary.module.css';

type Flash = { notice?: string; error?: string; signIn?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Flash> }) {
  const [flash, role, cookieStore] = await Promise.all([searchParams, sessionRole(), cookies()]);
  const demo = loginMode() === 'demo';
  const configured = loginConfigured();
  const owner = role === 'owner';
  if (!role && (demo || flash.signIn === '1')) {
    return (
      <main className={styles.login}>
        <div className={styles.eyebrow}><span className={styles.mark}>✦</span> MTG / {demo ? 'READ-ONLY DEMO' : 'OWNER ACCESS'}</div>
        <h1>Deck Ledger<span>.</span></h1>
        <p>{demo ? 'Sign in to explore the read-only synthetic deck comparison.' : 'Sign in to manage favorites, scoring rules, and sync.'}</p>
        {flash.error && <p className={styles.error} role="alert">{flash.error}</p>}
        {!configured ? <p className={styles.callout}>Sign-in is not configured on the server.</p> : (
          <form action={mutate} className={styles.form}>
            <input type="hidden" name="op" value="login" />
            <label>{demo ? 'Demo password' : 'Owner password'}<input type="password" autoComplete="current-password" name="key" required maxLength={512} /></label>
            <button className={styles.primary}>Sign in</button>
          </form>
        )}
        {!demo && <nav className={styles.nav} aria-label="Dashboard navigation"><Link href="/demo">← Back to comparison</Link></nav>}
      </main>
    );
  }
  const [decks, { settings, discovery }] = owner
    ? await Promise.all([listTracked(), getSettings()])
    : [DEMO_DECKS, { settings: DEMO_SETTINGS, discovery: null }];
  const source = owner ? sourceStatus(settings.profile) : DEMO_SOURCE;
  const priceMarket = priceMarketOf(cookieStore.get(PRICE_MARKET_COOKIE)?.value);
  const { rows, favoriteCards, roleManaByDeck } = dashboardAnalytics(decks, settings, priceMarket, recommendedBracket);
  const [analyzerSummaries, analyzerSettings] = owner ? await Promise.all([
    readAnalyzerSummaries(LEGACY_ANALYZER_SCOPE, decks.filter(deck => deck.isFavorite)),
    readAnalyzerSettings(LEGACY_ANALYZER_SCOPE),
  ]) : [{}, null];
  const roster = owner ? decks.map(deck => ({ id: deck.id, isFavorite: deck.isFavorite, paused: deck.paused, importedAt: deck.importedAt, lastSuccess: deck.lastSuccess, lastError: deck.lastError, name: deckLabel(deck) })) : [];
  const account = role ? 'sign-out' : configured ? 'sign-in' : null;
  return <Dashboard data={{ decks: roster, rows, favoriteCards, roleManaByDeck, priceMarket, settings, discovery: owner ? discovery : null, source }} analyzerSummaries={analyzerSummaries}
    enabledAnalyzers={owner ? enabledAnalyzerIds() : []} analyzerSettings={analyzerSettings ? <AnalyzerSettings settings={analyzerSettings} personal={false} /> : null}
    deckBase="/decks" exportBase="/api/export" account={account} demo={!owner} notice={flash.notice} error={flash.error} />;
}
