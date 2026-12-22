'use client';

import { useState, useTransition } from 'react';
import { authClient } from '../../lib/account-auth-client';
import styles from '../secondary.module.css';

export function GoogleSignIn({ callbackFailed }: { callbackFailed: boolean }) {
  const [error, setError] = useState(callbackFailed);
  const [pending, start] = useTransition();
  return <div className={styles.form}>
    {error && <p role="alert" className={styles.error}>Sign-in failed. Try again.</p>}
    <button type="button" className={styles.primary} disabled={pending} onClick={() => start(async () => {
      setError(false);
      try {
        const result = await authClient.signIn.social({ provider: 'google', callbackURL: '/dashboard', errorCallbackURL: '/sign-in?error=oauth' });
        if (result.error || !result.data?.url) setError(true);
      } catch { setError(true); }
    })}>Continue with Google</button>
  </div>;
}
