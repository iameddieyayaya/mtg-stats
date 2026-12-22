import { betterAuth } from 'better-auth';
import { after } from 'next/server';
import { db } from './store';

function canonicalOrigin(value: string | undefined) {
  if (!value) return null;
  const url = URL.parse(value);
  if (!url || ![url.origin, `${url.origin}/`].includes(value)) return null;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopback && process.env.NODE_ENV !== 'production')
    ? url.origin : null;
}

function emailSender(key: string, from: string, scheduleEmail: (send: () => Promise<void>) => void) {
  return (to: string, subject: string, text: string) => {
    // Delay provider I/O until after the HTTP response. Delivery time and failures must
    // not distinguish a real account from an unknown address.
    scheduleEmail(async () => {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to: [to], subject, text }),
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) console.error('Account email delivery failed: HTTP %s.', response.status);
      } catch {
        // Never log the recipient, link, auth token, or provider response.
        console.error('Account email delivery failed: network or timeout.');
      }
    });
  };
}

export function configureAuth(scheduleEmail: (send: () => Promise<void>) => void = after) {
  const { DATABASE_URL, BETTER_AUTH_URL, BETTER_AUTH_SECRET, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, RESEND_API_KEY, AUTH_EMAIL_FROM } = process.env;
  const baseURL = canonicalOrigin(BETTER_AUTH_URL);
  const databaseURL = DATABASE_URL && URL.parse(DATABASE_URL);
  if (!databaseURL || !['postgres:', 'postgresql:'].includes(databaseURL.protocol) || !databaseURL.hostname || !baseURL ||
      !BETTER_AUTH_SECRET || BETTER_AUTH_SECRET.trim().length < 32) return null;

  const google = GOOGLE_CLIENT_ID?.trim() && GOOGLE_CLIENT_SECRET?.trim()
    ? { clientId: GOOGLE_CLIENT_ID.trim(), clientSecret: GOOGLE_CLIENT_SECRET.trim(), includeGrantedScopes: false }
    : undefined;
  const apiKey = RESEND_API_KEY?.trim();
  const from = AUTH_EMAIL_FROM?.trim();
  const sendEmail = apiKey && from ? emailSender(apiKey, from, scheduleEmail) : undefined;
  if (!google && !sendEmail) return null;

  return betterAuth({
    baseURL,
    secret: BETTER_AUTH_SECRET,
    database: db(),
    socialProviders: google ? { google } : {},
    emailAndPassword: sendEmail ? {
      enabled: true,
      minPasswordLength: 15,
      maxPasswordLength: 128,
      requireEmailVerification: true,
      resetPasswordTokenExpiresIn: 30 * 60,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url }) {
        sendEmail(user.email, 'Reset your Deck Ledger password',
          `Set a new Deck Ledger password using this link, which expires in 30 minutes:\n\n${url}\n\nIf you didn't request a password reset, ignore this email.`);
      },
    } : { enabled: false },
    emailVerification: sendEmail ? {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60,
      async sendVerificationEmail({ user, url }) {
        sendEmail(user.email, 'Verify your Deck Ledger email',
          `If you created a Deck Ledger account, verify your email using this link, which expires in one hour:\n\n${url}\n\nIf you didn't create an account, ignore this email.`);
      },
    } : undefined,
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
    rateLimit: {
      enabled: true, storage: 'database',
      customRules: sendEmail ? {
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-up/email': { window: 60, max: 5 },
        '/send-verification-email': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 5 },
        '/reset-password': { window: 60, max: 10 },
      } : undefined,
    },
  });
}

export const auth = configureAuth();
export const authMethods = {
  email: Boolean(auth?.options.emailAndPassword?.enabled),
  google: Boolean(auth?.options.socialProviders && 'google' in auth.options.socialProviders),
};

export async function accountSession(headers: Headers) {
  return (await auth?.api.getSession({ headers })) ?? null;
}
