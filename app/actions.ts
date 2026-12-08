'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { login, loginMode, logout, sessionRole } from '@/lib/auth';
import { parseOwnerExport } from '@/lib/owner-export';
import { enrichCardMetadata } from '@/lib/card-metadata';
import { saveScoringForm } from '@/lib/scoring-rules';
import { favoriteDiscoveredDeck, importFavorites, isDeckId, parseDeckUrl, removeDeck, saveImport, saveMappings, saveProfile, saveSchedule, saveStrategy, setFavorite, setPaused, trackDeck } from '@/lib/store';
import { runSync, type SyncResult } from '@/lib/sync';
import { OTHER_TAG_COLUMNS, PRICE_MARKET_COOKIE, deckUrl, priceMarketOf, type Mappings } from '@/lib/types';

export async function setPriceMarket(value: string) {
  (await cookies()).set(PRICE_MARKET_COOKIE, priceMarketOf(value), {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 60 * 60 * 24 * 365,
  });
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function feedback(path: string, kind: 'notice' | 'error', text: string): never {
  redirect(`${path}?${new URLSearchParams({ [kind]: text })}`);
}

function syncFeedback(result: SyncResult, discovery = false) {
  if (result.status === 'busy') return { error: true, text: 'Another refresh is running. Try again when it finishes.' };
  if (result.status === 'disabled') return { error: true, text: 'No approved source is configured. You can still import a Moxfield export from a deck’s detail page.' };
  if (result.status === 'limited') return { error: true, text: `Source rate limit reached. ${result.refreshed} refreshed; remaining requests will wait for the upstream retry window.` };
  if (result.status === 'not-favorite') return { error: true, text: 'Only tracked favorites can be refreshed.' };
  if (result.status === 'favorites-unavailable') return { error: true, text: 'Moxfield Favorites could not be verified. Your saved Favorites and snapshots were kept.' };
  if (result.status === 'idle') return { error: false, text: 'No decks are eligible for refresh.' };
  if (discovery) return result.discovered ? { error: false, text: 'Profile listings refreshed.' } : { error: true, text: 'Profile listings could not be refreshed. The last available listings are retained.' };
  const membership = result.favorites ? ` · ${result.favorites.added} added to Favorites · ${result.favorites.removed} removed from Favorites` : '';
  return { error: result.failed > 0, text: `${result.refreshed} refreshed · ${result.failed} failed${membership}${result.failed ? '. Previous successful snapshots were kept.' : '.'}` };
}

export async function mutate(form: FormData): Promise<void> {
  const op = field(form, 'op');
  if (op === 'login') {
    const key = field(form, 'key');
    if (key.length > 512 || !await login(key)) {
      if (loginMode() === 'demo') feedback('/', 'error', 'Invalid demo password.');
      redirect(`/?${new URLSearchParams({ signIn: '1', error: 'Invalid owner password.' })}`);
    }
    redirect('/');
  }
  if (op === 'logout') {
    await logout();
    redirect('/');
  }
  if (await sessionRole() !== 'owner') redirect('/');

  const id = field(form, 'id');
  const detail = op === 'strategy' || op === 'import' || (op === 'refresh' && field(form, 'detail') === 'yes');
  const path = detail && isDeckId(id) ? `/decks/${id}` : '/';
  let message: string;
  let error = false;
  switch (op) {
    case 'profile': {
      let changed: boolean;
      try { changed = await saveProfile(field(form, 'profile')); }
      catch (cause) { feedback(path, 'error', cause instanceof Error ? cause.message : 'Invalid profile.'); }
      message = changed ? 'Connected profile saved. Cached listings cleared; your tracked decks are unchanged.' : 'This profile is already connected.';
      break;
    }
    case 'add': {
      let trackedId: string;
      try { trackedId = parseDeckUrl(field(form, 'url')); }
      catch (cause) { feedback(path, 'error', cause instanceof Error ? cause.message : 'Invalid URL.'); }
      const { added } = await trackDeck(deckUrl(trackedId));
      if (!added) feedback(path, 'notice', 'This deck is already tracked. Use Manage favorites to change its favorite status.');
      message = 'Favorite added. Open its detail page to import a Moxfield export, or refresh it using an approved source.';
      break;
    }
    case 'import-favorites': {
      let result;
      try { result = await importFavorites(field(form, 'urls')); }
      catch (cause) { feedback(path, 'error', cause instanceof Error ? cause.message : 'Invalid Favorites links.'); }
      message = `${result.changed} favorited · ${result.requested - result.changed} already favorites.`;
      break;
    }
    case 'favorite-discovered': {
      if (!isDeckId(id) || !await favoriteDiscoveredDeck(id)) feedback(path, 'error', 'Choose a deck from the Philthy_Mofo listing. Reload if the listing changed.');
      message = 'Deck favorited.';
      break;
    }
    case 'favorite':
    case 'unfavorite': {
      if (!isDeckId(id)) feedback(path, 'error', 'Invalid deck ID.');
      if (!await setFavorite(id, op === 'favorite')) feedback(path, 'error', 'This deck is no longer tracked.');
      message = op === 'favorite' ? 'Deck favorited.' : 'Favorite removed. Its saved snapshot and tracking settings were kept.';
      break;
    }
    case 'remove':
    case 'pause':
    case 'resume': {
      if (!isDeckId(id)) feedback(path, 'error', 'Invalid deck ID.');
      const changed = op === 'remove' ? await removeDeck(id) : await setPaused(id, op === 'pause');
      if (!changed) feedback(path, 'error', 'This deck is no longer tracked.');
      message = op === 'remove' ? 'Deck removed from tracking.' : op === 'pause' ? 'Scheduled refresh paused for this deck.' : 'Scheduled refresh resumed for this deck.';
      break;
    }
    case 'refresh':
    case 'sync':
    case 'discover': {
      if (op === 'refresh' && !isDeckId(id)) feedback(path, 'error', 'Invalid deck ID.');
      const status = syncFeedback(await runSync(op === 'sync' ? 'all' : op === 'refresh' ? 'deck' : 'discover', id), op === 'discover');
      message = status.text;
      error = status.error;
      break;
    }
    case 'schedule': {
      const raw = field(form, 'intervalMinutes');
      const interval = Number(raw);
      if (!/^\d{1,5}$/.test(raw) || interval < 1 || interval > 10080) feedback(path, 'error', 'Choose a refresh interval from 1 to 10,080 minutes.');
      await saveSchedule(field(form, 'scheduled') === 'on', interval);
      message = 'Refresh schedule saved.';
      break;
    }
    case 'mappings': {
      const mappings = {} as Pick<Mappings, (typeof OTHER_TAG_COLUMNS)[number]>;
      for (const tag of OTHER_TAG_COLUMNS) {
        const labels = [...new Set(field(form, `tag:${tag}`).split(/\r?\n/).map(label => label.trim()).filter(Boolean))];
        if (labels.length > 30 || labels.some(label => label.length > 100)) feedback(path, 'error', 'Use at most 30 labels per column, with 100 characters per label.');
        mappings[tag] = labels;
      }
      await saveMappings(mappings);
      message = 'Tag mappings saved.';
      break;
    }
    case 'scoring-rules': {
      const invalid = await saveScoringForm(form);
      if (invalid) feedback(path, 'error', invalid);
      revalidatePath('/decks/[id]', 'page');
      message = 'Scoring rules saved. Scores and counts were recalculated from saved snapshots.';
      break;
    }
    case 'strategy': {
      if (!isDeckId(id)) feedback(path, 'error', 'Invalid deck ID.');
      const strategy = field(form, 'strategy').trim();
      if (strategy.length > 160) feedback(path, 'error', 'Strategy must be 160 characters or less.');
      if (!await saveStrategy(id, strategy || null)) feedback(path, 'error', 'This deck is no longer tracked.');
      message = 'Strategy saved.';
      break;
    }
    case 'import': {
      if (!isDeckId(id)) feedback(path, 'error', 'Invalid deck ID.');
      const mode = field(form, 'mode');
      if (mode !== 'public' && mode !== 'owner') feedback(path, 'error', 'Select an export format.');
      const rawScope = field(form, 'scope');
      const attested = mode === 'owner' && field(form, 'tagAttested') === 'on';
      const tagScope = attested ? (rawScope === 'deck' || rawScope === 'global' || rawScope === 'mixed' ? rawScope : 'unknown') : null;
      let snapshot;
      try { snapshot = parseOwnerExport({ name: field(form, 'name'), text: field(form, 'exportText'), mode, tagScope }); }
      catch (cause) { feedback(path, 'error', cause instanceof Error ? cause.message : 'Invalid export.'); }
      if (!await saveImport(id, await enrichCardMetadata(snapshot))) feedback(path, 'error', 'This deck is no longer tracked.');
      message = 'Export saved. It replaces the previous text export, not the approved feed snapshot.';
      break;
    }
    default: feedback(path, 'error', 'Unknown action.');
  }
  revalidatePath('/');
  if (path !== '/') revalidatePath(path);
  feedback(path, error ? 'error' : 'notice', message);
}
