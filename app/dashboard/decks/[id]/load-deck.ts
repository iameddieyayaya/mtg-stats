import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { accountSession } from '@/lib/account-auth';
import { getAccountDeck, getAccountWorkspace } from '@/lib/account-store';
import { isDeckId } from '@/lib/store';
import type { AnalyzerScope } from '@/lib/analyzer-types';
import type { TrackedDeck } from '@/lib/types';

export async function loadAccountDeck(params: Promise<{ id: string }>): Promise<{ deck: TrackedDeck; scope: Extract<AnalyzerScope, { kind: 'account' }> }> {
  const session = await accountSession(await headers());
  if (!session) redirect('/sign-in');
  const { id } = await params;
  if (!isDeckId(id)) notFound();
  const workspace = await getAccountWorkspace(session.user.id);
  if (!workspace) notFound();
  const deck = await getAccountDeck(session.user.id, id, workspace.profile);
  if (!deck) notFound();
  return { deck, scope: { kind: 'account', userId: session.user.id, profile: workspace.profile } };
}
