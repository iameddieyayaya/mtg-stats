import { parseOwnerExport } from './owner-export';

export function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

export function parseExportForm(form: FormData, limits?: { name: number; text: number; rows: number }) {
  const mode = field(form, 'mode');
  if (mode !== 'public' && mode !== 'owner') throw new Error('Select an export format.');
  const rawScope = field(form, 'scope');
  const attested = mode === 'owner' && field(form, 'tagAttested') === 'on';
  const tagScope = attested ? (rawScope === 'deck' || rawScope === 'global' || rawScope === 'mixed' ? rawScope : 'unknown') : null;
  const name = field(form, 'name');
  const text = field(form, 'exportText');
  if (limits && name.trim().length > limits.name) throw new Error(`Use a deck name of at most ${limits.name} characters.`);
  if (limits && text.length > limits.text) throw new Error(`The export exceeds ${limits.text.toLocaleString('en-US')} characters.`);
  const snapshot = parseOwnerExport({ name, text, mode, tagScope });
  if (limits && snapshot.cards.length > limits.rows) throw new Error(`Import at most ${limits.rows.toLocaleString('en-US')} distinct card rows.`);
  if (field(form, 'commanderFormat') === 'on') snapshot.format = 'commander';
  return snapshot;
}
