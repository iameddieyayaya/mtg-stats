import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { accountFixture } from './account-fixtures';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('personal dashboard transitions from onboarding to a responsive synced collection', {
  skip: (!databaseUrl || process.env.TEST_DASHBOARD_BROWSER !== '1') && 'Set TEST_DATABASE_URL and TEST_DASHBOARD_BROWSER=1.', timeout: 60_000,
}, async t => {
  assert.ok(databaseUrl);
  const { database, users } = await accountFixture(t, databaseUrl);
  const legacyId = 'J'.repeat(22);
  await database.query('INSERT INTO tracked_decks (id, is_favorite, imported_snapshot) VALUES ($1, false, $2)', [
    legacyId, { name: 'Private legacy deck', format: 'commander', completeBoards: ['main', 'commander'],
      cards: [
        { name: 'Forest', quantity: 97, board: 'main', printing: null, tags: null },
        { name: 'Ancient Tomb', quantity: 1, board: 'main', printing: null, tags: null },
        { name: 'Cultivate', quantity: 1, board: 'main', printing: null, tags: null },
        { name: 'Goreclaw, Terror of Qal Sisma', quantity: 1, board: 'commander', printing: null, tags: null },
      ], tagScope: null, colorIdentity: ['G'], price: null, averageManaValue: null, strategy: null },
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'ledger-browser-'));
  const portFinder = createServer().listen(0, '127.0.0.1');
  await once(portFinder, 'listening');
  const address = portFinder.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done, fail) => portFinder.close(error => error ? fail(error) : done()));
  const origin = `http://127.0.0.1:${address.port}`;
  const cronSecret = 'browser-fixture-only-cron-secret-6XmD2EX5';
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let server: ChildProcess | undefined;
  let log = '';
  try {
    await Promise.all(['app', 'lib', 'package.json', 'tsconfig.json'].map(path => cp(path, join(dir, path), { recursive: true })));
    await symlink(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
    const serverEnvironment: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: process.env.DATABASE_URL,
      NODE_OPTIONS: `--import=${JSON.stringify(resolve('tests/dashboard-moxfield-fixture.mjs'))}`,
      BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', NODE_ENV: 'development',
      CRON_SECRET: cronSecret, MOXFIELD_MIN_REQUEST_INTERVAL_MS: '100', EDH_POWER_LEVEL_MODE: 'mock',
      OWNER_KEY: 'browser-fixture-legacy-owner-key-6XmD2EX5', OWNER_PASSWORD: 'unused-owner-password', NEXT_TELEMETRY_DISABLED: '1',
    };
    const startServer = async (demoMode: boolean) => {
      const child = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'dev', '--webpack',
        '--hostname', '127.0.0.1', '--port', String(address.port)], {
        cwd: dir, env: { ...serverEnvironment, ...(demoMode ? { DEMO_OWNER_PASSWORD: 'browser fixture demo password' } : {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      server = child;
      for (const stream of [child.stdout, child.stderr]) stream?.on('data', chunk => { log = `${log}${chunk}`.slice(-5000); });
      const startup = Date.now() + 10_000;
      while (child.exitCode === null && !log.includes('Ready in') && Date.now() < startup) await delay(150);
      assert.match(log, /Ready in/);
    };
    await startServer(false);

    const user = await users.saveUser(users.createUser({ email: 'dashboard-browser@example.test' }));
    const session = await users.login({ userId: user.id });
    const cookie = session.headers.get('cookie')!.split(';')[0];
    const separator = cookie.indexOf('=');
    browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_EXECUTABLE || undefined });
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
    context.setDefaultTimeout(10_000);
    const errors: string[] = [];
    const onboarding = await context.newPage();
    onboarding.on('pageerror', error => errors.push(error.message));
    await onboarding.goto(`${origin}/dashboard`);
    await onboarding.waitForURL('**/sign-in');
    await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }]);
    await onboarding.goto(`${origin}/dashboard`);
    await onboarding.getByRole('heading', { name: 'Your decks belong here.' }).waitFor();
    assert.equal(await onboarding.getByRole('searchbox').count(), 0);
    assert.equal(await onboarding.getByRole('link', { name: /Export CSV/ }).count(), 0);
    assert.equal(await onboarding.getByRole('link', { name: 'Import a deck' }).getAttribute('href'), '/connect#import-deck');
    await onboarding.getByRole('link', { name: 'Connect Moxfield' }).click();
    const connect = onboarding.locator('form').filter({ has: onboarding.getByRole('button', { name: 'Connect profile' }) });
    await connect.getByRole('textbox').fill('browser.fixture');
    await connect.getByRole('button', { name: 'Connect profile' }).click();
    await onboarding.getByRole('heading', { name: 'Making room for your decks…' }).waitFor();
    assert.equal(await onboarding.getByRole('searchbox').count(), 0);
    await onboarding.close();

    const deadline = Date.now() + 12_000;
    while (true) {
      const { rows } = await database.query(`SELECT last_sync_at FROM account_workspaces WHERE user_id = $1`, [user.id]);
      if (rows[0]?.last_sync_at) break;
      assert.ok(Date.now() < deadline, 'Background sync must complete without an open page.');
      const tick = await fetch(`${origin}/api/sync/scheduled/accounts`, { method: 'POST', headers: { Authorization: `Bearer ${cronSecret}` } });
      assert.ok(tick.ok, `Schedule returned HTTP ${tick.status}.`);
      await delay(250);
    }

    const dashboard = await context.newPage();
    dashboard.on('pageerror', error => errors.push(error.message));
    await dashboard.goto(`${origin}/dashboard`);
    const table = dashboard.getByRole('region', { name: 'Scrollable deck comparison' });
    await table.getByRole('link', { name: 'Browser Favorite', exact: true }).waitFor();
    assert.equal(await table.getByRole('link', { name: 'Browser Collection Deck', exact: true }).count(), 0);
    assert.equal(await dashboard.getByRole('heading', { name: /External analyzers/ }).count(), 0);
    await dashboard.getByRole('navigation', { name: 'Deck collection' }).getByRole('link', { name: 'All decks 2' }).click();
    await table.getByRole('link', { name: 'Browser Collection Deck', exact: true }).waitFor();
    const overview = dashboard.locator('details > summary').filter({ hasText: 'Overview, price & devotion' });
    assert.equal(await overview.evaluate(element => Boolean(element.compareDocumentPosition(document.getElementById('comparison')!) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
    await overview.click();
    await dashboard.getByRole('heading', { name: 'Mana devotion' }).waitFor();
    await table.getByRole('button', { name: 'Sort by Deck', exact: true }).click();
    assert.equal(await table.getByRole('columnheader', { name: 'Sort by Deck', exact: true }).getAttribute('aria-sort'), 'ascending');
    await table.getByRole('button', { name: 'Sort by EDH Power Level' }).waitFor();
    assert.equal(await table.getByRole('button', { name: 'Sort by EDHcheck' }).count(), 0);
    const settings = dashboard.getByRole('button', { name: 'Analyzer settings' });
    await settings.focus();
    await dashboard.keyboard.press('Enter');
    const analyzerDialog = dashboard.getByRole('dialog', { name: 'Analyzer settings' });
    await analyzerDialog.getByRole('heading', { name: 'EDH Power Level' }).waitFor();
    await analyzerDialog.getByText('Off', { exact: true }).waitFor();
    await analyzerDialog.getByRole('button', { name: 'Enable EDH Power Level (local test)' }).waitFor();
    await dashboard.keyboard.press('Escape');
    assert.equal(await settings.evaluate(element => document.activeElement === element), true);
    await table.getByRole('checkbox', { name: 'Compare Browser Favorite' }).check();
    await table.getByRole('checkbox', { name: 'Compare Browser Collection Deck' }).check();
    await dashboard.getByRole('heading', { name: 'Selected comparison' }).waitFor();
    for (const width of [1365, 768, 390]) {
      await dashboard.setViewportSize({ width, height: 900 });
      const layout = await table.evaluate(element => ({ pageFits: document.documentElement.scrollWidth <= innerWidth,
        scrolls: element.clientWidth <= innerWidth && element.scrollWidth > element.clientWidth,
        sticky: getComputedStyle(element.querySelector('tbody th')!).position }));
      assert.deepEqual(layout, { pageFits: true, scrolls: true, sticky: 'sticky' }, `${width}px layout`);
    }
    const bracketLink = table.getByRole('link', { name: 'Bracket 4 recommendation for Browser Favorite. View power details.' });
    await bracketLink.click();
    await dashboard.getByRole('heading', { name: 'Power level' }).waitFor();
    await dashboard.getByRole('heading', { name: 'Bracket 4 · High-Power' }).waitFor();
    assert.equal(await dashboard.getByRole('link', { name: 'EDH Power Level' }).count(), 1);
    assert.equal(await dashboard.getByRole('link', { name: 'EDHcheck' }).count(), 1);
    assert.equal(await dashboard.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '390px bracket report layout');
    await dashboard.goto(`${origin}/dashboard`);
    await table.getByRole('link', { name: 'Browser Favorite', exact: true }).waitFor();
    const other = await users.saveUser(users.createUser({ email: 'dashboard-browser-other@example.test' }));
    const otherSession = await users.login({ userId: other.id });
    const otherCookie = otherSession.headers.get('cookie')!.split(';')[0];
    const otherSeparator = otherCookie.indexOf('=');
    await context.clearCookies();
    await context.addCookies([{ name: otherCookie.slice(0, otherSeparator), value: otherCookie.slice(otherSeparator + 1), url: origin }]);
    const privateReport = await dashboard.goto(`${origin}/dashboard/decks/${'B'.repeat(22)}/power`);
    assert.equal(privateReport?.status(), 404, 'another user cannot read this deck report');
    await context.clearCookies();
    const publicNonfavorite = await dashboard.goto(`${origin}/decks/${legacyId}/power`);
    assert.equal(publicNonfavorite?.status(), 404, 'public users cannot open another legacy deck');
    const expires = String(Math.floor(Date.now() / 1000) + 3600);
    const mac = createHmac('sha256', serverEnvironment.OWNER_KEY!).update(`deck-ledger-owner-v1:${expires}`).digest('hex');
    await context.addCookies([{ name: 'mtg_owner', value: `${expires}.${mac}`, url: origin }]);
    await dashboard.goto(`${origin}/decks/${legacyId}/power`);
    await dashboard.getByRole('heading', { name: 'Bracket 4 · High-Power' }).waitFor();
    const child = server!;
    const closed = once(child, 'close');
    child.kill();
    await closed;
    log = '';
    await startServer(true);
    await context.clearCookies();
    const demoPage = await context.newPage();
    await demoPage.goto(`${origin}/decks/${legacyId}/power`);
    await demoPage.waitForURL('**/demo');
    assert.deepEqual(errors, []);
  } catch (error) {
    throw new Error(`Dashboard browser check failed. Next output:\n${log}`, { cause: error });
  } finally {
    await browser?.close();
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close');
      server.kill();
      await closed;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
