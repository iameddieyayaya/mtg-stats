import { notFound, redirect } from 'next/navigation';
import { loginMode, sessionRole } from '@/lib/auth';
import { demoDeck } from '@/lib/demo-fixtures';
import { getTracked, isDeckId } from '@/lib/store';
import type { TrackedDeck } from '@/lib/types';

export async function loadLegacyDeck(params: Promise<{ id: string }>): Promise<{ deck: TrackedDeck; owner: boolean }> {
  const role = await sessionRole();
  if (!role && loginMode() === 'demo') redirect('/demo');
  const { id } = await params;
  if (role === 'owner' && isDeckId(id)) {
    const deck = await getTracked(id);
    if (deck) return { deck, owner: true };
  }
  const fixture = demoDeck(id);
  if (fixture) return { deck: fixture, owner: false };
  notFound();
}
