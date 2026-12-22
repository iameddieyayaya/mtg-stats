import { cookies } from 'next/headers';
import { activeSnapshot } from '@/lib/analytics';
import { DEMO_SETTINGS } from '@/lib/demo-fixtures';
import { getSettings } from '@/lib/store';
import { sourceStatus } from '@/lib/source';
import { DEMO_DECK_PREFIX, PRICE_MARKET_COOKIE, deckLabel, priceMarketOf } from '@/lib/types';
import { mutate } from '../../actions';
import { DeckDetailView, type DeckDetailFlash } from '../../deck-detail-view';
import { ExportFields } from '../../export-fields';
import styles from '../../secondary.module.css';
import { loadLegacyDeck } from './load-deck';

export default async function Detail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<DeckDetailFlash> }) {
  const [{ deck, owner }, flash, cookieStore] = await Promise.all([loadLegacyDeck(params), searchParams, cookies()]);
  const { id } = deck;
  const demo = id.startsWith(DEMO_DECK_PREFIX);
  const settings = owner ? (await getSettings()).settings : DEMO_SETTINGS;
  const label = deckLabel(deck);
  const snapshot = activeSnapshot(deck);
  const market = priceMarketOf(cookieStore.get(PRICE_MARKET_COOKIE)?.value);
  const controls = owner ? <section className={styles.panel} aria-labelledby="manage-title">
    <div className={styles.eyebrow}>02 / DECK SOURCE</div>
    <h2 id="manage-title">Snapshot controls</h2>
    <form action={mutate} className={styles.form}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="strategy" />
      <label>Local strategy<input name="strategy" maxLength={160} defaultValue={deck.strategy ?? ''} placeholder={snapshot?.strategy ?? 'e.g. Artifact recursion'} /></label>
      <button>Save strategy</button>
    </form>
    {!demo && deck.isFavorite && sourceStatus().refresh && <form action={mutate} className={styles.form}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="refresh" /><input type="hidden" name="detail" value="yes" />
      <button>Refresh this deck</button>
    </form>}
    <hr />
    <h3>Import a Moxfield export</h3>
    <p><strong>Public:</strong> use More → Download / Export → Copy for Moxfield. This supplies the list and printing IDs for card analytics, but not complete tag coverage.</p>
    <p><strong>Owner:</strong> open the deck while signed in to Moxfield and copy its Bulk Edit text, not the public export. Include complete main and <code>COMMANDER:</code> sections, leaving the latter empty for decks without commanders. Prefix separately copied companion, sideboard and maybeboard text with the corresponding heading.</p>
    <form action={mutate} className={styles.form}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="import" />
      <ExportFields defaultName={deck.importedSnapshot?.name ?? label} />
      <button className={styles.primary}>Save export</button>
    </form>
  </section> : undefined;
  return <DeckDetailView deck={deck} settings={settings} market={market} flash={flash} deckHref={`/decks/${id}`} backHref="/demo" demo={demo} controls={controls} />;
}
