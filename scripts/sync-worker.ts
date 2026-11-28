import { db } from '../lib/store';
import { runSync } from '../lib/sync';

try {
  const result = await runSync('scheduled');
  if (result.status !== 'idle' && result.status !== 'busy') console.log(new Date().toISOString(), result);
} finally {
  await db().end();
}
