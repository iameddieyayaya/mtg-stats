'use client';

import Link from 'next/link';
import { memo, useMemo, useState, useTransition } from 'react';
import { getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import { COLUMNS, CURVE_BINS, DEFAULT_COLUMNS, ROLE_MANA_BUCKETS, SYNC_STATUSES, colorLeaders, comparisonModel, devotionDistribution, displayValue, favoriteDeckOverlaps, heatBand, sharedFavoriteCards, type AnalyticsRow, type ColorLeaderGroup, type ComparisonModel, type FavoriteCardIndex, type MetricStats, type SharedFavoriteCards, type roleManaCurve } from '../lib/analytics';
import { COLORS, COLOR_NAMES, COUNT_ROLES, DEVOTION_COLORS, DEVOTION_NAMES, PRICE_MARKETS, PROFILE, SCORE_LABELS, SCORED_ROLES, isScoredRole, profileUrl, type PriceMarket, type ScoredRole } from '../lib/types';
import { setPriceMarket } from './actions';
import { Feedback, ManagementDrawer, Operation, timestamp, type ManagementData, type ManagementView } from './dashboard-management';

type RoleManaByDeck = Record<string, Record<string, ReturnType<typeof roleManaCurve>>>;
type DashboardProps = { data: Omit<ManagementData, 'discovery'> & { rows: AnalyticsRow[]; favoriteCards: FavoriteCardIndex; roleManaByDeck: RoleManaByDeck; priceMarket: PriceMarket; discovery: ManagementData['discovery'] | null }; account: 'sign-in' | 'sign-out' | null; notice?: string; error?: string };
type Column = typeof COLUMNS[number];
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
  price: 'Price', mvWithLands: 'MV incl. lands', mvWithoutLands: 'MV', power: 'Power',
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

function RoleValue({ row, id, label }: { row: AnalyticsRow; id: string; label: string }) {
  const value = row.values[id];
  const scored = isScoredRole(id);
  if (value == null && !scored && !COUNT_ROLES.some(role => role === id)) return <Missing />;
  const unit = scored ? 'points' : 'copies';
  return <Link prefetch={false} className="tag-count" href={`/decks/${row.id}?${scored ? 'score' : 'tag'}=${encodeURIComponent(id)}#tag-contributors`} aria-label={`${label}: ${value == null ? 'unavailable' : `${value} ${unit}`} in ${row.values.name}. View contributors.`}>{value == null ? <Missing /> : displayValue(id, value)}</Link>;
}

function Identity({ row }: { row: AnalyticsRow }) {
  if (!row.colorIdentity) return <Missing />;
  const colors = row.colorIdentity.length ? row.colorIdentity : ['C'] as const;
  return <span className="identity" aria-label={colors.map(color => DEVOTION_NAMES[color]).join(', ')}>{colors.map(color => <span key={color} className={`mana-symbol mana-${color.toLowerCase()}`} aria-hidden="true">{color}</span>)}</span>;
}

const statusClasses = { Paused: 'paused', 'Refresh failed': 'failed', Synced: 'synced', Imported: 'imported', 'No snapshot': 'missing' };

function DeckMetric({ row, column }: { row: AnalyticsRow; column: Column }) {
  const { id, label, group } = column;
  const value = row.values[id];
  if (id === 'identity') return <Identity row={row} />;
  if (id === 'syncStatus') return <span className={`status-badge status-${statusClasses[row.syncStatus]}`}>{row.syncStatus}</span>;
  if (group === 'Moxfield Tags') return <RoleValue row={row} id={id} label={label} />;
  if (id === 'price') return <Link prefetch={false} className="metric-link" href={`/decks/${row.id}#price-details`} title="View price details">
    {value == null ? <Missing /> : displayValue(id, value)}
    <span className="sr-only"> · View price details</span>
  </Link>;
  if (id === 'mvWithLands' || id === 'mvWithoutLands') return <Link prefetch={false} className="metric-link" href={`/decks/${row.id}?mv=${id === 'mvWithLands' ? 'with-lands' : 'without-lands'}#mana-curve`} title="Quantity-weighted average from saved primary card mana values. View curve.">{value == null ? <Missing /> : displayValue(id, value)}</Link>;
  return value == null ? <Missing /> : displayValue(id, value);
}

function ColorLeaders({ leaders }: { leaders: ColorLeaderGroup[] }) {
  return <section className="overview-leaders" aria-labelledby="leaders-title">
    <h3 id="leaders-title">Color leaders</h3>
    <p className="small muted">Highest share of colored pips per deck</p>
    <dl>{leaders.map(({ color, decks }) => {
      return <div key={color} className={`mana-${color.toLowerCase()}`}>
        <dt><span className="mana-symbol" aria-hidden="true">{color}</span><span className="sr-only">{COLOR_NAMES[color]}</span></dt>
        <dd>{decks.length === 0 ? <span className="muted">No qualifying deck</span> : <>
          {decks.length > 1 && <small className="muted">Tie</small>}
          <ul>{decks.map(({ id, name: deck, pips, coloredPips }) => <li key={id}>
            <Link prefetch={false} href={`/decks/${id}`}>{deck}</Link>{' · '}
            <span className="leader-pips">{share.format(pips / coloredPips)}</span>
          </li>)}</ul>
        </>}</dd>
      </div>;
    })}</dl>
  </section>;
}

const FavoritesOverview = memo(function FavoritesOverview({ rows, summary, benchmark, priceCoverage, manaCoverage }: Pick<ComparisonModel, 'rows' | 'summary' | 'benchmark' | 'priceCoverage' | 'manaCoverage'>) {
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

  return <section className="panel favorites-overview" aria-labelledby="overview-title">
    <h2 id="overview-title">Favorites overview</h2>
    {rows.length === 0 ? <p className="muted">No matching decks to summarize.</p> : <div className="overview-layout">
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
      <ColorLeaders leaders={leaders} />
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
    </div>}
  </section>;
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

function FavoriteCards({ entries, completeDecks, sample }: SharedFavoriteCards & { sample: number }) {
  return <details className="panel favorite-cards">
    <summary>Favorite cards <span className="count-badge" aria-live="polite">{entries.length}</span></summary>
    <p className="small muted">Nonlands found in at least two matching favorites. Each deck counts once.</p>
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
    <RoleManaPoints selected={selected} roleManaByDeck={roleManaByDeck} />
  </details>;
}

function RoleManaPoints({ selected, roleManaByDeck }: { selected: AnalyticsRow[]; roleManaByDeck: RoleManaByDeck }) {
  const [role, setRole] = useState<ScoredRole>('Card Draw');
  const label = SCORE_LABELS[role];
  const decks = selected.map(({ id, values }) => ({ id, name: values.name, result: roleManaByDeck[id][role] }));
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
    <details className="range-legend"><summary>Metric definitions &amp; coverage</summary>
      <p>The summary shows a price total, mean mana values, and medians for counts and scores across matching favorites.</p>
      <p><strong>0</strong> means a verified zero; <strong>—</strong> means unavailable.</p>
      <p>Draw, Ramp, Removal, Protection, and Win Cons total weighted points across card copies, including fractional points. Card Types show primary-deck copies; a multitype card counts in each applicable column.</p>
      <p><strong>Estimated Power:</strong> (Draw + 0.9 × Ramp + 0.8 × Removal + 0.7 × Protection + Plan + 0.75 × Flavor + 1.5 × Win Cons + Lands) × (5 + deck MV − mean Favorites MV). MV excludes lands. The mean uses all Favorites, even when the table is filtered.</p>
      <ul>{columns.map(({ id, label, group }) => {
        const { min, max, median, known } = metrics[id];
        const unit = group === 'Devotion' ? 'pips' : id === 'power' || isScoredRole(id) ? 'points' : 'copies';
        return <li key={id}>{label}: {min == null ? 'Unavailable' : `${displayValue(id, min)}–${displayValue(id, max)} ${unit} · median ${displayValue(id, median)}`} · {known} / {sample} decks</li>;
      })}</ul>
    </details>
  </div>;
}

function SelectedComparison({ selected, roles, benchmark, clear }: {
  selected: AnalyticsRow[];
  roles: Column[];
  benchmark: { sample: number; metrics: Record<string, MetricStats>; curve: MetricStats[] };
  clear: () => void;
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
    <p className="section-description">{selected.length} selected · Median of {benchmark.sample} filtered favorites. Per-metric sample sizes exclude unavailable values.</p>
    {selected.length < 2 ? <p className="section-description">Select at least one more deck to compare.</p> : <div className="selected-scroll" role="region" aria-label="Selected comparison metrics" tabIndex={0}>
      <table className="selected-table">
        <thead><tr><th scope="col">Metric</th>{selected.map(row => <th scope="col" key={row.id}><Link prefetch={false} href={`/decks/${row.id}`}>{row.values.name}</Link></th>)}<th scope="col">Median · known n</th></tr></thead>
        <tbody>{entries.map(({ id, label, role, stats }) => <tr key={id}>
          <th scope="row">{label}{role && !isScoredRole(id) ? ' copies' : ''}</th>{selected.map(row => <td key={row.id}>{role ? <RoleValue row={row} id={id} label={label} /> : row.values[id] ?? <Missing />}</td>)}<td>{stats.median ?? <Missing />} <small>· n={stats.known}</small></td>
        </tr>)}</tbody>
        <tbody><tr><th colSpan={selected.length + 2} className="curve-divider">Mana curve · copies excluding lands</th></tr>
          {CURVE_BINS.map((bin, index) => <tr key={bin}><th scope="row">MV {bin}</th>{selected.map(row => <td key={row.id}>{row.curve?.[index] ?? <Missing />}</td>)}<td>{benchmark.curve[index].median ?? <Missing />} <small>· n={benchmark.curve[index].known}</small></td></tr>)}
        </tbody>
      </table>
    </div>}
  </section>;
}

export function Dashboard({ data, account, notice, error }: DashboardProps) {
  const [view, setView] = useState<ManagementView | null>(null);
  const [filters, setFilters] = useState({ search: '', color: '', status: '' });
  const [sorting, setSorting] = useState<SortingState>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [columnIds, setColumnIds] = useState(defaultColumnIds);
  const [changingPriceMarket, startPriceMarketChange] = useTransition();
  const model = useMemo(() => comparisonModel(data.rows, { filters, columnIds }), [data.rows, filters, columnIds]);
  const { rows, columns, summary, benchmark, priceCoverage, manaCoverage } = model;
  const favoriteCards = useMemo(() => sharedFavoriteCards(data.favoriteCards, rows), [data.favoriteCards, rows]);
  const csvHref = useMemo(() => model.exportHref(), [model]);
  const metrics = columns.slice(1);
  const grouped = groups.map(group => ({ group, span: metrics.filter(column => column.group === group).length })).filter(({ span }) => span > 0);
  const medianColumns = metrics.filter(column => column.aggregate === 'median');
  const roles = columns.filter(column => column.group === 'Moxfield Tags');
  const table = useReactTable({ data: rows, columns: columnDefinitions, state: { sorting }, onSortingChange: setSorting, enableMultiSort: false, getCoreRowModel: core, getSortedRowModel: sorted, getRowId: row => row.id });
  const sortedRows = table.getRowModel().rows;
  const retainedIds = model.retainSelection(selectedIds);
  // Clear excluded checks from state so widening a filter doesn't restore them.
  if (retainedIds !== selectedIds) setSelectedIds(retainedIds);
  const resolvedSelectedIds = new Set(retainedIds);
  const selected = sortedRows.filter(row => resolvedSelectedIds.has(row.id)).map(row => row.original);
  const activeCount = data.decks.filter(deck => deck.isFavorite && !deck.paused).length;
  const { discovery } = data;

  function toggleSelection(id: string) {
    setSelectedIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  }

  return <>
    <a className="skip-link" href="#comparison">Skip to deck comparison</a>
    <header className="masthead">
      <div className="masthead-inner">
        <Link className="wordmark" href="/" aria-label="Deck Ledger home"><span className="brand-symbol" aria-hidden="true">DL</span> Deck Ledger</Link>
        <nav aria-label="Account">
          <a href={profileUrl(PROFILE)} target="_blank" rel="noreferrer">{PROFILE} <span aria-hidden="true">↗</span></a>
          {account === 'sign-out' && <Operation op="logout" className="button-quiet">Sign out</Operation>}
          {account === 'sign-in' && <Link href="/?signIn=1">Owner sign in</Link>}
        </nav>
      </div>
    </header>
    <main className="shell dashboard">
      <section className="page-heading" aria-labelledby="page-title">
        <h1 id="page-title">Deck comparison</h1>
        {discovery && <div className="heading-actions"><button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Add deck</button><button type="button" className="button-secondary" aria-haspopup="dialog" onClick={() => setView('roster')}>Manage favorites</button><Operation op="sync" className="button-secondary" disabled={!data.source.favorites && (!data.source.refresh || !activeCount)}>Sync now</Operation></div>}
      </section>
      {!view && <Feedback notice={notice} error={error} />}
      <div className="source-strip">
        <span><i className={`status-dot${discovery && data.source.refresh ? ' is-live' : ''}`} aria-hidden="true" />{!discovery ? 'Read-only · saved snapshots' : data.source.refresh ? 'Approved refresh available' : 'Refresh unavailable · saved snapshots only'}</span>
        <span>Last successful sync <strong>{timestamp(data.settings.lastSuccess)}</strong></span>
        <span><strong>{data.rows.length}</strong> favorites{discovery && <> · <strong>{activeCount}</strong> unpaused · {data.decks.length} tracked</>}</span>
      </div>
      <section className="filter-bar" aria-label="Filter favorite decks">
        <label className="search-filter">Search favorites<input type="search" placeholder="Deck name or strategy" value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} /></label>
        <label>Commander color identity<select value={filters.color} onChange={event => setFilters({ ...filters, color: event.target.value })}>
          <option value="">All identities</option>{COLORS.map(color => <option key={color} value={color}>Includes {COLOR_NAMES[color]}</option>)}<option value="C">Colorless</option><option value="unknown">Unavailable</option>
        </select></label>
        <label>Sync status<select value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value })}>
          <option value="">All statuses</option>{SYNC_STATUSES.map(status => <option key={status}>{status}</option>)}
        </select></label>
        <label>Price source<select value={data.priceMarket} disabled={changingPriceMarket} onChange={event => {
          const value = event.target.value;
          startPriceMarketChange(() => setPriceMarket(value));
        }}>
          {Object.entries(PRICE_MARKETS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        {(filters.search || filters.color || filters.status) && <button type="button" className="button-secondary button-small" onClick={() => setFilters({ search: '', color: '', status: '' })}>Reset filters</button>}
      </section>
      <FavoritesOverview rows={rows} summary={summary} benchmark={benchmark} priceCoverage={priceCoverage} manaCoverage={manaCoverage} />
      <section className="panel comparison-panel" id="comparison" aria-labelledby="comparison-title">
        <div className="section-heading comparison-heading">
          <div><h2 id="comparison-title">Favorite decks <span className="count-badge" aria-live="polite">{rows.length} / {data.rows.length}</span></h2><p className="small muted"><span aria-hidden="true">↔ </span>Scroll or sort columns · Select 2–4 decks to compare</p></div>
          <div className="table-actions">
            {selected.length > 0 && <a href="#selected-comparison" className="button button-secondary button-small">Compare {selected.length}/4 ↓</a>}
            <a className="button button-secondary button-small" href={csvHref}>Export CSV <span aria-hidden="true">↓</span></a>
            <details className="column-picker"><summary className="button button-secondary button-small">More columns</summary>
              <div className="column-options">{pickerGroups.map(({ group, columns }) => <fieldset key={group}>
                <legend>{groupTitles[group]}</legend>
                {columns.map(column => <label className="checkbox-label" key={column.id}><input type="checkbox" checked={columnIds.includes(column.id)} onChange={event => {
                  const { checked } = event.target;
                  if (!checked) setSorting(current => current.filter(sort => sort.id !== column.id));
                  setColumnIds(current => checked ? [...current, column.id] : current.filter(id => id !== column.id));
                }} />{optionLabel(column)}</label>)}
              </fieldset>)}</div>
            </details>
          </div>
        </div>
        {rows.length ? <div className="table-scroll" role="region" aria-label="Scrollable favorite deck comparison" tabIndex={0}>
          <table className="comparison-table">
            <caption className="sr-only">Favorite deck metrics. Activate a column heading to sort. Activate a role score or count to see its contributors.</caption>
            <colgroup><col className="deck-col" /></colgroup>
            {grouped.map(({ group, span }) => <colgroup key={group} span={span} />)}
            <thead>
              <tr className="group-row"><th className="sticky-name" scope="col">Deck Info</th>{grouped.map(({ group, span }) => <th key={group} scope="colgroup" className="group-start" colSpan={span}>{groupTitles[group]}</th>)}</tr>
              <tr className="column-row">{columns.map((column, index) => {
                const header = table.getColumn(column.id);
                const direction = header?.getIsSorted();
                const label = shortLabels[column.id] ?? column.label;
                const title = column.id === 'power'
                  ? 'Estimated Power · Phil’s formula, using average MV across all Favorites. See Metric definitions & coverage.'
                  : isScoredRole(column.id)
                    ? `${column.label} · weighted points per copy: ${data.settings.scoringRules[column.id].map(({ tag, weight }) => `${tag} = ${weight}`).join(' · ') || 'no rules'}`
                    : column.label;
                return <th key={column.id} scope="col" className={`${column.id === 'name' ? 'sticky-name' : ''} ${column.numeric ? 'numeric' : ''} ${index === 1 || index > 0 && column.group !== columns[index - 1].group ? 'group-start' : ''}`} aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined}><button type="button" title={title} aria-label={`Sort by ${column.label}`} onClick={header?.getToggleSortingHandler()}>{label}<span className="sort-mark" aria-hidden="true">{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span></button></th>;
              })}</tr>
            </thead>
            <tbody>{sortedRows.map(({ original: row }) => {
              const checked = resolvedSelectedIds.has(row.id);
              return <tr key={row.id} data-selected={checked || undefined}>
                <th className="sticky-name" scope="row"><div className="deck-key"><input type="checkbox" checked={checked} disabled={!checked && selected.length >= 4} aria-label={`Compare ${row.values.name}`} onChange={() => toggleSelection(row.id)} /><Link prefetch={false} className="deck-name" href={`/decks/${row.id}`} title={String(row.values.name)}>{row.values.name}</Link></div></th>
                {metrics.map((column, index) => {
                  const stats = benchmark.metrics[column.id];
                  const tone = stats && typeof row.values[column.id] === 'number' ? `heat-${heatBand(row.values[column.id], stats)}` : '';
                  return <td className={`${tone} ${column.numeric ? 'numeric' : ''} ${index === 0 || column.group !== columns[index].group ? 'group-start' : ''}`} key={column.id}><DeckMetric row={row} column={column} /></td>;
                })}
              </tr>;
            })}</tbody>
            <tfoot><tr><th scope="row" className="sticky-name">Filtered summary</th>{metrics.map(column => <td key={column.id} className={column.numeric ? 'numeric' : ''}>
              {summary[column.id] == null ? <Missing /> : displayValue(column.id, summary[column.id])}
            </td>)}</tr></tfoot>
          </table>
        </div> : <div className="empty-state">
          <h3>{data.rows.length ? 'No favorites match these filters.' : 'No favorites yet.'}</h3>
          <p>{data.rows.length ? 'Change your search or clear filters to see more decks.' : discovery ? `Copy owned deck URLs from ${PROFILE}’s Moxfield Favorites. Tracked decks are not favorites until you choose them.` : 'No saved Favorites are available.'}</p>
          {discovery && !data.rows.length && <button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Paste Favorites URLs</button>}
        </div>}
        {rows.length > 0 && <MedianLegend columns={medianColumns} metrics={benchmark.metrics} sample={benchmark.sample} />}
      </section>
      {selected.length > 0 && <SelectedComparison selected={selected} roles={roles} benchmark={benchmark} clear={() => setSelectedIds([])} />}
      <DeckOverlap index={data.favoriteCards} selected={selected} />
      <FavoriteCards {...favoriteCards} sample={rows.length} />
      {rows.length > 0 && <TypicalManaCurve {...benchmark} selected={selected} roleManaByDeck={data.roleManaByDeck} />}
      <details className="metric-method"><summary>How the numbers work</summary><p>Primary deck only: a complete decklist or main plus commander. Colored components of hybrid and Phyrexian pips count once each; {'{C}'} counts separately. All saved faces count, weighted by copies. Types can overlap. Rank, Uniqueness and sheet C/X/P are unavailable without verified definitions.</p></details>
    </main>
    {view && discovery && <ManagementDrawer data={{ ...data, discovery }} view={view} onView={setView} onClose={() => setView(null)} notice={notice} error={error} />}
  </>;
}
