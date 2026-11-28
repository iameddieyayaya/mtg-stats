import { displayValue, type ComparisonModel } from './analytics';

function csvCell(value: string) {
  const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function partialPrice(value: string, coverage: { pricedCopies: number; totalCopies: number | null; partial: boolean }) {
  return coverage.partial ? `${value} (partial; ${coverage.pricedCopies}/${coverage.totalCopies ?? 'unknown'} copies priced)` : value;
}

export function comparisonCsv({ rows, columns, summary, priceCoverage }: ComparisonModel) {
  const header = columns.map(column => csvCell(column.label)).join(',');
  const body = rows.map(row => columns.map(({ id }) => {
    const value = displayValue(id, row.values[id]);
    return csvCell(id === 'price' ? partialPrice(value, row.pricing) : value);
  }).join(','));
  const footer = columns.map(({ id }) => {
    const value = displayValue(id, summary[id]);
    if (id === 'price' && summary.price !== null) return csvCell(partialPrice(value, priceCoverage));
    if (id === 'name' && columns.some(column => column.id === 'price')) return csvCell('Known totals / MV means (combined deck price, not collection value)');
    return csvCell(value);
  }).join(',');
  return `${[header, ...body, footer].join('\r\n')}\r\n`;
}
