import Link from 'next/link';
import { DEFAULT_SCORING_RULES, SCORED_ROLES, SCORE_LABELS, type ScoredRole } from '../../lib/types';
import styles from '../secondary.module.css';

const descriptions: Record<ScoredRole, string> = {
  'Card Draw': 'Gets more cards into your hand.',
  Ramp: 'Adds mana beyond your normal land drops.',
  Removal: 'Answers opposing cards or threats.',
  Protection: 'Keeps your cards or board in play.',
  'Win Cons': 'Helps close out the game.',
};

const example = '1 Growth Spiral (RNA) 178 #Ramp #Card Draw\n3 Opt (ELD) 59 #Card Draw- #P-Cantrips\nCOMMANDER:';

export default function TaggingGuide() {
  return <main className={`${styles.shell} ${styles.publicPage} ${styles.guide}`}>
    <nav className={styles.nav} aria-label="Guide navigation"><Link href="/">← Deck Ledger</Link><Link href="/sign-in">Sign in to compare decks</Link></nav>
    <header className={styles.heading}>
      <div className={styles.eyebrow}>MOXFIELD / TAGGING CONVENTIONS</div>
      <h1>Tagging Guide</h1>
      <p>Tag what each card does for your deck, then compare those roles across your Favorites.</p>
    </header>
    <section className={styles.panel} aria-labelledby="role-title">
      <h2 id="role-title">Roles and points</h2>
      <p>Use the base tag when the card reliably fills that role. A supported minus tag marks a weaker or situational contribution; <code>Removal+</code> marks stronger removal.</p>
      <table>
        <thead><tr><th scope="col">Role</th><th scope="col">Tag · points per copy</th></tr></thead>
        <tbody>{SCORED_ROLES.map(role => <tr key={role}>
          <th scope="row">{SCORE_LABELS[role]}<small>{descriptions[role]}</small></th>
          <td>{DEFAULT_SCORING_RULES[role].map(({ tag, weight }) => <div key={tag}><code>{tag}</code> · {weight}</div>)}</td>
        </tr>)}</tbody>
      </table>
      <p>A card can serve multiple roles. Within each role, only the highest matching weight counts per copy.</p>
    </section>
    <section className={styles.panel} aria-labelledby="plan-title">
      <h2 id="plan-title">Plan and flavor</h2>
      <p>Use <code>P-</code> for mechanics or your game plan, such as <code>P-Counters</code>. Use <code>F-</code> for theme or flavor, such as <code>F-Birds</code>. These columns count copies, not extra role points.</p>
      <p>Illustrative Bulk Edit export fragment with an empty commander heading:</p>
      <pre><code>{example}</code></pre>
      <p>With complete, attested coverage, this gives <strong>2.5 Draw</strong>, <strong>1 Ramp</strong>, and <strong>3 Plan copies</strong>.</p>
    </section>
    <section className={styles.panel} aria-labelledby="export-title">
      <h2 id="export-title">From Moxfield to Deck Ledger</h2>
      <ol>
        <li>Choose decks you own from your Moxfield Favorites.</li>
        <li>Open <a href="https://moxfield.nolt.io/2064">Moxfield Bulk Edit</a> while signed in as the owner. Copy the lists with their inline <code>#Tags</code>.</li>
        <li>Keep the complete main and <code>COMMANDER:</code> boards, even when the commander heading is empty. Put optional cards under separate <code>COMPANION:</code>, <code>SIDEBOARD:</code>, or <code>MAYBEBOARD:</code> headings.</li>
        <li><Link href="/sign-in">Sign in to Deck Ledger</Link>, connect a profile, and paste the text as an owner export. Attest tag coverage only if the complete main and commander lists include all tags.</li>
        <li>Open your dashboard to check role totals and role-by-mana-value. Select a role score to see the cards that contributed.</li>
      </ol>
      <p>Plain public exports and approved feeds without complete labels mean tag coverage is unavailable, not zero. Private or global tags may need an owner export. A saved approved snapshot still takes precedence over the text export.</p>
    </section>
  </main>;
}
