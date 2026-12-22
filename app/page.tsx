import { headers } from 'next/headers';
import Link from 'next/link';
import { accountSession, auth } from '@/lib/account-auth';
import { CURVE_BINS, displayValue, favoriteRows } from '@/lib/analytics';
import { DEMO_DECKS, DEMO_SETTINGS } from '@/lib/demo-fixtures';
import { COLOR_NAMES } from '@/lib/types';
import styles from './home.module.css';

const icons = {
  compare: 'M3 5h18v14H3zM3 9h18M11 9v10',
  roles: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4',
  mana: 'M4 5v15h17M8 16v-4m4 4V8m4 8v-6m4 6v-3',
  cards: 'M4 3h12v16H4zM19 6h1v16H8v-1M7 8h6m-6 4h4',
  value: 'M12 3l8 5v8l-8 5-8-5V8zM12 8v8m-3-5 3-3 3 3',
  shared: 'M10 7H7a5 5 0 0 0 0 10h3m4-10h3a5 5 0 0 1 0 10h-3m-6-5h8',
  sync: 'M4 11a8 8 0 0114-5l2 2m0-5v5h-5m5 5a8 8 0 01-14 5l-2-2m0 5v-5h5',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
};

const features = [
  ['compare', 'Deck Comparison', 'Compare your Commander decks side by side.'],
  ['roles', 'Role Analytics', 'Track weighted removal, ramp, card draw, protection, and win conditions.'],
  ['mana', 'Mana Analysis', 'See mana curves, color distribution, and average mana value.'],
  ['cards', 'Card Distribution', 'Break down your deck composition by card type.'],
  ['value', 'Deck Value', 'Track estimated deck prices for saved printings.'],
  ['shared', 'Shared Cards', 'Find overlapping cards across your decks.'],
  ['sync', 'Moxfield Integration', 'Import Moxfield exports and sync from authorized profiles.'],
] as const;

const steps = [
  ['Create an account', 'Set up your personal workspace.'],
  ['Connect Moxfield', 'Import your Commander decks.'],
  ['Explore your analytics', 'Compare decks and identify opportunities for improvement.'],
] as const;

const previewRows = favoriteRows(DEMO_DECKS, DEMO_SETTINGS);
const previewDeck = previewRows[0];
const curve = previewDeck.curve ?? [];
const maxCopies = Math.max(1, ...curve);
const previewMetrics = [['Card Draw', 'Draw'], ['Ramp', 'Ramp'], ['Removal', 'Removal']] as const;

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}

function Wordmark() {
  return <Link className="wordmark" href="/" aria-label="Deck Ledger home"><span className="brand-symbol" aria-hidden="true">DL</span> Deck Ledger</Link>;
}

function DashboardPreview() {
  return <figure className={`panel ${styles.preview}`} aria-labelledby="preview-caption">
    <figcaption className={styles.previewTop} id="preview-caption">
      <strong>Deck comparison</strong>
      <span className="badge">Demo data · sample lists</span>
    </figcaption>
    <div className={styles.previewTable}>
      <table>
        <thead><tr><th scope="col">Deck</th><th scope="col">Color</th>{previewMetrics.map(([id, label]) => <th key={id} scope="col">{label}</th>)}</tr></thead>
        <tbody>{previewRows.map(({ id, values, colorIdentity }) => (
          <tr key={id}>
            <th scope="row">{values.name}</th>
            <td><span className={styles.identity}>{colorIdentity?.map(color => <span key={color} className={`mana-symbol mana-${color.toLowerCase()}`}><span aria-hidden="true">{color}</span><span className="sr-only">{COLOR_NAMES[color]}</span></span>)}</span></td>
            {previewMetrics.map(([metric]) => <td key={metric}>{displayValue(metric, values[metric])}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
    <div className={styles.chart}>
      <div className={styles.chartHeading}><strong>Mana curve · {previewDeck.values.name}</strong><span>Nonland copies by mana value</span></div>
      <svg className={styles.bars} viewBox="0 0 384 86" role="img" aria-label={CURVE_BINS.map((bin, i) => `Mana value ${bin}: ${curve[i] ?? 0} copies`).join('; ')}>
        <path className={styles.chartGrid} d="M0 16h384M0 40h384M0 65h384" />
        {CURVE_BINS.map((bin, i) => {
          const copies = curve[i] ?? 0;
          const height = copies / maxCopies * 53;
          return <g key={bin} className={styles.bar}>
            <rect x={i * 48 + 8} y={65 - height} width="32" height={height} rx="2" />
            <text x={i * 48 + 24} y="82" textAnchor="middle" aria-hidden="true">{bin}</text>
          </g>;
        })}
      </svg>
    </div>
  </figure>;
}

export default async function Home() {
  const signedIn = auth && await accountSession(await headers());
  const accountHref = signedIn ? '/dashboard' : '/sign-in';
  return <>
    <a className="skip-link" href="#main">Skip to content</a>
    <header className={styles.header}>
      <div className={`${styles.frame} ${styles.headerRow}`}>
        <Wordmark />
        <nav className={styles.nav} aria-label="Main navigation">
          <a href="#features">Features</a>
          <Link href="/tagging-guide">Tagging Guide</Link>
          <Link className={`button button-secondary ${styles.accountLink}`} href={accountHref} prefetch={false}>{signedIn ? 'Dashboard' : 'Sign In'}</Link>
        </nav>
      </div>
    </header>
    <main id="main" className={styles.frame}>
      <section className={styles.hero} aria-labelledby="home-title">
        <div>
          <div className={styles.kicker}>Commander analytics</div>
          <h1 id="home-title" className={styles.headline}>Know your decks. <span>Build smarter.</span></h1>
          <p className={styles.lede}>Compare, analyze, and optimize your Commander decks with powerful analytics powered by your Moxfield collection.</p>
          <div className={styles.actions}>
            <Link className="button" href={accountHref} prefetch={false}>Get Started <Icon name="arrow" /></Link>
            <Link className="button button-secondary" href="/demo" prefetch={false}>Explore Demo Dashboard</Link>
          </div>
        </div>
        <DashboardPreview />
      </section>
      <section className={styles.section} id="features" aria-labelledby="features-title">
        <div className={styles.sectionHeading}>
          <div className={styles.kicker}>Features</div>
          <h2 id="features-title">See what makes your decks tick</h2>
        </div>
        <ul className={styles.featureList} role="list">
          {features.map(([icon, title, description]) => <li key={icon} className={styles.feature}>
            <Icon name={icon} /><div><h3>{title}</h3><p>{description}</p></div>
          </li>)}
        </ul>
      </section>
      <section className={styles.section} aria-labelledby="steps-title">
        <div className={styles.sectionHeading}><h2 id="steps-title">How it works</h2></div>
        <ol className={styles.steps} role="list">
          {steps.map(([title, description]) => <li key={title}><div><h3>{title}</h3><p>{description}</p></div></li>)}
        </ol>
      </section>
    </main>
    <footer className={styles.footer}>
      <div className={styles.frame}>
        <div className={styles.footerRow}>
          <Wordmark />
          <nav aria-label="Footer navigation"><Link href="/tagging-guide">Tagging Guide</Link><a href="https://github.com/iameddieyayaya/mtg-stats">GitHub</a></nav>
        </div>
        <p>Deck Ledger is unofficial fan content under the <a href="https://company.wizards.com/en/legal/fancontentpolicy">Fan Content Policy</a>. Not approved or endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. © Wizards of the Coast LLC.</p>
      </div>
    </footer>
  </>;
}
