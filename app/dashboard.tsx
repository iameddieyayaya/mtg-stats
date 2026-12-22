'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authClient } from '../lib/account-auth-client';
import { memo, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import { getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import { COLUMNS, CURVE_BINS, DEFAULT_COLUMNS, ROLE_MANA_BUCKETS, SYNC_STATUSES, colorLeaders, comparisonModel, devotionDistribution, displayValue, favoriteDeckOverlaps, heatBand, sharedFavoriteCards, type AnalyticsRow, type ColorLeaderGroup, type ComparisonModel, type FavoriteCardIndex, type MetricStats, type SharedFavoriteCards, type roleManaCurve } from '../lib/analytics';
import { COLORS, COLOR_NAMES, COUNT_ROLES, DEVOTION_COLORS, DEVOTION_NAMES, PRICE_MARKETS, SCORE_LABELS, SCORED_ROLES, isScoredRole, profileUrl, type PriceMarket, type ScoredRole } from '../lib/types';
import { setPriceMarket } from './actions';
import { Feedback, ManagementDrawer, Operation, type ManagementData, type ManagementView } from './dashboard-management';
import { ANALYZERS, ANALYZER_IDS, isAnalyzerId, type AnalyzerId, type AnalyzerSummary } from '../lib/analyzer-types';
import { AnalyzerReportLink } from './analyzer-report-link';
import styles from './dashboard-workspace.module.css';

type RoleManaByDeck = Record<string, Record<string, ReturnType<typeof roleManaCurve>>>;
type DeckBase = '/decks' | '/dashboard/decks';
type DashboardProps = { data: Omit<ManagementData, 'discovery'> & { rows: AnalyticsRow[]; favoriteCards: FavoriteCardIndex; roleManaByDeck: RoleManaByDeck; priceMarket: PriceMarket; discovery: ManagementData['discovery'] | null }; analyzerSummaries: Record<string, Record<AnalyzerId, AnalyzerSummary>>; enabledAnalyzers: AnalyzerId[]; analyzerSettings?: ReactNode; workspace?: { profile: string | null; totalDecks: number; totalFavorites: number; lastSyncAt: string | null; syncing: boolean; failed: boolean; view: 'favorites' | 'all' }; refreshWorkspace?: () => Promise<string | null>; deckBase: DeckBase; exportBase: '/api/export' | '/api/dashboard/export'; account: 'sign-in' | 'sign-out' | 'personal' | null; demo?: boolean; notice?: string; error?: string };
type Column = typeof COLUMNS[number];
const analyzerColumns: (Column & { id: AnalyzerId })[] = ANALYZER_IDS.map(id => ({ id, label: ANALYZERS[id], group: 'Deck Info', numeric: true }));
const columnDefinitions: ColumnDef<AnalyticsRow>[] = COLUMNS.map(column => ({
  id: column.id,
  accessorFn: row => row.values[column.id] ?? undefined,
  sortUndefined: 'last',
  sortingFn: column.numeric ? 'basic' : 'auto',
  sortDescFirst: false,
}));
const groups = [...new Set(COLUMNS.map(column => column.group))];
const groupTitles: Record<Column['group'], string> = { 'Deck Info': 'Deck metrics', 'Moxfield Tags': 'Roles & tags', Devotion: 'Devotion', 'Card Types': 'Card Types' };
const pickerGroups = groups.map(group => ({
  group, columns: COLUMNS.filter(column => column.group === group && (column.optional || group === 'Card Types')),
}));
const defaultColumnIds = DEFAULT_COLUMNS.map(({ id }) => id);

function optionLabel({ id, label }: Column) {
  const color = DEVOTION_COLORS.find(color => id === `devotion${color}`);
  return color ? `${DEVOTION_NAMES[color]} devotion` : label;
}

const shortLabels: Record<string, string> = {
  identity: 'Identity', source: 'Source', syncStatus: 'Status', deckCopies: 'Copies',
  price: 'Price', mvWithLands: 'MV incl. lands', mvWithoutLands: 'MV', power: 'Power', bracket: 'Bracket',
  typeCreature: 'Creat.', typeSorcery: 'Sorc.', typeInstant: 'Inst.', typeArtifact: 'Artif.', typeEnchantment: 'Ench.',
  Protection: 'Protect.',
  devotionW: 'W', devotionU: 'U', devotionB: 'B', devotionR: 'R', devotionG: 'G', devotionC: 'C',
};
const core = getCoreRowModel<AnalyticsRow>();
const sorted = getSortedRowModel<AnalyticsRow>();
const integer = new Intl.NumberFormat('en-US');
const share = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

function Missing() {
  return <span className="missing" title="Unavailable from saved data"><span aria-hidden="true">—</span><span className="sr-only">Unavailable from saved data</span></span>;
}

function RoleValue({ row, id, label, deckBase }: { row: AnalyticsRow; id: string; label: string; deckBase: DeckBase }) {
  const value = row.values[id];
  const scored = isScoredRole(id);
  if (value == null && !scored && !COUNT_ROLES.some(role => role === id)) return <Missing />;
  const unit = scored ? 'points' : 'copies';
  return <Link prefetch={false} className="tag-count" href={`${deckBase}/${row.id}?${scored ? 'score' : 'tag'}=${encodeURIComponent(id)}#tag-contributors`} aria-label={`${label}: ${value == null ? 'unavailable' : `${value} ${unit}`} in ${row.values.name}. View contributors.`}>{value == null ? <Missing /> : displayValue(id, value)}</Link>;
}

function Identity({ row }: { row: AnalyticsRow }) {
  if (!row.colorIdentity) return <Missing />;
  const colors = row.colorIdentity.length ? row.colorIdentity : ['C'] as const;
  return <span className="identity" aria-label={colors.map(color => DEVOTION_NAMES[color]).join(', ')}>{colors.map(color => <span key={color} className={`mana-symbol mana-${color.toLowerCase()}`} aria-hidden="true">{color}</span>)}</span>;
}

const statusClasses = { Paused: 'paused', 'Refresh failed': 'failed', Synced: 'synced', Imported: 'imported', 'No snapshot': 'missing' };

function DeckMetric({ row, column, deckBase, analyzers }: { row: AnalyticsRow; column: Column; deckBase: DeckBase; analyzers?: Record<AnalyzerId, AnalyzerSummary> }) {
  const { id, label, group } = column;
  const value = row.values[id];
  if (isAnalyzerId(id)) {
    const result = analyzers?.[id];
    const text = result ? `${result.mock ? 'MOCK · ' : ''}${result.score === null ? '' : `${result.score} · `}${result.status}${result.stale && result.status !== 'Outdated' ? ' · Outdated score' : ''}` : 'Unavailable';
    return <AnalyzerReportLink provider={id} deckHref={`${deckBase}/${row.id}`} deckName={String(row.values.name)} label={`${label}: ${text} for ${row.values.name}. View analyzer details.`}>{text}</AnalyzerReportLink>;
  }
  if (id === 'identity') return <Identity row={row} />;
  if (id === 'syncStatus') return <span className={`status-badge status-${statusClasses[row.syncStatus]}`}>{row.syncStatus}</span>;
  if (group === 'Moxfield Tags') return <RoleValue row={row} id={id} label={label} deckBase={deckBase} />;
  if (id === 'bracket') return <Link prefetch={false} className="metric-link" href={`${deckBase}/${row.id}/power`} aria-label={value == null
    ? `Bracket unavailable for ${row.values.name}. View power details.`
    : `Bracket ${value} recommendation for ${row.values.name}. View power details.`}>
    {value == null ? <Missing /> : `B${value}`}
  </Link>;
  if (id === 'price') return <Link prefetch={false} className="metric-link" href={`${deckBase}/${row.id}#price-details`} title="View price details">
    {value == null ? <Missing /> : displayValue(id, value)}
    <span className="sr-only"> · View price details</span>
  </Link>;
  if (id === 'mvWithLands' || id === 'mvWithoutLands') return <Link prefetch={false} className="metric-link" href={`${deckBase}/${row.id}?mv=${id === 'mvWithLands' ? 'with-lands' : 'without-lands'}#mana-curve`} title="Quantity-weighted average from saved primary card mana values. View curve.">{value == null ? <Missing /> : displayValue(id, value)}</Link>;
  return value == null ? <Missing /> : displayValue(id, value);
}

function ColorLeaders({ leaders, deckBase }: { leaders: ColorLeaderGroup[]; deckBase: DeckBase }) {
  return <section className="overview-leaders" aria-labelledby="leaders-title">
    <h3 id="leaders-title">Color leaders</h3>
    <p className="small muted">Highest share of colored pips per deck</p>
    <dl>{leaders.map(({ color, decks }) => {
      return <div key={color} className={`mana-${color.toLowerCase()}`}>
        <dt><span className="mana-symbol" aria-hidden="true">{color}</span><span className="sr-only">{COLOR_NAMES[color]}</span></dt>
        <dd>{decks.length === 0 ? <span className="muted">No qualifying deck</span> : <>
          {decks.length > 1 && <small className="muted">Tie</small>}
          <ul>{decks.map(({ id, name: deck, pips, coloredPips }) => <li key={id}>
            <Link prefetch={false} href={`${deckBase}/${id}`}>{deck}</Link>{' · '}
            <span className="leader-pips">{share.format(pips / coloredPips)}</span>
          </li>)}</ul>
        </>}</dd>
      </div>;
    })}</dl>
  </section>;
}

const FavoritesOverview = memo(function FavoritesOverview({ rows, summary, benchmark, priceCoverage, manaCoverage, deckBase }: Pick<ComparisonModel, 'rows' | 'summary' | 'benchmark' | 'priceCoverage' | 'manaCoverage'> & { deckBase: DeckBase }) {
  const { known, symbols, colors } = useMemo(() => devotionDistribution(rows), [rows]);
  const leaders = useMemo(() => colorLeaders(rows), [rows]);
  const land = benchmark.metrics.typeLand;
  let end = 0;
  const stops = colors.flatMap(({ color, count }) => {
    if (count == null || count <= 0) return [];
    const start = end / symbols * 360;
    end += count;
    const stop = end === symbols ? 360 : end / symbols * 360;
    const token = `var(--mana-${color.toLowerCase()})`;
    return [`${token} ${start}deg`, `${token} ${stop}deg`];
  });

  return <details className={`panel favorites-overview ${styles.overview}`}>
    <summary>Overview, price &amp; devotion <span className={styles.panelHint}>{rows.length} matching decks</span></summary>
    <div className="overview-layout">
      <section className="overview-devotion" aria-labelledby="devotion-title">
        <h3 id="devotion-title">Mana devotion</h3>
        <p className="small muted">Share of mana symbols</p>
        <div className="devotion-breakdown">
          {symbols > 0 && <div className="devotion-pie" aria-hidden="true" style={{ backgroundImage: `conic-gradient(${stops.join(', ')})` }} />}
          <dl className="devotion-legend" aria-label="Mana symbol counts and shares">
            {colors.map(({ color, count, percent }) => <div className={`mana-${color.toLowerCase()}`} key={color}>
              <dt><span aria-hidden="true" />{DEVOTION_NAMES[color]}</dt>
              <dd>{count == null ? <Missing /> : integer.format(count)}</dd>
              <dd>{percent == null ? <span title="No share to calculate" aria-label="Share not applicable">—</span> : `${percent.toFixed(1)}%`}</dd>
            </div>)}
          </dl>
        </div>
        {symbols === 0
          ? <p className="small muted">{known ? 'No mana symbols in decks with known costs.' : 'Mana symbols unavailable.'}</p>
          : known < rows.length && <p className="small muted">{known} / {rows.length} decks with complete mana costs</p>}
      </section>
      <ColorLeaders leaders={leaders} deckBase={deckBase} />
      <dl className="overview-metrics">
        <div>
          <dt>Combined deck price</dt>
          <dd className="overview-value">{summary.price == null ? <Missing /> : displayValue('price', summary.price)}</dd>
          {priceCoverage.partial && <dd>Partial · {priceCoverage.totalCopies == null
            ? `${priceCoverage.pricedDecks} / ${rows.length} decks priced`
            : `${integer.format(priceCoverage.pricedCopies)} / ${integer.format(priceCoverage.totalCopies)} copies priced`}</dd>}
        </div>
        <div>
          <dt>Mean mana value</dt>
          <dd className="overview-value">{summary.mvWithoutLands == null ? <Missing /> : displayValue('mvWithoutLands', summary.mvWithoutLands)}</dd>
          <dd>Excludes lands{manaCoverage.mvWithoutLands > 0 && manaCoverage.mvWithoutLands < rows.length
            ? ` · ${manaCoverage.mvWithoutLands} / ${rows.length} decks known` : ''}</dd>
        </div>
        <div>
          <dt>Median land copies</dt>
          <dd className="overview-value">{land.median ?? <Missing />}</dd>
          {land.known > 0 && land.known < rows.length && <dd>{land.known} / {rows.length} decks known</dd>}
        </div>
      </dl>
    </div>
  </details>;
});

function DeckOverlap({ index, selected }: { index: FavoriteCardIndex; selected: AnalyticsRow[] }) {
  const [includeBasics, setIncludeBasics] = useState(false);
  const names = new Map(selected.map(({ id, values }) => [id, values.name]));
  const pairs = favoriteDeckOverlaps(index, [...names.keys()], includeBasics);
  return <details className="panel deck-overlap">
    <summary>Deck overlap</summary>
    {pairs.length === 0 ? <p className="small muted">Select 2–4 favorites to compare their cards.</p> : <>
      <label className="checkbox-label"><input type="checkbox" checked={includeBasics} onChange={event => setIncludeBasics(event.target.checked)} /> Include basic lands</label>
      <p className="small muted">Shared distinct cards divided by the union of distinct cards in the pair. Each card name counts once, regardless of printing or copies.</p>
      {pairs.map(({ leftId, rightId, complete, sharedCount, unionCount, percentage, shared, leftOnly, rightOnly }) => {
        const left = names.get(leftId);
        const right = names.get(rightId);
        return <details className="overlap-pair" key={JSON.stringify([leftId, rightId].sort())}>
          <summary><strong>{left} / {right}</strong> · {complete ? `${sharedCount} / ${unionCount} shared (${share.format(percentage / 100)})` : 'Unavailable'}</summary>
          {complete ? <div className="overlap-lists">
            <OverlapList title="Shared cards" cards={shared} />
            <OverlapList title={`Only in ${left}`} cards={leftOnly} />
            <OverlapList title={`Only in ${right}`} cards={rightOnly} />
          </div> : <p className="small muted">Both decks need a complete saved primary list to compare their cards.</p>}
        </details>;
      })}
    </>}
  </details>;
}

function OverlapList({ title, cards }: { title: string; cards: { identity: string; name: string }[] }) {
  return <div>
    <h3>{title} <span className="muted">({cards.length})</span></h3>
    {cards.length ? <ul className="contributor-list">{cards.map(({ identity, name }) => <li key={identity}>{name}</li>)}</ul> : <p className="small muted">None</p>}
  </div>;
}

function FavoriteCards({ entries, completeDecks, sample, all }: SharedFavoriteCards & { sample: number; all: boolean }) {
  return <details className="panel favorite-cards">
    <summary>{all ? 'Shared cards' : 'Favorite cards'} <span className="count-badge" aria-live="polite">{entries.length}</span></summary>
    <p className="small muted">Nonlands found in at least two matching decks. Each deck counts once.</p>
    {entries.length ? <table>
      <thead><tr><th scope="col">Card</th><th scope="col">Decks</th></tr></thead>
      <tbody>{entries.map(({ name, deckCount, thumbnailUrl }) => <tr key={name}>
        <th scope="row"><div className="favorite-card-name">
          <span className="favorite-card-thumb" aria-hidden="true">{thumbnailUrl && <img key={thumbnailUrl} src={thumbnailUrl} alt="" width={20} height={28} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />}</span>
          <span>{name}</span>
        </div></th>
        <td>{deckCount} / {sample}</td>
      </tr>)}</tbody>
    </table> : <p className="small muted">No shared nonlands found in matching favorites.</p>}
    {completeDecks < sample && <p className="small muted">Complete card types in {completeDecks} of {sample} matching decks. Matches may be missing.</p>}
  </details>;
}

function TypicalManaCurve({ curve, sample, selected, roleManaByDeck }: ComparisonModel['benchmark'] & {
  selected: AnalyticsRow[]; roleManaByDeck: RoleManaByDeck;
}) {
  const { known } = curve[0];
  return <details className="panel typical-curve">
    <summary>Typical mana curve</summary>
    <p className="small muted">Median copies excluding lands · {known} / {sample} decks known</p>
    {known === 0 ? <p className="small muted">No matching decks have a complete mana curve.</p> :
      <dl>{CURVE_BINS.map((bin, index) => <div key={bin}><dt>MV {bin}</dt><dd>{curve[index].median}</dd></div>)}</dl>}
    {selected.length > 0 && <RoleManaPoints selected={selected} roleManaByDeck={roleManaByDeck} />}
  </details>;
}

function RoleManaPoints({ selected, roleManaByDeck }: { selected: AnalyticsRow[]; roleManaByDeck: RoleManaByDeck }) {
  const [role, setRole] = useState<ScoredRole>('Card Draw');
  const label = SCORE_LABELS[role];
  const decks = selected.flatMap(({ id, values }) => {
    const result = roleManaByDeck[id]?.[role];
    return result ? [{ id, name: values.name, result }] : [];
  });
  return <section className="role-mana">
    <h3>Role points by mana value</h3>
    <label>Role <select value={role} onChange={event => {
      if (isScoredRole(event.target.value)) setRole(event.target.value);
    }}>{SCORED_ROLES.map(role => <option key={role} value={role}>{SCORE_LABELS[role]}</option>)}</select></label>
    {!decks.length ? <p className="small muted">Select one or more favorites to see role points by mana value.</p> : <>
      {decks.map(({ id, name, result: { value, early } }) => <p className="small" key={id}>
        {decks.length > 1 && <><strong>{name}</strong> · </>}{label} · {value === null ? 'Unavailable from saved tags and scoring rules'
          : early ? `${early.points} of ${value} points at mana value 0–2 (${share.format(early.fraction)})`
          : 'Verified zero role points'}
      </p>)}
      <p className="small muted">Low mana value does not guarantee early use; card conditions still apply. Open a points value to see its contributors.</p>
      <table key={role}>
        <caption className="sr-only">{label} points by mana value</caption>
        <thead><tr><th scope="col">Mana value</th>{decks.map(({ id, name }) => <th scope="col" key={id}>{name}</th>)}</tr></thead>
        <tbody>{ROLE_MANA_BUCKETS.map((label, index) => <tr key={label}>
          <th scope="row">{label}</th>
          {decks.map(({ id, name, result }) => {
            const bucket = result.buckets?.[index];
            return <td key={id}>{!bucket ? <Missing /> : bucket.cards.length ? <details>
              <summary aria-label={`${bucket.points} points, ${name}, ${label}`}>{bucket.points}</summary>
              <ul className="contributor-list">{bucket.cards.map(({ name, quantity, matched, chosen }, index) => <li key={index}>
                <strong>{name}</strong> × {quantity}<br />
                Matched: {matched.map(({ tag }) => tag).join(', ')}<br />
                Selected: {chosen.tag} × {chosen.weight}
              </li>)}</ul>
            </details> : '0'}</td>;
          })}
        </tr>)}</tbody>
      </table>
    </>}
  </section>;
}

function MedianLegend({ columns, metrics, sample }: { columns: Column[]; metrics: Record<string, MetricStats>; sample: number }) {
  return <div className="table-notes">
    <div className="heat-legend" aria-label="Median heatmap legend">
      <span className="heat--2">Below median</span><span className="heat-0">At median</span><span className="heat-2">Above median</span>
      <p>Compared with matching decks, not deck quality.</p>
    </div>
    <details className="range-legend"><summary>Metric ranges &amp; coverage</summary>
      <ul>{columns.map(({ id, label, group }) => {
        const { min, max, median, known } = metrics[id];
        const unit = group === 'Devotion' ? 'pips' : id === 'power' || isScoredRole(id) ? 'points' : 'copies';
        return <li key={id}>{label}: {min == null ? 'Unavailable' : `${displayValue(id, min)}–${displayValue(id, max)} ${unit} · median ${displayValue(id, median)}`} · {known} / {sample} decks</li>;
      })}</ul>
    </details>
  </div>;
}

function SelectedComparison({ selected, roles, benchmark, clear, deckBase }: {
  selected: AnalyticsRow[];
  roles: Column[];
  benchmark: { sample: number; metrics: Record<string, MetricStats>; curve: MetricStats[] };
  clear: () => void;
  deckBase: DeckBase;
}) {
  const entries = [
    ...roles.map(({ id, label }) => ({ id, label, role: true, stats: benchmark.metrics[id] })),
    { id: 'typeLand', label: 'Land copies', role: false, stats: benchmark.metrics.typeLand },
  ];
  return <section className="panel selected-panel" id="selected-comparison" aria-labelledby="selected-title">
    <div className="section-heading">
      <div><p className="eyebrow">Relative to your decks</p><h2 id="selected-title">Selected comparison</h2></div>
      <button type="button" className="button-secondary button-small" onClick={clear}>Clear selection</button>
    </div>
    <p className="section-description">{selected.length} selected · Median of {benchmark.sample} matching decks. Per-metric sample sizes exclude unavailable values.</p>
    {selected.length < 2 ? <p className="section-description">Select at least one more deck to compare.</p> : <div className="selected-scroll" role="region" aria-label="Selected comparison metrics" tabIndex={0}>
      <table className="selected-table">
        <thead><tr><th scope="col">Metric</th>{selected.map(row => <th scope="col" key={row.id}><Link prefetch={false} href={`${deckBase}/${row.id}`}>{row.values.name}</Link></th>)}<th scope="col">Median · known n</th></tr></thead>
        <tbody>{entries.map(({ id, label, role, stats }) => <tr key={id}>
          <th scope="row">{label}{role && !isScoredRole(id) ? ' copies' : ''}</th>{selected.map(row => <td key={row.id}>{role ? <RoleValue row={row} id={id} label={label} deckBase={deckBase} /> : row.values[id] ?? <Missing />}</td>)}<td>{stats.median ?? <Missing />} <small>· n={stats.known}</small></td>
        </tr>)}</tbody>
        <tbody><tr><th colSpan={selected.length + 2} className="curve-divider">Mana curve · copies excluding lands</th></tr>
          {CURVE_BINS.map((bin, index) => <tr key={bin}><th scope="row">MV {bin}</th>{selected.map(row => <td key={row.id}>{row.curve?.[index] ?? <Missing />}</td>)}<td>{benchmark.curve[index].median ?? <Missing />} <small>· n={benchmark.curve[index].known}</small></td></tr>)}
        </tbody>
      </table>
    </div>}
  </section>;
}

function relativeSync(value: string | null, now: number | null) {
  if (!value) return 'Not synced yet';
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return 'Sync time unavailable';
  if (now === null) return 'Saved sync available';
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return 'Synced just now';
  if (minutes < 60) return `Synced ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Synced ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  return `Synced ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function Distribution({ title, columns, metrics, sample }: { title: string; columns: Column[]; metrics: Record<string, MetricStats>; sample: number }) {
  const known = columns.filter(column => metrics[column.id]?.known > 0);
  if (!known.length) return null;
  return <details className={`panel ${styles.distribution}`}>
    <summary>{title}<span className={styles.panelHint}>Median per deck</span></summary>
    <p className="small muted">Across {sample} matching decks; unavailable values are excluded. Categories can overlap.</p>
    <dl>{known.map(column => {
      const metric = metrics[column.id];
      return <div key={column.id}><dt>{column.label}</dt><dd>{displayValue(column.id, metric.median)} <small>· {metric.known} known</small></dd></div>;
    })}</dl>
  </details>;
}

export function Dashboard({ data, analyzerSummaries, enabledAnalyzers, analyzerSettings, workspace, refreshWorkspace, account, deckBase, exportBase, demo = false, notice, error }: DashboardProps) {
  const router = useRouter();
  const personal = account === 'personal';
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string>();
  const [view, setView] = useState<ManagementView | null>(null);
  const [filters, setFilters] = useState({ search: '', color: '', status: '' });
  const [sorting, setSorting] = useState<SortingState>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [columnIds, setColumnIds] = useState(defaultColumnIds);
  const [changingPriceMarket, startPriceMarketChange] = useTransition();
  const [hiddenAnalyzers, setHiddenAnalyzers] = useState<string[]>([]);
  const [refreshing, startRefresh] = useTransition();
  const [refreshError, setRefreshError] = useState<string>();
  const [now, setNow] = useState<number | null>(null);
  const help = useRef<HTMLDialogElement>(null);
  const pending = Object.values(analyzerSummaries).some(summaries => enabledAnalyzers.some(id => summaries[id]?.status === 'Pending' || summaries[id]?.status === 'Analyzing'));
  const busy = Boolean(workspace?.syncing || pending);
  const canRefresh = Boolean(workspace?.profile || pending);
  // Read saved state only. Scheduling and analyzer work stay on the server.
  useEffect(() => {
    if (!canRefresh) return;
    let lastRefresh = Date.now();
    setNow(lastRefresh);
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (document.visibilityState !== 'visible' || time - lastRefresh < (busy ? 8_000 : 60_000)) return;
      lastRefresh = time;
      router.refresh();
    };
    const timer = window.setInterval(tick, 8_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [busy, canRefresh, router]);
  const model = useMemo(() => comparisonModel(data.rows, { filters, columnIds }), [data.rows, filters, columnIds]);
  const { rows, summary, benchmark, priceCoverage, manaCoverage } = model;
  const visibleAnalyzers = analyzerColumns.filter(column => enabledAnalyzers.includes(column.id) && !hiddenAnalyzers.includes(column.id));
  const columns = model.columns.flatMap(column => column.id === 'bracket' ? [column, ...visibleAnalyzers] : [column]);
  const dashboardColumnDefinitions = useMemo<ColumnDef<AnalyticsRow>[]>(() => [
    ...columnDefinitions,
    ...analyzerColumns.map(column => ({
      id: column.id,
      accessorFn: (row: AnalyticsRow) => analyzerSummaries[row.id]?.[column.id]?.score ?? undefined,
      sortUndefined: 'last' as const,
      sortingFn: 'basic',
      sortDescFirst: false,
    } satisfies ColumnDef<AnalyticsRow>)),
  ], [analyzerSummaries]);
  const favoriteCards = useMemo(() => sharedFavoriteCards(data.favoriteCards, rows), [data.favoriteCards, rows]);
  const csvHref = useMemo(() => {
    const href = model.exportHref(exportBase);
    return workspace?.view === 'all' ? `${href}${href.includes('?') ? '&' : '?'}scope=all` : href;
  }, [model, exportBase, workspace?.view]);
  const metrics = columns.slice(1);
  const grouped = groups.map(group => ({ group, span: metrics.filter(column => column.group === group).length })).filter(({ span }) => span > 0);
  const medianColumns = metrics.filter(column => column.aggregate === 'median');
  const roles = columns.filter(column => column.group === 'Moxfield Tags');
  const table = useReactTable({ data: rows, columns: dashboardColumnDefinitions, state: { sorting }, onSortingChange: setSorting, enableMultiSort: false, getCoreRowModel: core, getSortedRowModel: sorted, getRowId: row => row.id });
  const sortedRows = table.getRowModel().rows;
  const retainedIds = model.retainSelection(selectedIds);
  // Clear excluded checks from state so widening a filter doesn't restore them.
  if (retainedIds !== selectedIds) setSelectedIds(retainedIds);
  const resolvedSelectedIds = new Set(retainedIds);
  const selected = sortedRows.filter(row => resolvedSelectedIds.has(row.id)).map(row => row.original);
  const activeCount = data.decks.filter(deck => deck.isFavorite && !deck.paused).length;
  const { discovery } = data;
  const totalDecks = workspace?.totalDecks ?? data.decks.length;
  const totalFavorites = workspace?.totalFavorites ?? data.decks.filter(deck => deck.isFavorite).length;
  const onboarding = personal && totalDecks === 0 && !workspace?.profile && !workspace?.syncing;
  const initialSync = personal && data.rows.length === 0 && Boolean(workspace?.profile && (workspace.syncing || workspace.failed && !workspace.lastSyncAt || totalDecks === 0));
  const hasOverview = rows.some(row => typeof row.values.price === 'number' || typeof row.values.mvWithoutLands === 'number' || typeof row.values.typeLand === 'number' || DEVOTION_COLORS.some(color => typeof row.values[`devotion${color}`] === 'number'));
  const profile = workspace?.profile ?? (!personal ? data.settings.profile : null);
  const syncLabel = workspace?.failed ? 'Sync failed · Retry' : workspace?.syncing ? 'Syncing decks…' : pending ? 'Analyzing decks…' : demo ? 'Sample workspace' : workspace?.lastSyncAt ? 'Up to date' : 'Not synced yet';

  function refresh() {
    if (!refreshWorkspace) return;
    setRefreshError(undefined);
    startRefresh(async () => {
      try {
        setRefreshError(await refreshWorkspace() ?? undefined);
        router.refresh();
      } catch {
        setRefreshError('Unable to refresh decks. Try again.');
      }
    });
  }

  function toggleSelection(id: string) {
    setSelectedIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  }

  async function signOut() {
    setSigningOut(true);
    setSignOutError(undefined);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        setSignOutError('Unable to sign out. Please try again.');
        return;
      }
      router.replace('/');
      router.refresh();
    } catch {
      setSignOutError('Unable to sign out. Please try again.');
    } finally {
      setSigningOut(false);
    }
  }

  return <>
    <a className="skip-link" href="#comparison">Skip to deck comparison</a>
    <header className="masthead">
      <div className="masthead-inner">
        <Link className="wordmark" href="/" aria-label="Deck Ledger home"><span className="brand-symbol" aria-hidden="true">DL</span> Deck Ledger</Link>
        <nav aria-label="Account">
          {!personal && !demo && <a href={profileUrl(data.settings.profile)} target="_blank" rel="noreferrer">{data.settings.profile} <span aria-hidden="true">↗</span></a>}
          {(personal || demo) && <Link href="/tagging-guide">Tagging Guide</Link>}
          {personal && <button type="button" className="button-quiet" disabled={signingOut} onClick={signOut}>{signingOut ? 'Signing out…' : 'Sign out'}</button>}
          {account === 'sign-out' && <Operation op="logout" className="button-quiet">Sign out</Operation>}
          {account === 'sign-in' && <Link href="/demo?signIn=1">Owner sign in</Link>}
        </nav>
      </div>
    </header>
    <main className={`shell dashboard ${styles.workspace}`}>
      <section className={styles.workspaceHeader} aria-labelledby="page-title">
        <div>
          <p className="eyebrow">{demo ? 'The sample collection' : personal ? 'Your workspace' : 'Deck Ledger'}</p>
          <h1 id="page-title">{demo ? 'Demo decks' : personal ? 'Your decks' : 'Deck comparison'}</h1>
          <div className={styles.metadata}>
            <span><strong>{totalDecks}</strong> decks</span><span><strong>{totalFavorites}</strong> favorites</span>
            {profile && <a href={profileUrl(profile)} target="_blank" rel="noreferrer">@{profile} <span aria-hidden="true">↗</span></a>}
            <span role="status" className={`${styles.syncStatus} ${workspace?.failed ? styles.failed : ''}`} data-active={busy || undefined}>{syncLabel}</span>
            {workspace?.lastSyncAt && <time dateTime={workspace.lastSyncAt} title={new Date(workspace.lastSyncAt).toISOString()}>{relativeSync(workspace.lastSyncAt, now)}</time>}
          </div>
        </div>
        <div className={styles.headerActions}>
          {personal && <Link className="button" href="/connect">Add decks <span aria-hidden="true">+</span></Link>}
          {personal && refreshWorkspace && <button type="button" className={`button-secondary ${styles.iconButton}`} aria-label={refreshing || workspace?.syncing ? 'Refreshing decks' : workspace?.failed ? 'Retry deck sync' : 'Refresh decks'} title={workspace?.failed ? 'Retry deck sync' : 'Refresh decks'} disabled={refreshing || workspace?.syncing} onClick={refresh}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 7a7 7 0 0 1 11.5-1L20 9M4 15l2.4 3A7 7 0 0 0 18 17" /></svg></button>}
          {analyzerSettings}
          <button type="button" className={`button-secondary ${styles.iconButton}`} aria-haspopup="dialog" aria-label="Help with deck comparison" title="Comparison help" onClick={() => help.current?.showModal()}>?</button>
          {discovery && <><button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Add deck</button><button type="button" className="button-secondary" aria-haspopup="dialog" onClick={() => setView('roster')}>Manage favorites</button><Operation op="sync" className="button-secondary" disabled={!data.source.favorites && (!data.source.refresh || !activeCount)}>Sync now</Operation></>}
        </div>
      </section>
      {!view && <Feedback notice={notice} error={refreshError ?? signOutError ?? error} />}
      {demo && <p className={styles.demoNote}>Fictional sample lists · not complete Commander decks. Explore without changing your own collection.</p>}
      {hasOverview && <FavoritesOverview rows={rows} summary={summary} benchmark={benchmark} priceCoverage={priceCoverage} manaCoverage={manaCoverage} deckBase={deckBase} />}
      {onboarding ? <section className={`panel ${styles.onboarding}`} id="comparison" aria-labelledby="onboarding-title">
        <span className={styles.cardMark} aria-hidden="true">DL</span>
        <h2 id="onboarding-title">Your decks belong here.</h2>
        <p>Connect your Moxfield profile to automatically track your decks, compare strategies, and discover insights.</p>
        <div className={styles.headerActions}><Link className="button" href="/connect">Connect Moxfield</Link><Link className="button button-secondary" href="/connect#import-deck">Import a deck</Link></div>
      </section> : initialSync ? <section className={`panel ${styles.syncing}`} id="comparison" aria-busy={workspace?.syncing || undefined}>
        <h2>{workspace?.failed ? 'Your decks haven’t arrived yet.' : workspace?.syncing ? 'Making room for your decks…' : 'Your profile is connected.'}</h2>
        <p role="status">{workspace?.failed ? 'We’ll retry automatically. You can also refresh your profile or import a deck.' : workspace?.syncing ? 'Decks will appear here as they sync. You can close this page while it runs.' : 'No public decks were found. Add one on Moxfield or import a deck here.'}</p>
        {workspace?.syncing && !workspace.failed ? <div className={styles.skeleton} aria-hidden="true">{[0, 1, 2, 3].map(row => <div key={row}><span /><span /><span /><span /></div>)}</div> : <Link className="button button-secondary" href="/connect#import-deck">Import a deck</Link>}
      </section> : <section className={`panel comparison-panel ${styles.comparison}`} id="comparison" aria-labelledby="comparison-title">
        <div className={`section-heading comparison-heading ${styles.tableHeading}`}>
          <div><h2 id="comparison-title">{workspace?.view === 'all' ? 'All decks' : 'Favorite decks'} <span className="count-badge" aria-live="polite">{rows.length} / {data.rows.length}</span></h2>{data.rows.length > 0 && <p className="small muted">Sort any column · Select up to 4 decks to compare</p>}</div>
          {workspace && <nav className={styles.viewTabs} aria-label="Deck collection"><Link href="/dashboard?view=favorites" aria-current={workspace.view === 'favorites' ? 'page' : undefined}>Favorites <span>{totalFavorites}</span></Link><Link href="/dashboard?view=all" aria-current={workspace.view === 'all' ? 'page' : undefined}>All decks <span>{totalDecks}</span></Link></nav>}
        </div>
        {(data.rows.length > 0 || !personal) && <div className={styles.toolbar}>
          <label className={styles.search}>Search decks<input type="search" placeholder="Deck name or strategy" value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} /></label>
          <label>Color identity<select value={filters.color} onChange={event => setFilters({ ...filters, color: event.target.value })}><option value="">All identities</option>{COLORS.map(color => <option key={color} value={color}>Includes {COLOR_NAMES[color]}</option>)}<option value="C">Colorless</option><option value="unknown">Unavailable</option></select></label>
          <details className={styles.filters}><summary className="button button-secondary button-small">Filters &amp; price</summary><div>
            <label>Sync status<select value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value })}><option value="">All statuses</option>{SYNC_STATUSES.map(status => <option key={status}>{status}</option>)}</select></label>
            <label>Price source<select value={data.priceMarket} disabled={changingPriceMarket} onChange={event => {
              const value = event.target.value;
              startPriceMarketChange(() => setPriceMarket(value));
            }}>{Object.entries(PRICE_MARKETS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          </div></details>
          {(filters.search || filters.color || filters.status) && <button type="button" className="button-quiet button-small" onClick={() => setFilters({ search: '', color: '', status: '' })}>Reset</button>}
          <div className={`table-actions ${styles.tableActions}`}>
            {selected.length > 0 && <a href="#selected-comparison" className="button button-secondary button-small">Compare {selected.length}/4 ↓</a>}
            <a className="button button-secondary button-small" href={csvHref}>Export CSV <span aria-hidden="true">↓</span></a>
            <details className="column-picker"><summary className="button button-secondary button-small">Columns</summary>
              <div className="column-options">{pickerGroups.map(({ group, columns }) => <fieldset key={group}>
                <legend>{groupTitles[group]}</legend>
                {columns.map(column => <label className="checkbox-label" key={column.id}><input type="checkbox" checked={columnIds.includes(column.id)} onChange={event => {
                  const { checked } = event.target;
                  if (!checked) setSorting(current => current.filter(sort => sort.id !== column.id));
                  setColumnIds(current => checked ? [...current, column.id] : current.filter(id => id !== column.id));
                }} />{optionLabel(column)}</label>)}
              </fieldset>)}
              {enabledAnalyzers.length > 0 && <fieldset><legend>Independent analyzers</legend>{analyzerColumns.filter(column => enabledAnalyzers.includes(column.id)).map(column => <label className="checkbox-label" key={column.id}><input type="checkbox" checked={!hiddenAnalyzers.includes(column.id)} onChange={event => {
                const checked = event.target.checked;
                setHiddenAnalyzers(current => checked ? current.filter(id => id !== column.id) : [...current, column.id]);
                if (!checked) setSorting(current => current.filter(sort => sort.id !== column.id));
              }} />{column.label}</label>)}</fieldset>}
              </div>
            </details>
          </div>
        </div>}
        {selected.length > 0 && <div className={styles.selection} role="status">{selected.length} selected <button type="button" className="button-quiet button-small" onClick={() => setSelectedIds([])}>Clear selection</button></div>}
        {(workspace?.syncing || pending) && <p className={styles.inlineStatus} role="status">{workspace?.syncing ? 'Syncing decks. Saved lists are available while updates arrive.' : 'Analysis in progress. Scores will appear here when ready.'}</p>}
        {rows.length ? <div className="table-scroll" role="region" aria-label="Scrollable deck comparison" tabIndex={0}>
          <table className="comparison-table">
            <caption className="sr-only">Deck metrics. Activate a column heading to sort. Activate a role score or count to see its contributors.</caption>
            <colgroup><col className="deck-col" /></colgroup>
            {grouped.map(({ group, span }) => <colgroup key={group} span={span} />)}
            <thead>
              <tr className="group-row"><th className="sticky-name" scope="col">Deck Info</th>{grouped.map(({ group, span }) => <th key={group} scope="colgroup" className="group-start" colSpan={span}>{groupTitles[group]}</th>)}</tr>
              <tr className="column-row">{columns.map((column, index) => {
                const header = table.getColumn(column.id);
                const direction = header?.getIsSorted();
                const label = shortLabels[column.id] ?? column.label;
                const title = column.id === 'power'
                  ? 'Estimated Power · uses average MV across all Favorites. See the comparison help.'
                  : isScoredRole(column.id)
                    ? `${column.label} · weighted points per copy: ${data.settings.scoringRules[column.id].map(({ tag, weight }) => `${tag} = ${weight}`).join(' · ') || 'no rules'}`
                    : column.label;
                return <th key={column.id} scope="col" className={`${column.id === 'name' ? 'sticky-name' : ''} ${column.numeric ? 'numeric' : ''} ${index === 1 || index > 0 && column.group !== columns[index - 1].group ? 'group-start' : ''}`} aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined}><button type="button" title={title} aria-label={`Sort by ${column.label}`} onClick={header?.getToggleSortingHandler()}>{label}<span className="sort-mark" aria-hidden="true">{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span></button></th>;
              })}</tr>
            </thead>
            <tbody>{sortedRows.map(({ original: row }) => {
              const checked = resolvedSelectedIds.has(row.id);
              return <tr key={row.id} data-selected={checked || undefined}>
                <th className="sticky-name" scope="row"><div className="deck-key"><input type="checkbox" checked={checked} disabled={!checked && selected.length >= 4} aria-label={`Compare ${row.values.name}`} onChange={() => toggleSelection(row.id)} /><Link prefetch={false} className="deck-name" href={`${deckBase}/${row.id}`} title={String(row.values.name)}>{row.values.name}</Link></div></th>
                {metrics.map((column, index) => {
                  const stats = benchmark.metrics[column.id];
                  const tone = stats && typeof row.values[column.id] === 'number' ? `heat-${heatBand(row.values[column.id], stats)}` : '';
                  return <td className={`${tone} ${column.numeric ? 'numeric' : ''} ${index === 0 || column.group !== columns[index].group ? 'group-start' : ''}`} key={column.id}><DeckMetric row={row} column={column} deckBase={deckBase} analyzers={analyzerSummaries[row.id]} /></td>;
                })}
              </tr>;
            })}</tbody>
            <tfoot><tr><th scope="row" className="sticky-name">Filtered summary</th>{metrics.map(column => <td key={column.id} className={column.numeric ? 'numeric' : ''}>
              {isAnalyzerId(column.id) ? <span className="sr-only">Not aggregated</span> : summary[column.id] == null ? <Missing /> : displayValue(column.id, summary[column.id])}
            </td>)}</tr></tfoot>
          </table>
        </div> : <div className="empty-state">
          <h3>{data.rows.length ? 'No decks match these filters.' : 'No favorites selected.'}</h3>
          <p>{data.rows.length ? 'Change your search or clear filters to see more decks.' : personal ? 'Open all decks to explore your collection, or choose favorites on Moxfield and refresh.' : 'Choose favorites to start comparing your saved decks.'}</p>
          {data.rows.length > 0 && <button type="button" className="button-secondary" onClick={() => setFilters({ search: '', color: '', status: '' })}>Clear filters</button>}
          {discovery && !data.rows.length && <button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Add favorites</button>}
          {personal && !data.rows.length && <Link className="button button-secondary" href="/dashboard?view=all">View all decks</Link>}
        </div>}
        {rows.length > 0 && <MedianLegend columns={medianColumns} metrics={benchmark.metrics} sample={benchmark.sample} />}
      </section>}
      {selected.length > 0 && <SelectedComparison selected={selected} roles={roles} benchmark={benchmark} clear={() => setSelectedIds([])} deckBase={deckBase} />}
      {rows.length > 0 && !onboarding && !initialSync && <div className={styles.secondary}>
        {selected.filter(deck => data.favoriteCards.completeDeckIds.includes(deck.id)).length >= 2 && <DeckOverlap index={data.favoriteCards} selected={selected} />}
        {favoriteCards.entries.length > 0 && <FavoriteCards {...favoriteCards} sample={rows.length} all={workspace?.view === 'all'} />}
        {benchmark.curve.some(metric => metric.known > 0) && <TypicalManaCurve {...benchmark} selected={selected} roleManaByDeck={data.roleManaByDeck} />}
        <Distribution title="Role distribution" columns={COLUMNS.filter(column => isScoredRole(column.id))} metrics={benchmark.metrics} sample={rows.length} />
        <Distribution title="Card type distribution" columns={COLUMNS.filter(column => column.group === 'Card Types')} metrics={benchmark.metrics} sample={rows.length} />
      </div>}
      <dialog ref={help} className={styles.help} aria-labelledby="comparison-help-title">
        <div className={styles.helpHeading}><h2 id="comparison-help-title">Know your collection</h2><button type="button" className="button-secondary" onClick={() => help.current?.close()}>Close</button></div>
        <h3>Compare saved decks</h3><p>Sort a column, search by deck name or strategy, and select 2–4 decks for a side-by-side comparison and card overlap. Open a deck name for its saved list. Export CSV uses the current view, filters, and visible local columns.</p>
        <h3>Read the numbers</h3><p>Zero is a verified zero; a dash means unavailable. Draw, Ramp, Removal, Protection, and Win Cons are weighted Moxfield tag points. Open a value to see contributors. Heat colors compare matching decks, not deck quality.</p>
        <p>The summary totals available deck prices, averages mana values, and shows the median for copy counts and scores. Lands include modal land faces without adding a second copy. Mana curves use the front face.</p>
        <p>Primary deck only: a complete decklist or main plus commander. Colored components of hybrid and Phyrexian pips count once each; {'{C}'} counts separately. All saved faces count, weighted by copies. Card types can overlap.</p>
        <h3>Power &amp; independent analyzers</h3><p>Commander Bracket is a provisional December 2026 recommendation from the saved list, not Estimated Power. Independent analyzer scores use their own methods. Pending scores appear automatically; they are not heat-mapped, aggregated, or exported.</p>
        <p><strong>Estimated Power:</strong> (Draw + 0.9 × Ramp + 0.8 × Removal + 0.7 × Protection + Plan + 0.75 × Flavor + 1.5 × Win Cons + Lands) × (5 + deck MV − mean Favorites MV). Both mana values exclude lands; the Favorites mean is independent of the current view and filters.</p>
        {demo && <p>This demo uses fictional, incomplete lists. Owner management remains available through Add deck and Manage favorites.</p>}
      </dialog>
    </main>
    {view && discovery && <ManagementDrawer data={{ ...data, discovery }} view={view} onView={setView} onClose={() => setView(null)} notice={notice} error={error} />}
  </>;
}
