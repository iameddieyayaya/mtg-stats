'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import { COLUMNS, CURVE_BINS, SYNC_STATUSES, comparisonModel, devotionDistribution, displayValue, heatBand, type AnalyticsRow, type MetricStats } from '../lib/analytics';
import { COLORS, COLOR_NAMES, COUNT_ROLES, DEVOTION_NAMES, PROFILE, isScoredRole, profileUrl } from '../lib/types';
import { Feedback, ManagementDrawer, Operation, timestamp, type ManagementData, type ManagementView } from './dashboard-management';

type DashboardProps = { data: Omit<ManagementData, 'discovery'> & { rows: AnalyticsRow[]; discovery: ManagementData['discovery'] | null }; notice?: string; error?: string };
type Column = typeof COLUMNS[number];
const columnDefinitions: ColumnDef<AnalyticsRow>[] = COLUMNS.map(column => ({
  id: column.id,
  accessorFn: row => row.values[column.id] ?? undefined,
  sortUndefined: 'last',
  sortDescFirst: false,
}));
const groups = [...new Set(COLUMNS.map(column => column.group))];
const optionalColumns = COLUMNS.filter(column => column.optional);
const shortLabels: Record<string, string> = {
  identity: 'Identity', source: 'Source', syncStatus: 'Status', deckCopies: 'Copies',
  price: 'Price', mvWithLands: 'MV incl. lands', mvWithoutLands: 'MV excl. lands',
  devotionW: 'W', devotionU: 'U', devotionB: 'B', devotionR: 'R', devotionG: 'G', devotionC: 'C',
  typeEnchantment: 'Ench.', typePlaneswalker: 'Walker',
};
const core = getCoreRowModel<AnalyticsRow>();
const sorted = getSortedRowModel<AnalyticsRow>();
const integer = new Intl.NumberFormat('en-US');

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

function Devotion({ rows }: { rows: AnalyticsRow[] }) {
  const { known, symbols, colors } = useMemo(() => devotionDistribution(rows), [rows]);
  return <section className="panel devotion-panel" aria-labelledby="colors-title">
    <div className="section-heading"><h2 id="colors-title">Mana devotion</h2><p className="small muted">{known} of {rows.length} filtered favorites have complete mana costs</p></div>
    <div className="devotion-rail" aria-hidden="true">{colors.map(({ color, count }) => count ? <span key={color} className={`mana-${color.toLowerCase()}`} style={{ flexGrow: count }} /> : null)}</div>
    <dl className="color-chart" aria-label="Mana symbol totals and share of known symbols">{colors.map(({ color, count, percent }) => <div className={`color-stat mana-${color.toLowerCase()}`} key={color}>
      <dt><span className="mana-symbol" aria-hidden="true">{color}</span>{DEVOTION_NAMES[color]}</dt>
      <dd><strong>{count == null ? <Missing /> : integer.format(count)}</strong><small>{percent == null ? <Missing /> : `${percent.toFixed(1)}%`}</small></dd>
    </div>)}</dl>
    <p className="small muted devotion-note">{symbols ? `${integer.format(symbols)} known colored and colorless symbols across included decks` : 'No known symbols to calculate percentages.'} · Not commander color identity</p>
  </section>;
}

function RoleLegend({ roles, metrics, sample }: { roles: Column[]; metrics: Record<string, MetricStats>; sample: number }) {
  return <div className="table-notes">
    <div className="heat-legend" aria-label="Role heatmap legend">
      <span className="heat--2">Below median</span><span className="heat-0">At median</span><span className="heat-2">Above median</span>
      <p>Role points and copy counts relative to matching decks, not deck quality.</p>
    </div>
    <ul className="coverage-list" aria-label="Role score and count coverage">{roles.map(({ id, label }) => <li key={id}>{label}{isScoredRole(id) ? '' : ' copies'} available for <strong>{metrics[id].known} of {sample}</strong> favorites</li>)}</ul>
    <details className="range-legend"><summary>Role ranges</summary><ul>{roles.map(({ id, label }) => {
      const { min, max, median } = metrics[id];
      return <li key={id}>{label}: {min == null ? 'unavailable' : `${min}–${max} ${isScoredRole(id) ? 'points' : 'copies'} · median ${median}`}</li>;
    })}</ul></details>
    <p>Totals for points and copies and means for mana value use known observations only. <strong>0</strong> is a verified zero; <strong>—</strong> is unavailable.</p>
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
  const [extraColumns, setExtraColumns] = useState<string[]>([]);
  const model = useMemo(() => comparisonModel(data.rows, { filters, extraColumns, selectedIds }), [data.rows, filters, extraColumns, selectedIds]);
  const { rows, columns, summary, benchmark, priceCoverage, manaCoverage } = model;
  const metrics = columns.slice(1);
  const grouped = groups.map(group => ({ group, span: metrics.filter(column => column.group === group).length }));
  const roles = columns.filter(column => column.group === 'Moxfield Tags');
  const table = useReactTable({ data: rows, columns: columnDefinitions, state: { sorting }, onSortingChange: setSorting, enableMultiSort: false, getCoreRowModel: core, getSortedRowModel: sorted, getRowId: row => row.id });
  const sortedRows = table.getRowModel().rows;
  const resolvedSelectedIds = new Set(model.selected.map(row => row.id));
  const selected = sortedRows.filter(row => resolvedSelectedIds.has(row.id)).map(row => row.original);
  const activeCount = data.decks.filter(deck => deck.isFavorite && !deck.paused).length;
  const { discovery } = data;

  function changeFilters(next: typeof filters) {
    const nextModel = comparisonModel(data.rows, { filters: next, extraColumns, selectedIds });
    setSelectedIds(nextModel.selected.map(row => row.id));
    setFilters(next);
  }

  function toggleSelection(id: string) {
    const visibleSelection = selected.map(row => row.id);
    setSelectedIds(visibleSelection.includes(id) ? visibleSelection.filter(value => value !== id) : [...visibleSelection, id]);
  }

  const csv = new URLSearchParams(filters);
  for (const column of columns) csv.append('column', column.id);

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
        {discovery && <div className="heading-actions"><button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Add deck</button><button type="button" className="button-secondary" aria-haspopup="dialog" onClick={() => setView('roster')}>Manage favorites</button><Operation op="sync" className="button-secondary" disabled={!data.source.refresh || !activeCount}>Sync now</Operation></div>}
      </section>
      {!view && <Feedback notice={notice} error={error} />}
      <div className="source-strip">
        <span><i className={`status-dot${discovery && data.source.refresh ? ' is-live' : ''}`} aria-hidden="true" />{!discovery ? 'Read-only demo · saved snapshots' : data.source.refresh ? 'Approved refresh available' : 'Refresh unavailable · saved snapshots only'}</span>
        <span>Last successful sync <strong>{timestamp(data.settings.lastSuccess)}</strong></span>
        <span><strong>{data.rows.length}</strong> favorites{discovery && <> · <strong>{activeCount}</strong> unpaused · {data.decks.length} tracked</>}</span>
      </div>
      <section className="filter-bar" aria-label="Filter favorite decks">
        <label className="search-filter">Search favorites<input type="search" placeholder="Deck name or strategy" value={filters.search} onChange={event => changeFilters({ ...filters, search: event.target.value })} /></label>
        <label>Commander color identity<select value={filters.color} onChange={event => changeFilters({ ...filters, color: event.target.value })}>
          <option value="">All identities</option>{COLORS.map(color => <option key={color} value={color}>Includes {COLOR_NAMES[color]}</option>)}<option value="C">Colorless</option><option value="unknown">Unavailable</option>
        </select></label>
        <label>Sync status<select value={filters.status} onChange={event => changeFilters({ ...filters, status: event.target.value })}>
          <option value="">All statuses</option>{SYNC_STATUSES.map(status => <option key={status}>{status}</option>)}
        </select></label>
        {(filters.search || filters.color || filters.status) && <button type="button" className="button-secondary button-small" onClick={() => changeFilters({ search: '', color: '', status: '' })}>Reset filters</button>}
        <a className="button button-secondary export-button" href={`/api/export?${csv}`}>Export CSV <span aria-hidden="true">↓</span></a>
      </section>
      <Devotion rows={rows} />
      <section className="panel comparison-panel" id="comparison" aria-labelledby="comparison-title">
        <div className="section-heading comparison-heading">
          <div><h2 id="comparison-title">Favorite decks <span className="count-badge" aria-live="polite">{rows.length} / {data.rows.length}</span></h2><p className="small muted">Scroll or sort columns · Select 2–4 decks to compare</p></div>
          <div className="table-actions">
            {selected.length > 0 && <a href="#selected-comparison" className="button button-secondary button-small">Compare {selected.length}/4 ↓</a>}
            <details className="column-picker"><summary className="button button-secondary button-small">More columns</summary><fieldset>
              <legend className="sr-only">Optional table columns</legend>
              {optionalColumns.map(({ id, label }) => <label className="checkbox-label" key={id}><input type="checkbox" checked={extraColumns.includes(id)} onChange={event => {
                if (!event.target.checked) setSorting(current => current.filter(sort => sort.id !== id));
                setExtraColumns(current => event.target.checked ? [...current, id] : current.filter(value => value !== id));
              }} />{label}</label>)}
            </fieldset></details>
          </div>
        </div>
        {rows.length ? <div className="table-scroll" role="region" aria-label="Scrollable favorite deck comparison" tabIndex={0}>
          <table className="comparison-table">
            <caption className="sr-only">Favorite deck metrics. Activate a column heading to sort. Activate a role score or count to see its contributors.</caption>
            <colgroup><col className="deck-col" /></colgroup>
            {grouped.map(({ group, span }) => <colgroup key={group} span={span} />)}
            <thead>
              <tr className="group-row"><th className="sticky-name" scope="col">Deck Info</th>{grouped.map(({ group, span }) => <th key={group} scope="colgroup" className="group-start" colSpan={span}>{group === 'Deck Info' ? 'Snapshot metrics' : group}</th>)}</tr>
              <tr className="column-row">{columns.map((column, index) => {
                const header = table.getColumn(column.id);
                const direction = header?.getIsSorted();
                const label = shortLabels[column.id] ?? column.label;
                const title = isScoredRole(column.id)
                  ? `${column.label} per copy: ${data.settings.scoringRules[column.id].map(({ tag, weight }) => `${tag} = ${weight}`).join(' · ') || 'no rules'}`
                  : column.label;
                return <th key={column.id} scope="col" className={`${column.id === 'name' ? 'sticky-name' : ''} ${column.numeric ? 'numeric' : ''} ${index === 1 || index > 0 && column.group !== columns[index - 1].group ? 'group-start' : ''}`} aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined}><button type="button" title={title} aria-label={`Sort by ${column.label}`} onClick={header?.getToggleSortingHandler()}>{label}<span className="sort-mark" aria-hidden="true">{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span></button></th>;
              })}</tr>
            </thead>
            <tbody>{sortedRows.map(({ original: row }) => {
              const checked = resolvedSelectedIds.has(row.id);
              return <tr key={row.id} data-selected={checked || undefined}>
                <th className="sticky-name" scope="row"><div className="deck-key"><input type="checkbox" checked={checked} disabled={!checked && selected.length >= 4} aria-label={`Compare ${row.values.name}`} onChange={() => toggleSelection(row.id)} /><Link prefetch={false} className="deck-name" href={`/decks/${row.id}`} title={String(row.values.name)}>{row.values.name}</Link></div></th>
                {metrics.map((column, index) => {
                  const stats = column.group === 'Moxfield Tags' ? benchmark.metrics[column.id] : undefined;
                  const tone = stats && typeof row.values[column.id] === 'number' ? `heat-${heatBand(row.values[column.id], stats)}` : '';
                  return <td className={`${tone} ${column.numeric ? 'numeric' : ''} ${index === 0 || column.group !== columns[index].group ? 'group-start' : ''}`} key={column.id}><DeckMetric row={row} column={column} /></td>;
                })}
              </tr>;
            })}</tbody>
            <tfoot><tr><th scope="row" className="sticky-name"><span>Known totals</span><small>Mean for MV columns</small></th>{metrics.map(column => <td key={column.id} className={column.numeric ? 'numeric' : ''}>
              {summary[column.id] == null ? <Missing /> : displayValue(column.id, summary[column.id])}
              {column.id === 'price' && <small>{priceCoverage.partial ? 'Partial · ' : ''}{priceCoverage.pricedDecks}/{priceCoverage.totalDecks} decks priced</small>}
              {(column.id === 'mvWithLands' || column.id === 'mvWithoutLands') && <small>{manaCoverage[column.id]}/{rows.length} decks known</small>}
            </td>)}</tr></tfoot>
          </table>
        </div> : <div className="empty-state">
          <h3>{data.rows.length ? 'No favorites match these filters.' : 'No favorites yet.'}</h3>
          <p>{data.rows.length ? 'Change your search or clear filters to see more decks.' : discovery ? `Copy owned deck URLs from ${PROFILE}’s Moxfield Favorites. Tracked decks are not favorites until you choose them.` : 'No saved Favorites are available in this demo.'}</p>
          {discovery && !data.rows.length && <button type="button" aria-haspopup="dialog" onClick={() => setView('add')}>Paste Favorites URLs</button>}
        </div>}
        {rows.length > 0 && <RoleLegend roles={roles} metrics={benchmark.metrics} sample={benchmark.sample} />}
        {rows.length > 0 && <div className="table-notes" aria-label="Price and mana value coverage">
          <p><strong>Combined deck price{priceCoverage.partial ? ' · partial' : ''}:</strong> {priceCoverage.pricedCopies} of {priceCoverage.totalCopies ?? 'unknown'} primary copies priced across {priceCoverage.pricedDecks} of {priceCoverage.totalDecks} matching Favorites. Shared cards are counted in each deck; this is not collection value.</p>
          <p>Mana value means use all matching Favorites with complete values, not just selected decks: {manaCoverage.mvWithoutLands}/{rows.length} without lands · {manaCoverage.mvWithLands}/{rows.length} with lands. Each deck’s average is quantity-weighted; unavailable decks are omitted.</p>
        </div>}
      </section>
      {selected.length > 0 && <SelectedComparison selected={selected} roles={roles} benchmark={benchmark} clear={() => setSelectedIds([])} />}
      <aside className="metric-method" aria-label="Metric methods"><strong>How the numbers work</strong><p>Primary deck only: a complete decklist or main plus commander. Colored components of hybrid and Phyrexian pips count once each; {'{C}'} counts separately. All saved faces count, weighted by copies. Types can overlap. Rank, Total, Uniqueness and sheet C/X/P are unavailable without verified definitions.</p></aside>
    </main>
    {view && discovery && <ManagementDrawer data={{ ...data, discovery }} view={view} onView={setView} onClose={() => setView(null)} notice={notice} error={error} />}
  </>;
}
