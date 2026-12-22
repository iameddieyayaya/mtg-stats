'use server';

import { refresh } from 'next/cache';
import { headers } from 'next/headers';
import { accountSession } from '@/lib/account-auth';
import { getAccountDeck, getAccountWorkspace } from '@/lib/account-store';
import { sessionRole } from '@/lib/auth';
import { requestAnalyzerRefresh, setAnalyzerConsent } from '@/lib/analyzer-store';
import { isAnalyzerId, LEGACY_ANALYZER_SCOPE, type AnalyzerScope } from '@/lib/analyzer-types';
import { getTracked, isDeckId } from '@/lib/store';

export type AnalyzerActionState = { message: string; error?: boolean };

async function accountScope(): Promise<AnalyzerScope | null> {
  const session = await accountSession(await headers());
  if (!session) return null;
  const workspace = await getAccountWorkspace(session.user.id);
  return workspace ? { kind: 'account', userId: session.user.id, profile: workspace.profile } : null;
}

async function changeConsent(scope: AnalyzerScope | null, form: FormData): Promise<AnalyzerActionState> {
  if (!scope) return { message: 'Sign in as the workspace owner.', error: true };
  if (scope.kind === 'account' && form.get('profile') !== scope.profile) return { message: 'Profile changed. Reload to continue.', error: true };
  const provider = form.get('provider');
  const consent = form.get('consent');
  if (!isAnalyzerId(provider) || (consent !== 'grant' && consent !== 'revoke')) return { message: 'Invalid permission request.', error: true };
  const saved = await setAnalyzerConsent(scope, provider, consent === 'grant');
  if (!saved && consent === 'grant') return { message: 'Provider unavailable for this workspace.', error: true };
  refresh();
  return { message: consent === 'grant' ? 'Permission saved for this provider and mode only.' : 'Permission revoked; new analyses stopped.' };
}

async function queueRefresh(scope: AnalyzerScope | null, form: FormData): Promise<AnalyzerActionState> {
  if (!scope) return { message: 'Sign in as the workspace owner.', error: true };
  if (scope.kind === 'account' && form.get('profile') !== scope.profile) return { message: 'Profile changed. Reload to continue.', error: true };
  const id = form.get('deckId');
  if (id !== null) {
    if (typeof id !== 'string' || !isDeckId(id)) return { message: 'Invalid deck ID.', error: true };
    const deck = scope.kind === 'account' ? await getAccountDeck(scope.userId, id, scope.profile) : await getTracked(id);
    if (!deck || (scope.kind === 'legacy' && !deck.isFavorite)) return { message: scope.kind === 'account' ? 'Deck unavailable in this workspace.' : 'Only favorites can be refreshed.', error: true };
  }
  const count = await requestAnalyzerRefresh(scope, typeof id === 'string' ? id : undefined);
  refresh();
  return { message: count ? `Refresh queued for ${count} ${count === 1 ? 'deck' : 'decks'}. Reload later for results.` : 'Nothing queued. An eligible Commander list, provider permission, and an available worker are required.' };
}

export async function accountAnalyzerConsent(_previous: AnalyzerActionState, form: FormData): Promise<AnalyzerActionState> {
  return changeConsent(await accountScope(), form);
}
export async function legacyAnalyzerConsent(_previous: AnalyzerActionState, form: FormData): Promise<AnalyzerActionState> {
  return changeConsent(await sessionRole() === 'owner' ? LEGACY_ANALYZER_SCOPE : null, form);
}
export async function accountAnalyzerRefresh(_previous: AnalyzerActionState, form: FormData): Promise<AnalyzerActionState> {
  return queueRefresh(await accountScope(), form);
}
export async function legacyAnalyzerRefresh(_previous: AnalyzerActionState, form: FormData): Promise<AnalyzerActionState> {
  return queueRefresh(await sessionRole() === 'owner' ? LEGACY_ANALYZER_SCOPE : null, form);
}
