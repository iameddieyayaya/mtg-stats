import { readFile } from 'node:fs/promises';
import { chromium, type Browser } from 'playwright-core';

async function launch(sandbox: boolean): Promise<Browser> {
  const { default: binary } = await import('@sparticuz/chromium');
  binary.setGraphicsMode = false;
  const executablePath = await binary.executablePath();
  const env = { HOME: '/tmp', TMPDIR: '/tmp', PATH: process.env.PATH,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, FONTCONFIG_PATH: process.env.FONTCONFIG_PATH };
  return chromium.launch({ executablePath, chromiumSandbox: sandbox, timeout: 10_000, env,
    // The packaged browser's general Lambda flags disable the renderer sandbox.
    // Never pass them to pages containing decklists. The no-sandbox mode is offline diagnostics only.
    args: sandbox ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND'],
  });
}

export async function launchServerlessAnalyzerBrowser(): Promise<Browser> {
  return launch(true);
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (/No usable sandbox|sandboxing is not supported|without --no-sandbox|Failed to move to new namespace|setuid sandbox|sandbox.*Operation not permitted/i.test(message)) return 'sandbox-unavailable';
  if (/shared libraries|ENOENT|executable doesn.t exist|cannot open shared object|exec format error/i.test(message)) return 'binary-unavailable';
  if (/timeout/i.test(message)) return 'timeout';
  return 'launch-failed';
}

async function memoryBytes() {
  // The process RSS does not include Chromium. When exposed, the cgroup includes child processes.
  const usage = await readFile('/sys/fs/cgroup/memory.current', 'utf8')
    .catch(() => readFile('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8'))
    .catch(() => null);
  return { nodeRss: process.memoryUsage().rss, cgroup: usage && /^\d+$/.test(usage.trim()) ? Number(usage) : null };
}

async function probe(sandbox: boolean) {
  const start = performance.now();
  const cpu = process.cpuUsage();
  let browser: Browser | undefined;
  let version: string | undefined;
  let launchMs: number | undefined;
  let memory: Awaited<ReturnType<typeof memoryBytes>> | undefined;
  let status = 'ready';
  let closed = false;
  try {
    browser = await launch(sandbox);
    launchMs = Math.round(performance.now() - start);
    version = browser.version();
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
    await page.setContent('<title>Deck Ledger offline</title><main>synthetic worker fixture</main>', { timeout: 5_000 });
    if (await page.title() !== 'Deck Ledger offline') throw new Error('Offline fixture did not render');
    memory = await memoryBytes();
  } catch (error) {
    status = failure(error);
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      closed = !browser.isConnected();
      if (!closed) status = 'cleanup-failed';
    }
  }
  const usage = process.cpuUsage(cpu);
  return { status, sandbox, version, launchMs, elapsedMs: Math.round(performance.now() - start),
    nodeCpuMs: Math.round((usage.user + usage.system) / 1000), memory, closed };
}

/** Preview diagnostics only: no PostgreSQL calls, provider URLs, credentials, or decklists. */
export async function probeServerlessAnalyzerBrowser() {
  const before = await memoryBytes();
  const sandboxed = await probe(true);
  const offline = sandboxed.status === 'sandbox-unavailable' ? await probe(false) : null;
  return { arch: process.arch, node: process.versions.node, before, sandboxed, offline };
}
