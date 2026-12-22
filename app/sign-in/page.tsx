import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { accountSession, auth, authMethods } from '../../lib/account-auth';
import styles from '../secondary.module.css';
import { EmailSignIn, type EmailMode } from './email-sign-in';
import { GoogleSignIn } from './google-sign-in';

export const metadata: Metadata = { referrer: 'no-referrer' };

const headings: Record<EmailMode, string> = {
  signin: 'Sign in',
  signup: 'Create account',
  forgot: 'Forgot password',
  verify: 'Resend verification email',
  reset: 'Reset password',
};

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const mode: EmailMode = authMethods.email
    && (query.mode === 'signup' || query.mode === 'forgot' || query.mode === 'verify' || query.mode === 'reset')
    ? query.mode : 'signin';
  const token = typeof query.token === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(query.token) ? query.token : '';
  const resetLink = mode === 'reset' && !!token && !query.error;
  if (!resetLink && auth && await accountSession(await headers())) redirect('/dashboard');
  const verificationFailed = mode === 'signin' && typeof query.error === 'string' && query.error !== 'oauth';
  const notice = query.reset === '1' ? 'Password reset. Sign in with your new password.'
    : query.verified === '1' ? 'Email verified. You can now sign in.' : '';
  return <main className={styles.login}>
    <div className={styles.eyebrow}>DECK LEDGER</div>
    <h1>{headings[mode]}</h1>
    {authMethods.email ? <EmailSignIn key={`${mode}:${resetLink}:${notice}:${verificationFailed}`}
      mode={mode} token={resetLink ? token : ''} notice={notice} verificationFailed={verificationFailed} /> : null}
    {authMethods.google ? <GoogleSignIn callbackFailed={query.error === 'oauth'} /> : null}
    {!authMethods.email && !authMethods.google ? <p>Account sign-in is not configured</p> : null}
    <nav className={styles.nav}><Link href="/">Home</Link><Link href="/tagging-guide">Tagging guide</Link></nav>
  </main>;
}
