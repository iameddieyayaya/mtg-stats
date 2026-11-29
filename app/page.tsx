import { favoriteRows } from '@/lib/analytics';
import { loginConfigured, loginMode, sessionRole } from '@/lib/auth';
import { getSettings, listTracked } from '@/lib/store';
import { sourceStatus } from '@/lib/source';
import { PROFILE, deckLabel } from '@/lib/types';
import { mutate } from './actions';
import { Dashboard } from './dashboard';
import styles from './secondary.module.css';

type Flash = { notice?: string; error?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Flash> }) {
  const [flash, role] = await Promise.all([searchParams, sessionRole()]);
  if (!role) {
    const configured = loginConfigured();
    const demo = loginMode() === 'demo';
    return (
      <main className={styles.login}>
        <div className={styles.eyebrow}><span className={styles.mark}>✦</span> MTG / {demo ? 'READ-ONLY DEMO' : 'OWNER ACCESS'}</div>
        <h1>Deck Ledger<span>.</span></h1>
        <p>The private comparison ledger for <strong>{PROFILE}</strong>&apos;s Moxfield decks.</p>
        {flash.error && <p className={styles.error} role="alert">{flash.error}</p>}
        {!configured ? <p className={styles.callout}>Sign-in is not configured on the server.</p> : (
          <form action={mutate} className={styles.form}>
            <input type="hidden" name="op" value="login" />
            <label>{demo ? 'Demo password' : 'Owner password'}<input type="password" autoComplete="current-password" name="key" required maxLength={512} /></label>
            <button className={styles.primary}>Sign in</button>
          </form>
        )}
      </main>
    );
  }
  const [decks, { settings, discovery }] = await Promise.all([listTracked(), getSettings()]);
  const source = sourceStatus(settings.profile);
  const rows = favoriteRows(decks, settings);
  const roster = (role === 'owner' ? decks : decks.filter(deck => deck.isFavorite))
    .map(deck => ({ id: deck.id, isFavorite: deck.isFavorite, paused: deck.paused, importedAt: deck.importedAt, lastSuccess: deck.lastSuccess, lastError: deck.lastError, name: deckLabel(deck) }));
  return <Dashboard data={{ decks: roster, rows, settings, discovery: role === 'owner' ? discovery : null, source }} notice={flash.notice} error={flash.error} />;
}
