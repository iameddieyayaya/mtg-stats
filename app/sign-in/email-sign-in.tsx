'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type FormEvent } from 'react';
import { authClient } from '../../lib/account-auth-client';
import styles from '../secondary.module.css';

export type EmailMode = 'signin' | 'signup' | 'forgot' | 'verify' | 'reset';

const requestMessages = {
  signup: 'If this address can be registered, a verification email will arrive shortly. Check your inbox before signing in. If you already have an account, sign in or request a password reset.',
  forgot: 'If this address has an account, a password reset email will arrive shortly.',
  verify: 'If this address needs verification, a verification email will arrive shortly.',
};
const labels: Record<EmailMode, string> = {
  signin: 'Sign in with email',
  signup: 'Create account',
  forgot: 'Send reset link',
  verify: 'Resend verification email',
  reset: 'Set new password',
};

export function EmailSignIn({ mode, token, notice, verificationFailed }: {
  mode: EmailMode;
  token: string;
  notice: string;
  verificationFailed: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [status, setStatus] = useState(notice);
  const [error, setError] = useState(verificationFailed
    ? 'This verification link could not be used. Request a new verification email.' : '');
  const [invalidLink, setInvalidLink] = useState(mode === 'reset' && !token);
  const newPassword = mode === 'signup' || mode === 'reset';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const name = String(form.get('name') ?? '').trim();
    setError('');
    setStatus('');
    start(async () => {
      try {
        const result = mode === 'signin'
          ? await authClient.signIn.email({ email, password })
          : mode === 'signup'
            ? await authClient.signUp.email({ name, email, password, callbackURL: '/sign-in?verified=1' })
            : mode === 'forgot'
              ? await authClient.requestPasswordReset({ email, redirectTo: '/sign-in?mode=reset' })
              : mode === 'verify'
                ? await authClient.sendVerificationEmail({ email, callbackURL: '/sign-in?verified=1' })
                : await authClient.resetPassword({ newPassword: password, token });
        if (result.error?.status === 429) {
          setError('Too many attempts. Please wait before trying again.');
          return;
        }
        if (mode === 'signin') {
          if (result.error) {
            setError('Unable to sign in. Check your email and password, verify your email, or try again.');
          } else {
            window.location.assign('/dashboard');
          }
        } else if (mode === 'reset') {
          if (result.error) {
            if (result.error.code === 'INVALID_TOKEN') {
              setInvalidLink(true);
              router.replace('/sign-in?mode=reset&error=INVALID_TOKEN');
            } else {
              setError('Unable to reset your password. Try again or request a new reset link.');
            }
          } else {
            setStatus('Password reset. Sign in with your new password.');
            router.replace('/sign-in?reset=1');
          }
        } else {
          if (result.error && result.error.status >= 500) setError('Unable to complete this request. Please try again.');
          else setStatus(requestMessages[mode]);
        }
      } catch {
        setError('Unable to complete this request. Please try again.');
      }
    });
  }

  return <>
    {status ? <p role="status" className={styles.callout}>{status}</p> : null}
    {error ? <p role="alert" className={styles.error}>{error}</p> : null}
    {invalidLink ? <p role="alert" className={styles.error}>
      This reset link is invalid or has expired. <Link href="/sign-in?mode=forgot">Request a new reset link</Link>.
    </p> : <form method="post" className={styles.form} onSubmit={submit} aria-label={labels[mode]}>
      {mode === 'signup' ? <label htmlFor="account-name">Name
        <input id="account-name" name="name" autoComplete="name" required maxLength={200} />
      </label> : null}
      {mode !== 'reset' ? <label htmlFor="account-email">Email
        <input id="account-email" name="email" type="email" autoComplete="email" required />
      </label> : null}
      {mode === 'signin' || newPassword ? <label htmlFor="account-password">{mode === 'reset' ? 'New password' : 'Password'}
        <input id="account-password" name="password" type="password" autoComplete={newPassword ? 'new-password' : 'current-password'}
          required minLength={newPassword ? 15 : undefined} maxLength={128} aria-describedby={newPassword ? 'password-guidance' : undefined} />
      </label> : null}
      {newPassword ? <p id="password-guidance">Use 15–128 characters. A long, unique passphrase is recommended.</p> : null}
      <button type="submit" className={styles.primary} disabled={pending}>{pending ? 'Please wait…' : labels[mode]}</button>
    </form>}
    <nav className={styles.nav} aria-label="Email account options">
      {mode !== 'signin' ? <Link href="/sign-in">Back to sign in</Link> : null}
      {mode === 'signin' ? <Link href="/sign-in?mode=signup">Create account</Link> : null}
      {mode !== 'forgot' && mode !== 'reset' ? <Link href="/sign-in?mode=forgot">Forgot password?</Link> : null}
      {mode !== 'verify' && mode !== 'reset' ? <Link href="/sign-in?mode=verify">Resend verification email</Link> : null}
      {mode === 'reset' && !invalidLink ? <Link href="/sign-in?mode=forgot">Request a new reset link</Link> : null}
    </nav>
  </>;
}
