import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { accountSession } from '../../lib/account-auth';
import { getAccountWorkspace } from '../../lib/account-store';
import { connectProfile, importExport } from '../account-actions';
import { ExportFields } from '../export-fields';
import styles from '../secondary.module.css';

export const maxDuration = 150;

export default async function ConnectPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await accountSession(await headers());
  if (!session) redirect('/sign-in');
  const [workspace, { error }] = await Promise.all([getAccountWorkspace(session.user.id), searchParams]);
  const profileField = <label>Moxfield username or profile URL
    <input name="profile" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} defaultValue={workspace?.profile} required maxLength={512} />
  </label>;
  return <main className={styles.shell}>
    <nav className={styles.nav} aria-label="Account navigation"><Link href="/">Deck Ledger</Link><Link href="/tagging-guide">Tagging guide</Link></nav>
    <header className={styles.heading}>
      <h1>Connect Moxfield</h1>
      <p>Connect once to sync your public decks and Favorites automatically.</p>
    </header>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.grid}>
      <section className={styles.panel} aria-labelledby="connect-title">
        <h2 id="connect-title">Moxfield profile</h2>
        <form action={connectProfile} className={styles.form}>
          {profileField}
          <button className={styles.primary}>Connect profile</button>
        </form>
      </section>
      <section className={styles.panel} id="import-deck" aria-labelledby="import-title">
        <h2 id="import-title">Import a Moxfield export</h2>
        <p>Paste a public export or your own Bulk Edit text to save an individual deck.</p>
        <form action={importExport} className={styles.form}>
          {!workspace && profileField}
          <label>Moxfield deck URL<input name="deckUrl" type="url" required /></label>
          <ExportFields />
          <button className={styles.primary}>Save export</button>
        </form>
        <p><Link href="/dashboard">Open dashboard</Link></p>
      </section>
    </div>
  </main>;
}
