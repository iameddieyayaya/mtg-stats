import Link from 'next/link';
import { cookies } from 'next/headers';
import { DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES, PRICE_MARKET_COOKIE, priceMarketOf } from '@/lib/types';
import { DeckDetailView, type DeckDetailFlash } from '../../../deck-detail-view';
import styles from '../../../secondary.module.css';
import { loadAccountDeck } from './load-deck';

export default async function AccountDeckDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<DeckDetailFlash> }) {
  const [{ deck }, flash, cookieStore] = await Promise.all([loadAccountDeck(params), searchParams, cookies()]);
  return <DeckDetailView
    deck={deck}
    settings={{ mappings: DEFAULT_MAPPINGS, scoringRules: DEFAULT_SCORING_RULES }}
    market={priceMarketOf(cookieStore.get(PRICE_MARKET_COOKIE)?.value)}
    flash={flash}
    deckHref={`/dashboard/decks/${deck.id}`}
    backHref="/dashboard"
    demo={false}
    controls={<section className={styles.panel} aria-labelledby="manage-title">
      <div className={styles.eyebrow}>02 / DECK SOURCE</div>
      <h2 id="manage-title">Snapshot controls</h2>
      <p>Import a new Moxfield export to replace this profile’s text snapshot, or sync an approved profile. Your saved snapshot stays visible until a replacement succeeds.</p>
      <Link className={styles.primary} href="/connect">Add or sync decks</Link>
    </section>}
  />;
}
