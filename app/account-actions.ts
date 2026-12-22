'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { accountSession } from '../lib/account-auth';
import { importAccountExport, parseAccountProfile } from '../lib/account-intake';
import { connectAccountProfile, getAccountWorkspace } from '../lib/account-store';
import { field } from '../lib/export-form';
import { runScheduledAccountSync, startAccountSync as startSync } from '../lib/account-sync';
import { runAnalyzerTick } from '../lib/analyzer-worker';

async function requireAccount() {
  const session = await accountSession(await headers());
  if (!session) redirect('/sign-in');
  return session.user.id;
}

function connectError(error: string, target = ''): never {
  redirect(`/connect?${new URLSearchParams({ error })}${target}`);
}

function profileFrom(form: FormData) {
  try { return parseAccountProfile(field(form, 'profile')); }
  catch (error) { connectError(error instanceof Error ? error.message : 'Invalid profile.'); }
}

function kickSync(userId: string) {
  // The row is already durable. An interrupted foreground kick is safe; scheduled
  // workers take over from the saved cursor without a browser session.
  after(async () => {
    try { await runScheduledAccountSync(userId); }
    catch { console.error('Account sync tick failed; the saved run remains queued.'); }
    await runAnalyzerTick();
  });
}

export async function connectProfile(form: FormData) {
  const userId = await requireAccount();
  await connectAccountProfile(userId, profileFrom(form));
  kickSync(userId);
  redirect('/dashboard');
}

export async function queueAccountSync(): Promise<string | null> {
  const userId = await requireAccount();
  const result = await startSync(userId);
  if (result.status === 'running') kickSync(userId);
  revalidatePath('/dashboard');
  return result.status === 'limited' ? 'Sync is cooling down. Automatic sync will retry when it can.' :
    result.status === 'unavailable' ? 'Connect a Moxfield profile before refreshing.' : null;
}

export async function importExport(form: FormData) {
  const userId = await requireAccount();
  if (!await getAccountWorkspace(userId)) await connectAccountProfile(userId, profileFrom(form));
  const error = await importAccountExport(userId, form);
  if (error) connectError(error, '#import-deck');
  kickSync(userId);
  revalidatePath('/dashboard');
  redirect('/dashboard?notice=Export+saved.');
}
