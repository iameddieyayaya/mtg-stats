import type { NextRequest } from 'next/server';
import { favoriteExportResponse } from '@/lib/favorite-export';
import { loginMode, sessionRole } from '@/lib/auth';
import { DEMO_DECKS, DEMO_SETTINGS } from '@/lib/demo-fixtures';
import { getSettings, listTracked } from '@/lib/store';

export async function GET(request: NextRequest) {
  const role = await sessionRole(request);
  if (loginMode() === 'demo' && !role) return new Response('Unauthorized', { status: 401 });
  if (role !== 'owner') return favoriteExportResponse(request, DEMO_DECKS, DEMO_SETTINGS);
  const [decks, { settings }] = await Promise.all([listTracked(), getSettings()]);
  return favoriteExportResponse(request, decks, settings);
}
