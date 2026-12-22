import { claimAccountImport, getAccountWorkspace, saveAccountImport } from './account-store';
import { enrichCardMetadata } from './card-metadata';
import { field, parseExportForm } from './export-form';
import { parseDeckUrl, parseProfile } from './store';

export function parseAccountProfile(value: string) {
  if (value.length > 512) throw new Error('Use a username or profile URL of at most 512 characters.');
  const input = value.trim();
  if (/^https?:\/\//i.test(input)) {
    const url = URL.parse(input);
    if (!url || url.username || url.password || url.port) throw new Error('Use a Moxfield profile URL without credentials or a custom port.');
  }
  return parseProfile(input).toLowerCase();
}

export async function importAccountExport(userId: string, form: FormData): Promise<string | null> {
  const workspace = await getAccountWorkspace(userId);
  if (!workspace) return 'Connect a Moxfield profile first.';
  let id, snapshot;
  try {
    id = parseDeckUrl(field(form, 'deckUrl'));
    snapshot = parseExportForm(form, { name: 200, text: 200_000, rows: 1_000 });
  } catch (cause) {
    return cause instanceof Error ? cause.message : 'Invalid export.';
  }
  const token = await claimAccountImport(userId, workspace.profile);
  if (!token) return 'Wait 10 seconds before importing again. If you changed profiles, reopen the import form.';
  const enriched = await enrichCardMetadata(snapshot, { maxLookups: 300 });
  return await saveAccountImport(userId, workspace.profile, token, id, enriched) ? null
    : 'The profile changed or a newer export was accepted. Reopen the import form to try again.';
}
