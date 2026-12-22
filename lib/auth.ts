import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';

const SESSION = 'mtg_owner';
const SESSION_SECONDS = 12 * 60 * 60;

function configuredSecret(name: 'OWNER_KEY' | 'SYNC_CRON_KEY' | 'CRON_SECRET') {
  const value = process.env[name];
  return value && value.length >= 32 ? value : null;
}

function equal(left: string, right: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

function signature(expires: string, key: string, mode: 'owner' | 'demo') {
  return createHmac('sha256', key).update(`deck-ledger-${mode}-v1:${expires}`).digest('hex');
}

export function loginConfigured() {
  return Boolean(configuredSecret('OWNER_KEY'));
}

export function loginMode() {
  return process.env.DEMO_OWNER_PASSWORD ? 'demo' : 'owner';
}

export async function login(password: string) {
  const signingKey = configuredSecret('OWNER_KEY');
  const mode = loginMode();
  const expected = mode === 'demo' ? process.env.DEMO_OWNER_PASSWORD : (process.env.OWNER_PASSWORD || signingKey);
  if (!signingKey || !expected || !equal(password, expected)) return false;
  const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  (await cookies()).set(SESSION, `${expires}.${signature(expires, signingKey, mode)}`, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: SESSION_SECONDS, path: '/',
  });
  return true;
}

export async function logout() {
  (await cookies()).delete(SESSION);
}

export async function sessionRole(request?: NextRequest) {
  const mode = loginMode();
  const key = configuredSecret('OWNER_KEY');
  const token = (request?.cookies ?? await cookies()).get(SESSION)?.value;
  if (!key || !token || !/^\d{1,12}\.[0-9a-f]{64}$/.test(token)) return null;
  const [expires, mac] = token.split('.');
  return Number(expires) > Date.now() / 1000 && equal(mac, signature(expires, key, mode)) ? mode : null;
}

export function isScheduler(authorization: string | null) {
  if (!authorization?.startsWith('Bearer ')) return false;
  const token = authorization.slice(7);
  const vercelKey = configuredSecret('CRON_SECRET');
  if (vercelKey && equal(token, vercelKey)) return true;
  const hostKey = configuredSecret('SYNC_CRON_KEY');
  return hostKey !== null && equal(token, hostKey);
}

export function isCronScheduler(authorization: string | null) {
  const key = configuredSecret('CRON_SECRET');
  return Boolean(key && authorization?.startsWith('Bearer ') && equal(authorization.slice(7), key));
}
