import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { accountFixture, authOrigin } from './account-fixtures';

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = { skip: !databaseUrl && 'Set TEST_DATABASE_URL for PostgreSQL integration.' };
const email = 'credential-owner@example.test';
const password = 'local-only-original-password-42';
const replacementPassword = 'local-only-replacement-password-73';
const sender = 'Deck Ledger <accounts@example.test>';
const resendKey = 'fixture-resend-key-not-live';

type Mail = { from: string; to: string | string[]; subject: string; text: string };

async function emailFixture(t: TestContext) {
  assert.ok(databaseUrl);
  const { users } = await accountFixture(t, databaseUrl);
  process.env = { ...process.env, NODE_ENV: 'development', AUTH_EMAIL_FROM: sender, RESEND_API_KEY: resendKey };
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  const queued: (() => Promise<void>)[] = [];
  const mail: Mail[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    // Fail closed: these tests must never deliver email or contact another service.
    assert.equal(request.url, 'https://api.resend.com/emails');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('authorization'), `Bearer ${resendKey}`);
    assert.match(request.headers.get('content-type') ?? '', /application\/json/);
    const body = await request.json() as Mail;
    assert.equal(body.from, sender);
    assert.equal(typeof body.subject, 'string');
    assert.equal(typeof body.text, 'string');
    assert.ok(body.subject.length > 0);
    for (const secret of [password, replacementPassword, resendKey]) {
      assert.ok(!JSON.stringify(body).includes(secret), 'Mail must not contain passwords or transport credentials');
    }
    mail.push(body);
    return Response.json({ id: `local-mail-${mail.length}` });
  });
  // The auth singleton must load after accountFixture selects the isolated database.
  const { configureAuth } = await import('../lib/account-auth');
  const auth = configureAuth(send => queued.push(send));
  assert.ok(auth, 'Email credentials must work without Google configuration');
  assert.equal(auth.options.rateLimit?.enabled, true);
  assert.equal(auth.options.rateLimit?.storage, 'database');
  const send = (path: string, body?: Record<string, unknown>, cookie?: string, origin = authOrigin) => auth.handler(new Request(
    new URL(`/api/auth${path}`, authOrigin),
    {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  ));
  const drain = async () => {
    while (queued.length) await queued.shift()!();
  };
  const mailLink = (message: Mail, recipient: string, pathname: RegExp) => {
    assert.deepEqual(typeof message.to === 'string' ? [message.to] : message.to, [recipient]);
    const urls = message.text.match(/https?:\/\/[^\s<>"\)]+/g) ?? [];
    const url = urls.map(value => new URL(value)).find(value => pathname.test(value.pathname));
    assert.ok(url, 'Plain-text mail contains the provider-issued action URL');
    assert.equal(url.origin, authOrigin);
    return url;
  };
  return { auth, send, drain, mail, queued, mailLink, configureAuth, users };
}

function cookies(response: Response) {
  const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
  assert.ok(cookie, 'Successful sign-in issues a browser session cookie');
  return cookie;
}

test('email-only accounts require verification and preserve generic duplicate sign-up responses', integration, async t => {
  const { auth, send, drain, mail, queued, mailLink } = await emailFixture(t);
  assert.equal(auth.options.emailAndPassword?.enabled, true);
  assert.equal(auth.options.emailAndPassword?.requireEmailVerification, true);
  assert.equal(auth.options.socialProviders?.google, undefined);
  const signupBody = { name: 'Credential owner', email, password, callbackURL: `${authOrigin}/sign-in?verified=1` };
  const signup = await send('/sign-up/email', signupBody);
  assert.equal(signup.status, 200);
  const created = await signup.json();
  assert.equal(created.token, null);
  assert.equal(created.user.email, email);
  assert.equal(created.user.emailVerified, false);
  assert.equal(mail.length, 0, 'Email delivery waits for the scheduled callback');
  assert.equal(queued.length, 1);
  await drain();
  assert.equal(mail.length, 1);
  const verification = mailLink(mail[0], email, /^\/api\/auth\/verify-email$/);
  assert.ok(verification.searchParams.get('token'));

  const unverified = await send('/sign-in/email', { email, password });
  assert.equal(unverified.status, 403);
  assert.equal(unverified.headers.get('set-cookie'), null);
  assert.equal(await (await send('/get-session')).json(), null);

  const verified = await auth.handler(new Request(verification, { headers: { Origin: authOrigin } }));
  assert.equal(verified.status, 302);
  assert.equal(verified.headers.get('location'), `${authOrigin}/sign-in?verified=1`);
  const signin = await send('/sign-in/email', { email, password });
  assert.equal(signin.status, 200);
  const session = await (await send('/get-session', undefined, cookies(signin))).json();
  assert.equal(session.user.email, email);
  assert.equal(session.user.emailVerified, true);

  const duplicate = await send('/sign-up/email', signupBody);
  assert.equal(duplicate.status, signup.status);
  const repeated = await duplicate.json();
  assert.equal(repeated.token, null);
  assert.deepEqual(Object.keys(repeated).sort(), Object.keys(created).sort());
  assert.deepEqual(Object.keys(repeated.user).sort(), Object.keys(created.user).sort());
  assert.equal(repeated.user.email, email);
  assert.equal(repeated.user.emailVerified, false, 'Duplicate signup does not reveal verified account state');
  assert.notEqual(repeated.user.id, created.user.id, 'Duplicate signup must not return the real account identifier');
  assert.equal(duplicate.headers.get('set-cookie'), null);
  assert.ok(!JSON.stringify(repeated).includes(password));
  await drain();
});

test('password reset is generic, revokes the previous session and password, and consumes its token', integration, async t => {
  const { auth, send, drain, mail, queued, mailLink } = await emailFixture(t);
  const signup = await send('/sign-up/email', { name: 'Credential owner', email, password, callbackURL: `${authOrigin}/sign-in` });
  assert.equal(signup.status, 200);
  await drain();
  assert.equal(mail.length, 1);
  const verification = mailLink(mail[0], email, /^\/api\/auth\/verify-email$/);
  assert.equal((await auth.handler(new Request(verification, { headers: { Origin: authOrigin } }))).status, 302);
  const signin = await send('/sign-in/email', { email, password });
  assert.equal(signin.status, 200);
  const oldCookie = cookies(signin);
  assert.equal((await (await send('/get-session', undefined, oldCookie)).json()).user.email, email);

  const known = await send('/request-password-reset', { email, redirectTo: `${authOrigin}/reset-password` });
  assert.equal(known.status, 200);
  assert.equal(mail.length, 1, 'Reset mail is deferred until the scheduler drains');
  assert.equal(queued.length, 1);
  await drain();
  assert.equal(mail.length, 2);
  const resetLink = mailLink(mail[1], email, /^\/api\/auth\/reset-password\/[^/]+$/);
  const unknown = await send('/request-password-reset', { email: 'unknown-account@example.test', redirectTo: `${authOrigin}/reset-password` });
  assert.equal(unknown.status, known.status);
  assert.deepEqual(await unknown.json(), await known.json());
  await drain();
  assert.equal(mail.length, 2, 'Unknown accounts receive no reset mail');

  const redirect = await auth.handler(new Request(resetLink, { headers: { Origin: authOrigin } }));
  assert.equal(redirect.status, 302);
  const resetPage = new URL(redirect.headers.get('location')!);
  assert.equal(resetPage.origin, authOrigin);
  assert.equal(resetPage.pathname, '/reset-password');
  const token = resetPage.searchParams.get('token');
  assert.ok(token);
  const reset = await send('/reset-password', { token, newPassword: replacementPassword });
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { status: true });
  assert.equal(await (await send('/get-session', undefined, oldCookie)).json(), null, 'Reset revokes the old browser session');
  assert.equal((await send('/sign-in/email', { email, password })).status, 401);
  const replacement = await send('/sign-in/email', { email, password: replacementPassword });
  assert.equal(replacement.status, 200);
  const replacementCookie = cookies(replacement);
  assert.equal((await (await send('/get-session', undefined, replacementCookie)).json()).user.email, email);

  const consumed = await send('/reset-password', { token, newPassword: password });
  assert.equal(consumed.status, 400);
  assert.equal((await consumed.json()).code, 'INVALID_TOKEN');
  assert.equal((await (await send('/get-session', undefined, replacementCookie)).json()).user.email, email);
  const denied = await send('/request-password-reset', { email, redirectTo: `${authOrigin}/reset-password` }, replacementCookie, 'https://outside.example.test');
  assert.equal(denied.status, 403, 'A cross-origin request cannot use an authenticated browser session');
  const outsideRedirect = await send('/request-password-reset', { email, redirectTo: 'https://outside.example.test/reset' });
  assert.equal(outsideRedirect.status, 403, 'Anonymous reset requests cannot choose an external destination');
  await drain();
  assert.equal(mail.length, 2, 'An outside origin cannot schedule mail');
});

test('Google-only configuration stays available unless both email delivery settings are present', integration, async t => {
  const { configureAuth, queued, mail } = await emailFixture(t);
  process.env.GOOGLE_CLIENT_ID = 'fixture-client';
  process.env.GOOGLE_CLIENT_SECRET = 'fixture-secret';
  for (const missing of ['AUTH_EMAIL_FROM', 'RESEND_API_KEY', 'both'] as const) {
    process.env.AUTH_EMAIL_FROM = sender;
    process.env.RESEND_API_KEY = resendKey;
    if (missing !== 'RESEND_API_KEY') delete process.env.AUTH_EMAIL_FROM;
    if (missing !== 'AUTH_EMAIL_FROM') delete process.env.RESEND_API_KEY;
    const googleOnly = configureAuth(send => queued.push(send));
    assert.ok(googleOnly);
    assert.ok(googleOnly.options.socialProviders?.google);
    assert.notEqual(googleOnly.options.emailAndPassword?.enabled, true);
    const response = await googleOnly.handler(new Request(`${authOrigin}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { Origin: authOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Disabled email signup', email, password }),
    }));
    assert.equal(response.status, 400);
  }
  assert.equal(queued.length, 0);
  assert.equal(mail.length, 0);
});

test('a verified Google user can reset a password on the same account without OAuth account linking', integration, async t => {
  const { configureAuth, users, queued, drain, mail, mailLink } = await emailFixture(t);
  process.env.GOOGLE_CLIENT_ID = 'fixture-client';
  process.env.GOOGLE_CLIENT_SECRET = 'fixture-secret';
  const auth = configureAuth(send => queued.push(send));
  assert.ok(auth);
  assert.equal(auth.options.account?.accountLinking?.enabled, false);
  const googleEmail = 'verified-google-owner@example.test';
  const user = await users.saveUser(users.createUser({ email: googleEmail, emailVerified: true }));
  // Establish an existing provider identity as fixture data, without contacting Google.
  await (await auth.$context).internalAdapter.linkAccount({
    userId: user.id, providerId: 'google', accountId: 'fixture-google-subject',
  });
  const request = (path: string, body?: Record<string, unknown>, cookie?: string) => auth.handler(new Request(
    `${authOrigin}/api/auth${path}`,
    {
      method: body ? 'POST' : 'GET',
      headers: { Origin: authOrigin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  ));
  const resetRequest = await request('/request-password-reset', { email: googleEmail, redirectTo: `${authOrigin}/reset-password` });
  assert.equal(resetRequest.status, 200);
  assert.equal(mail.length, 0);
  assert.equal(queued.length, 1);
  await drain();
  assert.equal(mail.length, 1);
  const resetLink = mailLink(mail[0], googleEmail, /^\/api\/auth\/reset-password\/[^/]+$/);
  const redirect = await auth.handler(new Request(resetLink, { headers: { Origin: authOrigin } }));
  assert.equal(redirect.status, 302);
  const token = new URL(redirect.headers.get('location')!).searchParams.get('token');
  assert.ok(token);
  const reset = await request('/reset-password', { token, newPassword: replacementPassword });
  assert.equal(reset.status, 200);
  const signin = await request('/sign-in/email', { email: googleEmail, password: replacementPassword });
  assert.equal(signin.status, 200);
  const cookie = cookies(signin);
  const session = await (await request('/get-session', undefined, cookie)).json();
  assert.equal(session.user.id, user.id);
  assert.equal(session.user.email, googleEmail);
  assert.equal(session.user.emailVerified, true);
  const accountsResponse = await request('/list-accounts', undefined, cookie);
  assert.equal(accountsResponse.status, 200);
  const accounts = await accountsResponse.json() as { providerId: string }[];
  assert.deepEqual(accounts.map(account => account.providerId).sort(), ['credential', 'google']);
});
