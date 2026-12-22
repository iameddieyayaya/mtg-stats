const key = process.env.SYNC_CRON_KEY;
if (!key || key.length < 32) throw new Error('Set SYNC_CRON_KEY to the same strong key used by the web server');
const origin = new URL(process.env.SYNC_ORIGIN ?? 'http://127.0.0.1:3000');
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))) {
  throw new Error('SYNC_ORIGIN must use HTTPS, or HTTP on loopback');
}
for (const path of ['/api/sync/scheduled', '/api/sync/scheduled/accounts']) {
  const response = await fetch(new URL(path, origin), {
    method: 'POST', headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  const result = await response.json();
  if (path.endsWith('/accounts') ? result.steps > 0 : result.status !== 'idle' && result.status !== 'busy') {
    console.log(new Date().toISOString(), path, result);
  }
}
