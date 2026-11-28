import { favoriteRows } from '@/lib/analytics';
import { isOwner, loginConfigured } from '@/lib/auth';
import { getSettings, listTracked } from '@/lib/store';
import { sourceStatus } from '@/lib/source';
import { PROFILE, deckLabel } from '@/lib/types';
import { mutate } from './actions';
import { Dashboard } from './dashboard';
import styles from './secondary.module.css';

type Flash = { notice?: string; error?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Flash> }) {
  const [flash, owner] = await Promise.all([searchParams, isOwner()]);
  if (!owner) {
    const configured = loginConfigured();
    return (
      <main className={styles.login}>
        <div className={styles.eyebrow}><span className={styles.mark}>✦</span> MTG / OWNER ACCESS</div>
        <h1>Deck Ledger<span>.</span></h1>
        <p>The private comparison ledger for <strong>{PROFILE}</strong>&apos;s Moxfield decks.</p>
        {flash.error && <p className={styles.error} role="alert">{flash.error}</p>}
        {!configured ? <p className={styles.callout}>Set OWNER_KEY on the server to enable owner sign-in.</p> : (
          <form action={mutate} className={styles.form}>
            <input type="hidden" name="op" value="login" />
            <label>Owner key<input type="password" autoComplete="current-password" name="key" required maxLength={512} /></label>
            <button className={styles.primary}>Sign in</button>
          </form>
        )}
      </main>
    );
  }
  const [decks, { settings, discovery }] = await Promise.all([listTracked(), getSettings()]);
  const source = sourceStatus(settings.profile);
  const rows = favoriteRows(decks, settings);
  const roster = decks.map(deck => ({ id: deck.id, isFavorite: deck.isFavorite, paused: deck.paused, importedAt: deck.importedAt, lastSuccess: deck.lastSuccess, lastError: deck.lastError, name: deckLabel(deck) }));
  return <Dashboard data={{ decks: roster, rows, settings, discovery, source }} notice={flash.notice} error={flash.error} />;
}
