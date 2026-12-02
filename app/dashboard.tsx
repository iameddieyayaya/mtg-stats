'use client';

import Link from 'next/link';
import { memo, useMemo, useState } from 'react';
import { getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import { COLUMNS, CURVE_BINS, DEFAULT_COLUMNS, SYNC_STATUSES, colorLeaders, comparisonModel, devotionDistribution, displayValue, heatBand, type AnalyticsRow, type ColorLeaderGroup, type ComparisonModel, type MetricStats } from '../lib/analytics';
import { COLORS, COLOR_NAMES, COUNT_ROLES, DEVOTION_COLORS, DEVOTION_NAMES, PROFILE, isScoredRole, profileUrl } from '../lib/types';
import { Feedback, ManagementDrawer, Operation, timestamp, type ManagementData, type ManagementView } from './dashboard-management';

type DashboardProps = { data: Omit<ManagementData, 'discovery'> & { rows: AnalyticsRow[]; discovery: ManagementData['discovery'] | null }; notice?: string; error?: string };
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
  price: 'Price', mvWithLands: 'MV incl. lands', mvWithoutLands: 'MV excl. lands',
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
  if (id === 'price') {
    const pricing = row.pricing;
    const coverage = `${pricing.pricedCopies} of ${pricing.totalCopies ?? 'unknown'} primary copies priced`;
    const provenance = `${pricing.source ?? 'Provider unavailable'} · ${pricing.asOf ? `Price as of ${new Date(pricing.asOf).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'Price date unavailable'} · ${coverage}`;
    return <Link prefetch={false} className="metric-link" href={`/decks/${row.id}#price-details`} title={provenance}>
      {value == null ? <Missing /> : displayValue(id, value)}{pricing.partial && <small className="metric-partial">partial</small>}
      <span className="sr-only"> · {provenance}. View price details.</span>
    </Link>;
  }
  if (id === 'mvWithLands' || id === 'mvWithoutLands') return <Link prefetch={false} className="metric-link" href={`/decks/${row.id}?mv=${id === 'mvWithLands' ? 'with-lands' : 'without-lands'}#mana-curve`} title="Quantity-weighted average from saved primary card mana values. View curve.">{value == null ? <Missing /> : displayValue(id, value)}</Link>;
  return value == null ? <Missing /> : displayValue(id, value);
}

function ColorLeaders({ leaders }: { leaders: ColorLeaderGroup[] }) {
  return <section className="overview-leaders" aria-labelledby="leaders-title">
    <h3 id="leaders-title">Color leaders</h3>
    <p className="small muted">Highest share of each color’s pips per deck, excluding colorless.</p>
    <dl>{leaders.map(({ color, decks }) => {
      const name = COLOR_NAMES[color].toLowerCase();
      return <div key={color} className={`mana-${color.toLowerCase()}`}>
        <dt><span className="mana-symbol" aria-hidden="true">{color}</span><span className="sr-only">{COLOR_NAMES[color]}</span></dt>
        <dd>{decks.length === 0 ? <span className="muted">No qualifying deck</span> : <>
          {decks.length > 1 && <small className="muted">Tie</small>}
          <ul>{decks.map(({ id, name: deck, pips, coloredPips }) => <li key={id}>
            <Link prefetch={false} href={`/decks/${id}`}>{deck}</Link>{' · '}
            <span className="leader-pips">{share.format(pips / coloredPips)} {name} · {integer.format(pips)} {name} {pips === 1 ? 'pip' : 'pips'}</span>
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
      <dl className="overview-metrics">
        <div>
          <dt>Combined deck price</dt>
          <dd className="overview-value">{summary.price == null ? <Missing /> : displayValue('price', summary.price)}{priceCoverage.partial && <span className="metric-partial">Partial</span>}</dd>
          <dd>{priceCoverage.pricedDecks} / {rows.length} decks priced · {integer.format(priceCoverage.pricedCopies)} / {priceCoverage.totalCopies == null ? 'unknown' : integer.format(priceCoverage.totalCopies)} copies priced</dd>
          <dd>Shared cards count in each deck; not collection value.</dd>
        </div>
        <div>
          <dt>Mean mana value</dt>
          <dd className="overview-value">{summary.mvWithoutLands == null ? <Missing /> : displayValue('mvWithoutLands', summary.mvWithoutLands)}</dd>
          <dd>Excluding lands · {manaCoverage.mvWithoutLands} / {rows.length} decks known</dd>
        </div>
        <div>
          <dt>Median land copies</dt>
          <dd className="overview-value">{land.median ?? <Missing />}</dd>
          <dd>Primary deck · {land.known} / {rows.length} decks known</dd>
        </div>
      </dl>
      <section className="overview-devotion" aria-labelledby="devotion-title">
        <h3 id="devotion-title">Mana devotion</h3>
        <p className="small muted">Share of known mana symbols · Not commander color identity</p>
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
        <p className="small muted">{known} / {rows.length} decks with complete mana costs · {known ? integer.format(symbols) : <Missing />} known symbols</p>
        {symbols === 0 && <p className="small muted">{known ? 'No mana symbols in the decks with known costs.' : 'Mana symbols unavailable for these decks.'}</p>}
      </section>
      <ColorLeaders leaders={leaders} />
    </div>}
  </section>;
});

function TypicalManaCurve({ curve, sample }: ComparisonModel['benchmark']) {
  const { known } = curve[0];
  return <details className="panel typical-curve">
    <summary>Typical mana curve</summary>
    <p className="small muted">Median copies excluding lands · {known} / {sample} decks known</p>
    {known === 0 ? <p className="small muted">No matching decks have a complete mana curve.</p> :
      <dl>{CURVE_BINS.map((bin, index) => <div key={bin}><dt>MV {bin}</dt><dd>{curve[index].median}</dd></div>)}</dl>}
  </details>;
}

function MedianLegend({ columns, metrics, sample }: { columns: Column[]; metrics: Record<string, MetricStats>; sample: number }) {
  return <div className="table-notes">
    <div className="heat-legend" aria-label="Median heatmap legend">
      <span className="heat--2">Below median</span><span className="heat-0">At median</span><span className="heat-2">Above median</span>
      <p>Compared with matching decks, not deck quality.</p>
    </div>
    <p><strong>0</strong> means a verified zero; <strong>—</strong> means unavailable.</p>
    <p>Draw, Ramp, Removal, Protection, and Win Cons total weighted points across card copies, including fractional points. Card Types show primary-deck copies; a multitype card counts in each applicable column.</p>
    <details className="range-legend"><summary>Metric ranges &amp; coverage</summary><ul>{columns.map(({ id, label, group }) => {
      const { min, max, median, known } = metrics[id];
      const unit = group === 'Devotion' ? 'pips' : isScoredRole(id) ? 'points' : 'copies';
      return <li key={id}>{label}: {min == null ? 'Unavailable' : `${min}–${max} ${unit} · median ${median}`} · {known} / {sample} decks</li>;
    })}</ul></details>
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

export function Dashboard({ data, notice, error }: DashboardProps) {
  const [view, setView] = useState<ManagementView | null>(null);
  const [filters, setFilters] = useState({ search: '', color: '', status: '' });
  const [sorting, setSorting] = useState<SortingState>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [columnIds, setColumnIds] = useState(defaultColumnIds);
  const model = useMemo(() => comparisonModel(data.rows, { filters, columnIds }), [data.rows, filters, columnIds]);
  const { rows, columns, summary, benchmark, priceCoverage, manaCoverage } = model;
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
        <nav aria-label="Account"><a href={profileUrl(PROFILE)} target="_blank" rel="noreferrer">{PROFILE} <span aria-hidden="true">↗</span></a><Operation op="logout" className="button-quiet">Sign out</Operation></nav>
      </div>
    </header>
    <main className="shell dashboard">
      <section className="page-heading" aria-labelledby="page-title">
        <div><p className="eyebrow">Moxfield / Favorites</p><h1 id="page-title">Deck comparison</h1><p className="lede">Read your favorites side by side, from mana pips to the roles you tag.</p></div>
        {discovery && <div className="heading-actions"><button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Add deck</button><button type="button" className="button-secondary" aria-haspopup="dialog" onClick={() => setView('roster')}>Manage favorites</button><Operation op="sync" className="button-secondary" disabled={!data.source.favorites && (!data.source.refresh || !activeCount)}>Sync now</Operation></div>}
      </section>
      {!view && <Feedback notice={notice} error={error} />}
      <div className="source-strip">
        <span><i className={`status-dot${discovery && data.source.refresh ? ' is-live' : ''}`} aria-hidden="true" />{!discovery ? 'Read-only demo · saved snapshots' : data.source.refresh ? 'Approved refresh available' : 'Refresh unavailable · saved snapshots only'}</span>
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
                const title = isScoredRole(column.id)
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
              {column.aggregate === 'median' && <small>Median</small>}
              {column.id === 'price' && <small>Total · {priceCoverage.partial ? 'Partial · ' : ''}{priceCoverage.pricedDecks}/{priceCoverage.totalDecks} decks priced</small>}
              {(column.id === 'mvWithLands' || column.id === 'mvWithoutLands') && <small>Mean · {manaCoverage[column.id]}/{rows.length} decks known</small>}
            </td>)}</tr></tfoot>
          </table>
        </div> : <div className="empty-state">
          <h3>{data.rows.length ? 'No favorites match these filters.' : 'No favorites yet.'}</h3>
          <p>{data.rows.length ? 'Change your search or clear filters to see more decks.' : discovery ? `Copy owned deck URLs from ${PROFILE}’s Moxfield Favorites. Tracked decks are not favorites until you choose them.` : 'No saved Favorites are available in this demo.'}</p>
          {discovery && !data.rows.length && <button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Paste Favorites URLs</button>}
        </div>}
        {rows.length > 0 && <MedianLegend columns={medianColumns} metrics={benchmark.metrics} sample={benchmark.sample} />}
      </section>
      {selected.length > 0 && <SelectedComparison selected={selected} roles={roles} benchmark={benchmark} clear={() => setSelectedIds([])} />}
      {rows.length > 0 && <TypicalManaCurve {...benchmark} />}
      <details className="metric-method"><summary>How the numbers work</summary><p>Primary deck only: a complete decklist or main plus commander. Colored components of hybrid and Phyrexian pips count once each; {'{C}'} counts separately. All saved faces count, weighted by copies. Types can overlap. Rank, Total, Uniqueness and sheet C/X/P are unavailable without verified definitions.</p></details>
    </main>
    {view && discovery && <ManagementDrawer data={{ ...data, discovery }} view={view} onView={setView} onClose={() => setView(null)} notice={notice} error={error} />}
  </>;
}
