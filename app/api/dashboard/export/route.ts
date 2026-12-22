import type { NextRequest } from 'next/server';
import { accountSession } from '@/lib/account-auth';
import { getAccountWorkspace, listAccountDecks } from '@/lib/account-store';
import { favoriteExportResponse } from '@/lib/favorite-export';
import { DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES } from '@/lib/types';

export async function GET(request: NextRequest) {
  const session = await accountSession(request.headers);
  if (!session) return new Response('Unauthorized', { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
  const workspace = await getAccountWorkspace(session.user.id);
  if (!workspace) return new Response('Connect a Moxfield profile first.', { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
  const scope = request.nextUrl.searchParams.get('scope') === 'all' ? 'all' : 'favorites';
  const decks = await listAccountDecks(session.user.id, workspace.profile, scope);
  return favoriteExportResponse(request, decks, { mappings: DEFAULT_MAPPINGS, scoringRules: DEFAULT_SCORING_RULES }, scope);
}
