import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { CURVE_BINS, activeSnapshot, manaDetails, priceDetails, scoreFormula, tagDetails } from '@/lib/analytics';
import { loginMode, sessionRole } from '@/lib/auth';
import { getSettings, getTracked, isDeckId } from '@/lib/store';
import { sourceStatus } from '@/lib/source';
import { BOARDS, BOARD_NAMES, DEMO_DECK_PREFIX, PRICE_MARKET_COOKIE, PRICE_MARKETS, SCORE_LABELS, TAG_COLUMNS, deckLabel, deckUrl, isScoredRole, priceMarketOf, type Card } from '@/lib/types';
import { mutate } from '../../actions';
import styles from '../../secondary.module.css';

const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

function priceText(cents: number | null) {
  return cents === null ? 'Unavailable' : usd.format(cents / 100);
}

function Printing({ card }: { card: Card }) {
  if (!card.printing) return 'Unavailable';
  const { set, collector, finish } = card.printing;
  return <>{set.toUpperCase()} · {collector}{finish ? ` · ${finish}` : ''}</>;
}

function averageText(value: number | null | undefined) {
  return value == null ? 'Unavailable' : value.toFixed(2);
}

export default async function Detail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; error?: string; tag?: string; score?: string; mv?: string }> }) {
  const role = await sessionRole();
  if (!role && loginMode() === 'demo') redirect('/');
  const [{ id }, flash, cookieStore] = await Promise.all([params, searchParams, cookies()]);
  if (!isDeckId(id)) notFound();
  const [deck, { settings }] = await Promise.all([getTracked(id), getSettings()]);
  if (!deck || (role !== 'owner' && !deck.isFavorite)) notFound();
  const demo = id.startsWith(DEMO_DECK_PREFIX);
  const label = deckLabel(deck);
  const snapshot = activeSnapshot(deck);
  const mana = manaDetails(snapshot);
  const withLands = flash.mv === 'with-lands';
  const selectedMana = withLands ? mana.withLands : mana.withoutLands;
  const curve = selectedMana.curve;
  const peak = curve ? Math.max(1, ...curve) : 1;
  const market = priceMarketOf(cookieStore.get(PRICE_MARKET_COOKIE)?.value);
  const pricing = priceDetails(snapshot, market);
  const { topFive } = pricing;
  const fallbackCopies = pricing.contributors.reduce((count, { card, fallbackFinish }) => count + (fallbackFinish ? card.quantity : 0), 0);
  const tags = tagDetails(deck, settings);
  const selectedScore = isScoredRole(flash.score) ? flash.score : null;
  const selectedCount = TAG_COLUMNS.find(column => !isScoredRole(column) && column === flash.tag);
  const selectedRole = selectedScore ?? selectedCount;
  return (
    <main className={styles.shell}>
      <nav aria-label="Deck navigation" className={styles.nav}><Link href="/">← Deck comparison</Link>{!demo && <a href={deckUrl(id)} rel="noreferrer" target="_blank">Open in Moxfield ↗</a>}</nav>
      <header className={styles.heading}>
        <div className={styles.eyebrow}><span className={styles.mark}>✦</span> CARD-BY-CARD / {deck.isFavorite ? 'FAVORITE' : 'TRACKED'}{deck.paused ? ' / PAUSED' : ''}</div>
        <h1>{label}</h1>
        <p>{demo ? 'Illustrative deck list for the demo; not a Moxfield deck.' : <>{deck.lastSuccess ? `Last remote success: ${date.format(new Date(deck.lastSuccess))} UTC` : 'No successful remote refresh'}{deck.importedAt ? ` · Owner export: ${date.format(new Date(deck.importedAt))} UTC` : ''}</>}</p>
      </header>
      {flash.error && <p className={styles.error} role="alert">{flash.error}</p>}
      {flash.notice && <p className={styles.callout} role="status">{flash.notice}</p>}
      {deck.lastError && <p className={styles.error} role="alert">Last refresh: {deck.lastError} Previous data stays visible.</p>}
      <section className={`${styles.panel} ${styles.curvePanel}`} id="mana-curve" aria-labelledby="curve-title">
        <h2 id="curve-title">Mana curve</h2>
        <nav className={styles.scopeTabs} aria-label="Mana curve scope">
          <Link prefetch={false} href={`/decks/${id}?mv=without-lands#mana-curve`} aria-current={!withLands ? 'page' : undefined}>Without lands</Link>
          <Link prefetch={false} href={`/decks/${id}?mv=with-lands#mana-curve`} aria-current={withLands ? 'page' : undefined}>With lands</Link>
        </nav>
        <p>Copies by stored mana value in the primary deck, {withLands ? 'including' : 'excluding'} lands. Averages are quantity-weighted from saved card values, not source-reported averages.</p>
        {curve ? <dl className={styles.curve} aria-label={`Mana curve bins: card copies ${withLands ? 'including' : 'excluding'} lands`}>
          {CURVE_BINS.map((bin, index) => <div key={bin}>
            <dt><span className="sr-only">Mana value </span>{bin}</dt>
            <dd><span className={styles.curveTrack} aria-hidden="true"><span style={{ height: `${curve[index] / peak * 100}%` }} /></span><strong>{curve[index]}</strong></dd>
          </div>)}
        </dl> : <p className={styles.curveUnavailable}>Curve unavailable: the saved primary boards or required card mana values{!withLands ? ' and types' : ''} are incomplete.</p>}
        <dl className={styles.averages} aria-label="Quantity-weighted average mana value">
          <div><dt>Avg. mana value · without lands</dt><dd>{averageText(mana.withoutLands.average)}</dd></div>
          <div><dt>Avg. mana value · with lands</dt><dd>{averageText(mana.withLands.average)}</dd></div>
          <div><dt>Included copies · {withLands ? 'with' : 'without'} lands</dt><dd>{selectedMana.copies ?? 'Unavailable'}</dd></div>
        </dl>
      </section>
      <section className={`${styles.panel} ${styles.pricePanel}`} id="price-details" aria-labelledby="price-title">
        <h2 id="price-title">Deck price · {PRICE_MARKETS[market]} · USD{pricing.partial ? ' · partial' : ''}</h2>
        <p className={styles.priceTotal}>{priceText(pricing.cents)}</p>
        <p>{pricing.pricedCopies} of {pricing.totalCopies ?? 'unknown'} primary copies priced. {pricing.partial ? 'Partial: unpriced copies are not treated as free.' : pricing.cents === null ? 'A verified USD price is unavailable.' : pricing.reported ? 'Provider-reported primary-deck total.' : 'Complete primary-deck price coverage.'}</p>
        {fallbackCopies > 0 && <p>{fallbackCopies} foil {fallbackCopies === 1 ? 'copy uses' : 'copies use'} a nonfoil price.</p>}
        <p>Provider: {pricing.source ?? 'Unavailable'} · Price as of: {pricing.asOf ? `${date.format(new Date(pricing.asOf))} UTC` : 'Unavailable'}</p>
        <p>{market === 'card-kingdom' ? 'This view uses Card Kingdom quotes saved from Moxfield. It never substitutes a different vendor.' : 'This view prefers TCGplayer Market quotes, then Scryfall for the same printing and finish.'} If a foil price is unavailable, the same printing’s nonfoil price is used and labeled below. Companion, sideboard and maybeboard are excluded. Deck price is not collection value.</p>
        <div className={styles.priceConcentration}>
          <h3>Top-five price concentration</h3>
          {topFive ? <>
            <p>{priceText(topFive.subtotalCents)} of {priceText(topFive.pricedSubtotalCents)} · {topFive.percentage === null
              ? 'Share unavailable because the priced subtotal is $0.00.'
              : `${percent.format(topFive.percentage / 100)} share of priced subtotal`}</p>
            <ol>{topFive.entries.map(({ card, totalCents, fallbackFinish }, index) => <li key={index}>
              <div><strong>{card.name}</strong> × {card.quantity}<small className={styles.boardLabel}>
                <Printing card={card} />{fallbackFinish && ' · Nonfoil fallback'}
              </small></div>
              <span>{priceText(totalCents)}</span>
            </li>)}</ol>
          </> : <p>{pricing.reported ? 'Unavailable: the provider reported a total without per-card contributions.' : 'Unavailable: no saved per-card quotes for this price source.'}</p>}
        </div>
        {pricing.contributors.length ? <div className={styles.scroller} role="region" aria-label="Saved price contributors" tabIndex={0}>
          <table><thead><tr><th scope="col">Card / board</th><th scope="col">Printing / finish</th><th scope="col">Source</th><th scope="col">Unit USD × copies</th><th scope="col">Total USD</th></tr></thead>
            <tbody>{pricing.contributors.map(({ card, unitCents, totalCents, source, fallbackFinish }, index) => <tr key={`${card.board}:${card.name}:${index}`}>
              <td>{card.name}<small className={styles.boardLabel}>{BOARD_NAMES[card.board]}</small></td>
              <td><Printing card={card} /></td><td>{source}{fallbackFinish && <small className={styles.boardLabel}>Nonfoil fallback</small>}</td><td>{priceText(unitCents)} × {card.quantity}</td><td>{priceText(totalCents)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>{pricing.reported ? 'The provider reported a deck total; per-card price contributions are unavailable.' : 'No priced card contributions are available in this saved snapshot.'}</p>}
        {pricing.unpriced.length > 0 && <details className={styles.board}><summary>Unpriced copies</summary>
          <ul>{pricing.unpriced.map((card, index) => <li key={`${card.board}:${card.name}:${index}`}>{card.quantity} × {card.name} · <Printing card={card} /></li>)}</ul>
        </details>}
      </section>
      <div className={styles.grid}>
        <section className={styles.panel} id="tag-contributors" aria-labelledby="tag-title">
          <div className={styles.eyebrow}>01 / ANNOTATIONS</div>
          <h2 id="tag-title">Tag contributors</h2>
          <p>{tags.source ? `${tags.source} · ${tags.scope === 'unknown' ? 'scope not established' : `${tags.scope} tags`}.` : deck.remoteSnapshot ? 'Tag coverage is unavailable: the latest successful sync did not supply complete primary-board tags.' : 'Tag coverage is unavailable. Use a tagged owner export or an approved feed.'} Only copies in the complete primary deck are included.</p>
          <div className={styles.tags}>
            {TAG_COLUMNS.map(column => {
              const breakdown = tags.columns[column];
              const { cards, value } = breakdown;
              const scored = isScoredRole(column);
              return <details key={`${column}:${selectedRole === column}`} open={selectedRole === column ? true : undefined}>
                <summary><span>{scored ? SCORE_LABELS[column] : column}</span><strong>{value ?? 'Unavailable'}</strong></summary>
                {scored ? <>
                  <p>Points per copy: {settings.scoringRules[column].map(({ tag, weight }) => `${tag} = ${weight}`).join(' · ') || 'No scoring rules configured.'}</p>
                  {value !== null && <p className={styles.formula}><strong>{scoreFormula(breakdown)}</strong></p>}
                </> : <>
                  <p>Mapped tags: {settings.mappings[column].join(', ') || 'none'}</p>
                  {value !== null && <p><strong>{value} {value === 1 ? 'copy' : 'copies'} total</strong></p>}
                </>}
                {cards.length ? <ul>{cards.map((card, index) => <li key={`${card.board}:${card.name}:${index}`}>
                  <span>{card.quantity} × {card.name} <small>({BOARD_NAMES[card.board]})</small></span>
                  <span>Matched: {card.matched.map(({ tag, weight }) => scored ? `${tag} = ${weight}` : tag).join(' · ')}</span>
                  {scored && <span>{card.conflict && 'Conflict · '}Chosen: {card.chosen.tag} = {card.chosen.weight} · {card.quantity} × {card.chosen.weight} = {card.contribution}</span>}
                </li>)}</ul> : <p>{value !== null ? 'No matching cards.' : tags.scope ? 'Unavailable: no matching rules configured.' : 'Unavailable: incomplete tag coverage.'}</p>}
              </details>;
            })}
          </div>
        </section>
        {role === 'owner' && <section className={styles.panel} aria-labelledby="manage-title">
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
            <label>Deck name<input name="name" required maxLength={200} defaultValue={deck.importedSnapshot?.name ?? label} /></label>
            <label>Export format<select name="mode"><option value="public">Public · Copy for Moxfield</option><option value="owner">Owner · Bulk Edit</option></select></label>
            <label>Export text<textarea name="exportText" required rows={8} maxLength={200000} placeholder="Paste the complete text for the boards you are importing" /></label>
            <label className={styles.check}><input type="checkbox" name="tagAttested" /> I verified this owner export includes all tags for the complete main and commander boards, including cards with no tags.</label>
            <label>Scope of captured tags<select name="scope"><option value="unknown">Not established</option><option value="deck">Deck-specific</option><option value="global">Owner global</option><option value="mixed">Both</option></select></label>
            <button className={styles.primary}>Save export</button>
          </form>
        </section>}
      </div>
      <section className={styles.panel} aria-labelledby="boards-title">
        <div className={styles.eyebrow}>03 / BOARD INVENTORY</div>
        <h2 id="boards-title">Card quantities and printings</h2>
        <p>{deck.remoteSnapshot ? 'Approved feed snapshot' : deck.importedSnapshot ? 'Text export snapshot' : 'No snapshot yet'}. Unreported boards are not treated as empty.</p>
        {BOARDS.map(board => {
          const cards = snapshot?.cards.filter(card => card.board === board) ?? [];
          return <details key={board} className={styles.board}><summary><span>{BOARD_NAMES[board]}</span><strong>{snapshot?.completeBoards.includes(board) ? cards.reduce((n, card) => n + card.quantity, 0) : 'Unavailable'}</strong></summary>
            {cards.length ? <div className={styles.scroller}><table><thead><tr><th scope="col">Copies</th><th scope="col">Card</th><th scope="col">Printing</th><th scope="col">Source tags</th></tr></thead>
              <tbody>{cards.map((card, index) => <tr key={`${card.name}:${index}`}><td>{card.quantity}</td><td>{card.name}</td><td><Printing card={card} /></td><td>{card.tags?.join(' · ') || (snapshot?.tagScope && card.tags ? 'None' : 'Unavailable')}</td></tr>)}</tbody></table></div>
              : <p>{snapshot?.completeBoards.includes(board) ? 'Verified empty.' : 'Not reported by this source.'}</p>}
          </details>;
        })}
      </section>
    </main>
  );
}
