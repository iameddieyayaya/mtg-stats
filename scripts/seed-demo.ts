import pg from 'pg';
import { enrichCardMetadata } from '../lib/card-metadata';
import { parseOwnerExport } from '../lib/owner-export';
import { DEMO_DECK_PREFIX, type ManaColor } from '../lib/types';

const fixtures: { name: string; colors: ManaColor[]; strategy: string; text: string }[] = [
  { name: 'Demo · River Engine', colors: ['U', 'G'], strategy: 'Landfall and cards', text: `6 Forest (M21) 274 *N*
5 Island (M21) 265 *N*
1 Growth Spiral (RNA) 178 *N* #Card Draw #Ramp #P- #F-
1 Sylvan Awakening (DOM) 183 *N* #Protection- #F-
1 Hypnotic Sprite // Mesmeric Glare (ELD) 49 *N* #Removal-
1 Yorvo, Lord of Garenbrig (ELD) 185 *N* #P- #Win Conditions
COMMANDER:
1 Tatyova, Benthic Druid (DOM) 206 *N* #Card Draw-` },
  { name: 'Demo · Midnight Chorus', colors: ['B'], strategy: 'Sacrifice and drain', text: `11 Swamp (M21) 268 *N*
1 Village Rites (M21) 126 *N* #Card Draw #F-
1 Syr Konrad, the Grim (ELD) 107 *N* #Win Conditions #P-
COMMANDER:
1 Ayara, First of Locthwain (ELD) 75 *N* #Card Draw- #P-` },
  { name: 'Demo · Spark Brigade', colors: ['R'], strategy: 'Targeted spells', text: `12 Mountain (M21) 269 *N*
1 Lightning Bolt (M11) 149 *N* #Removal- #F-
1 Fight with Fire (DOM) 119 *N* #Removal #Removal+ #P-
COMMANDER:
1 Zada, Hedron Grinder (BFZ) 162 *N* #P- #Win Conditions` },
];
const ids = fixtures.map((_, index) => `${DEMO_DECK_PREFIX}${String(index + 1).padStart(6, '0')}`);

async function hasDemoDecks(client: pg.Client) {
  const { rows } = await client.query<{ id: string }>('SELECT id FROM tracked_decks');
  if (rows.some(({ id }) => !ids.includes(id))) throw new Error('Demo seed requires a separate database without existing non-demo decks. No changes made.');
  return rows.length > 0;
}

async function seedDemo() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Set DATABASE_URL to a separate, migrated demo database.');
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5_000 });
  try {
    await client.connect();
    if (await hasDemoDecks(client)) {
      console.log('Demo Favorites already exist; no changes made.');
      return;
    }
    const snapshots = await Promise.all(fixtures.map(async ({ name, text, colors }) => ({
      ...await enrichCardMetadata(parseOwnerExport({ name, text, mode: 'owner', tagScope: 'deck' })),
      colorIdentity: colors,
    })));
    await client.query('BEGIN');
    try {
      await client.query('LOCK TABLE tracked_decks IN SHARE ROW EXCLUSIVE MODE');
      if (await hasDemoDecks(client)) {
        await client.query('COMMIT');
        console.log('Demo Favorites already exist; no changes made.');
        return;
      }
      const settings = await client.query('UPDATE dashboard_settings SET scheduled = false');
      if (settings.rowCount !== 1) throw new Error('Run npm run migrate on the demo database first.');
      for (const [index, snapshot] of snapshots.entries()) {
        await client.query(`INSERT INTO tracked_decks (id, is_favorite, strategy, imported_snapshot, imported_at)
          VALUES ($1, true, $2, $3::jsonb, now())`, [ids[index], fixtures[index].strategy, JSON.stringify(snapshot)]);
      }
      await client.query('COMMIT');
      console.log(`Seeded ${snapshots.length} demo Favorites; scheduled refresh is off.`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    await client.end();
  }
}

try {
  await seedDemo();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Demo data could not be saved.');
  process.exitCode = 1;
}
