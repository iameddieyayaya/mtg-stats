import Link from 'next/link';
import { cookies } from 'next/headers';
import { favoriteCardIndex, favoriteRows, roleManaCurve } from '@/lib/analytics';
import { loginConfigured, loginMode, sessionRole } from '@/lib/auth';
import { getSettings, listTracked } from '@/lib/store';
import { sourceStatus } from '@/lib/source';
import { PRICE_MARKET_COOKIE, PROFILE, SCORED_ROLES, deckLabel, priceMarketOf } from '@/lib/types';
import { mutate } from './actions';
import { Dashboard } from './dashboard';
import styles from './secondary.module.css';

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
        <p>{demo ? <>The read-only comparison for <strong>{PROFILE}</strong>&apos;s Moxfield decks.</> : 'Sign in to manage favorites, scoring rules, and sync.'}</p>
        {flash.error && <p className={styles.error} role="alert">{flash.error}</p>}
        {!configured ? <p className={styles.callout}>Sign-in is not configured on the server.</p> : (
          <form action={mutate} className={styles.form}>
            <input type="hidden" name="op" value="login" />
            <label>{demo ? 'Demo password' : 'Owner password'}<input type="password" autoComplete="current-password" name="key" required maxLength={512} /></label>
            <button className={styles.primary}>Sign in</button>
          </form>
        )}
        {!demo && <nav className={styles.nav} aria-label="Dashboard navigation"><Link href="/">← Back to comparison</Link></nav>}
      </main>
    );
  }
  const [decks, { settings, discovery }] = await Promise.all([listTracked(), getSettings()]);
  const source = sourceStatus(settings.profile);
  const priceMarket = priceMarketOf(cookieStore.get(PRICE_MARKET_COOKIE)?.value);
  const rows = favoriteRows(decks, settings, priceMarket);
  const favoriteCards = favoriteCardIndex(decks);
  const roleManaByDeck = Object.fromEntries(decks.filter(deck => deck.isFavorite).map(deck => [
    deck.id, Object.fromEntries(SCORED_ROLES.map(role => [role, roleManaCurve(deck, settings, role)])),
  ]));
  const roster = owner ? decks.map(deck => ({ id: deck.id, isFavorite: deck.isFavorite, paused: deck.paused, importedAt: deck.importedAt, lastSuccess: deck.lastSuccess, lastError: deck.lastError, name: deckLabel(deck) })) : [];
  const account = role ? 'sign-out' : configured ? 'sign-in' : null;
  return <Dashboard data={{ decks: roster, rows, favoriteCards, roleManaByDeck, priceMarket, settings, discovery: owner ? discovery : null, source }} account={account} notice={flash.notice} error={flash.error} />;
}
