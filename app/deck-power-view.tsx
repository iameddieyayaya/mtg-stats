import Link from 'next/link';
import type { ReactNode } from 'react';
import { activeSnapshot, analyticsRow, displayValue } from '@/lib/analytics';
import { BRACKET_EVIDENCE_DATES, commanderBracketReport, type CommanderBracketReport } from '@/lib/commander-bracket';
import { BRACKET_NAMES, BRACKET_RULES_DATE, BRACKET_RULES_URL } from '@/lib/commander-bracket-rules';
import { deckLabel, SCORE_LABELS, SCORED_ROLES, type Settings, type TrackedDeck } from '@/lib/types';
import styles from './secondary.module.css';

const REASON_LABELS: Record<CommanderBracketReport['reasons'][number]['code'], string> = {
  'mass-land-denial': 'Potential mass land denial appears in the list.',
  'game-changers-over-six': 'The list exceeds six Game Changers.',
  'fast-mana-over-three': 'The list exceeds three Permanent Fast Mana Game Changers.',
  'game-changers-over-three': 'The list exceeds three Game Changers.',
  'fast-mana': 'The list includes Permanent Fast Mana Game Changers.',
  'two-card-combo': 'The list contains a listed two-card win, loop, or lock.',
  'multiple-extra-turns': 'The list includes direct effects that can grant multiple extra turns.',
  'game-changers': 'The list includes at least one Game Changer.',
};
const SETUP_TURNS = { 1: 'nine', 2: 'eight', 3: 'seven', 4: 'five' };

function CardList({ cards }: { cards: string[] }) {
  return <ul>{cards.map(name => <li key={name}>{name}</li>)}</ul>;
}

function ComboList({ combos, review = false }: { combos: CommanderBracketReport['combos']; review?: boolean }) {
  return <ul>{combos.map(({ id, cards, commanderMask }) => <li key={id}>
    <a href={`https://commanderspellbook.com/combo/${id}/`}>{cards.join(' + ')}</a>
    {review && <> · Requires {cards.filter((_, index) => commanderMask & (1 << index)).join(' and ')} in the commander slot{commanderMask === 3 ? 's' : ''}.</>}
  </li>)}</ul>;
}

export function DeckPowerView({ deck, settings, deckHref, backHref, demo = false, analyzers }: {
  deck: TrackedDeck;
  settings: Pick<Settings, 'mappings' | 'scoringRules'>;
  deckHref: string;
  backHref: '/demo' | '/dashboard';
  demo?: boolean;
  analyzers?: ReactNode;
}) {
  const report = commanderBracketReport(activeSnapshot(deck));
  const { recommendation, unavailableReason, primaryCoverage, commanderNames, formatInferred, reasons } = report;
  const { values } = analyticsRow(deck, settings);
  const { scryfallRetrievedAt, spellbook } = BRACKET_EVIDENCE_DATES;
  return <main className={`${styles.shell} ${styles.powerReport}`}>
    <nav className={styles.nav} aria-label="Deck navigation">
      <Link href={backHref}>← Deck comparison</Link>
      <Link href={deckHref}>Deck details ↗</Link>
    </nav>
    <header className={styles.heading}>
      <div className={styles.eyebrow}><span className={styles.mark}>✦</span> {demo ? 'DEMO DATA / COMMANDER' : 'SAVED SNAPSHOT / COMMANDER'}</div>
      <h1>Power level</h1>
      <p><strong>{deckLabel(deck)}</strong> · {demo ? 'Fictional sample list' : values.source ?? 'No snapshot'}</p>
    </header>
    <section className={`${styles.panel} ${styles.curvePanel}`} aria-labelledby="bracket-title">
      <h2 id="bracket-title">{recommendation ? `Bracket ${recommendation} · ${BRACKET_NAMES[recommendation]}` : unavailableReason}</h2>
      {recommendation ? <>
        <p>{primaryCoverage === 'combined' ? 'Combined Commander list · commanders not identified' : <>
          {commanderNames?.length === 1 ? 'Commander' : 'Commanders'}: {commanderNames?.join(' · ')}{formatInferred && ' · Commander format inferred from saved boards'}
        </>}</p>
        <p className={styles.callout}>Provisional recommendation. Check the deck’s intent and actual pace with your table. This is not a legality check or a prediction of how quickly the deck wins.</p>
        <p>{recommendation === 5 ? 'Wizards sets no setup-turn expectation for Unlimited. It includes cEDH but is not limited to it.'
          : `Wizards expects roughly ${SETUP_TURNS[recommendation]} turns of setup before losing at this bracket. That is a table expectation, not a prediction for this deck.`}</p>
        <p>Exhibition shares Battlecruiser’s card expectations but is theme-first, with roughly {SETUP_TURNS[1]} turns of setup. Discuss moving up if the deck consistently plays faster than its recommendation.</p>
        {reasons.length ? <ul>{reasons.map(({ bracket, code }) => <li key={code}><strong>B{bracket}</strong> · {REASON_LABELS[code]}</li>)}</ul>
          : <p>No higher-bracket threshold was detected in the saved list. Battlecruiser is a starting point, not an exhaustive check.</p>}
      </> : <p>Use a complete saved list with 100 copies across the main and commander boards and one or two identified commanders, or a 100-copy combined list marked as Commander. See <Link href={deckHref}>deck details</Link> for the active snapshot.</p>}
    </section>
    <div className={styles.grid}>
      {recommendation && <section className={styles.panel} aria-labelledby="evidence-title">
        <h2 id="evidence-title">Bracket evidence</h2>
        <h3>Game Changers</h3>
        {report.gameChangers.length ? <>
          <p>{report.gameChangers.length} detected, including {report.permanentFastMana.length} in Wizards’ Permanent Fast Mana category.</p>
          <ul>{report.gameChangers.map(({ name, category }) => <li key={name}>{name} · {category}</li>)}</ul>
        </> : <p>None detected on the official list.</p>}
        {report.landDenial.length > 0 && <>
          <h3>Potential mass land denial</h3>
          <p>Scryfall community tags flag these cards for table discussion.</p>
          <CardList cards={report.landDenial} />
        </>}
        {report.directExtraTurns.length > 0 && <>
          <h3>Direct extra-turn effects</h3>
          <ul>{report.directExtraTurns.map(({ name, kind }) => <li key={name}>{name} · {kind === 'multiple' ? 'Multiple extra turns' : 'One extra turn'}</li>)}</ul>
        </>}
        <h3>Listed two-card wins, loops, and locks</h3>
        {report.combos.length ? <><ComboList combos={report.combos} /><p>A named pair is not proof of executable play or intent.</p></>
          : <p>No confirmed pair in this catalogue. That does not rule out new combos or other interactions.</p>}
        {report.conditionalExtraTurns.length > 0 && <>
          <h3>Review: conditional extra turns</h3>
          <p>These tagged effects do not count as direct extra turns.</p>
          <CardList cards={report.conditionalExtraTurns} />
        </>}
        {report.extraTurnReuse.length > 0 && <>
          <h3>Review: copying or reusing extra turns</h3>
          <p>These cards may repeat a direct effect. The match alone does not raise the bracket.</p>
          <CardList cards={report.extraTurnReuse} />
        </>}
        {report.reviewCombos.length > 0 && <>
          <h3>Review: commander-dependent pairs</h3>
          <p>Both pieces are present, but this combined list does not identify the commander.</p>
          <ComboList combos={report.reviewCombos} review />
        </>}
      </section>}
      <section className={styles.panel} aria-labelledby="measurements-title">
        <h2 id="measurements-title">Saved deck measurements</h2>
        <dl className={styles.averages}>
          <div><dt><Link href={`${deckHref}?mv=without-lands#mana-curve`}>Mean mana value (without lands)</Link></dt><dd>{displayValue('mvWithoutLands', values.mvWithoutLands)}</dd></div>
          <div><dt>Land copies</dt><dd>{displayValue('typeLand', values.typeLand)}</dd></div>
        </dl>
        <h3>Weighted role points</h3>
        <p>Moxfield tag-based. Missing tag coverage stays unavailable.</p>
        <dl className={styles.averages}>{SCORED_ROLES.map(role => <div key={role}>
          <dt><Link href={`${deckHref}?score=${encodeURIComponent(role)}#tag-contributors`}>{SCORE_LABELS[role]}</Link></dt>
          <dd>{displayValue(role, values[role])}</dd>
        </div>)}</dl>
      </section>
    </div>
    {analyzers}
    <section className={styles.panel} aria-labelledby="sources-title">
      <h2 id="sources-title">Rules and data</h2>
      <p>The local bracket recommendation reads the active list against local reference data without sending it to an analyzer.</p>
      <ul>
        <li><a href={BRACKET_RULES_URL}>Wizards’ Commander bracket update</a> · <time dateTime={BRACKET_RULES_DATE}>{BRACKET_RULES_DATE}</time></li>
        <li><a href="https://scryfall.com/docs/api/cards/search">Scryfall</a> community tags · retrieved <time dateTime={scryfallRetrievedAt}>{scryfallRetrievedAt.slice(0, 10)}</time></li>
        <li><a href="https://commanderspellbook.com/">Commander Spellbook</a> catalogue · export <time dateTime={spellbook.timestamp}>{spellbook.timestamp.slice(0, 10)}</time> · v{spellbook.version}</li>
        <li><a href="https://edhpowerlevel.com/">EDH Power Level</a> · external score is separate from this local recommendation</li>
        <li><a href="https://edhcheck.com/">EDHcheck</a> · external score is separate from this local recommendation</li>
      </ul>
    </section>
  </main>;
}
