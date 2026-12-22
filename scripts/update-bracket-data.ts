import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { pick } from 'stream-json/filters/pick.js';
import { parser } from 'stream-json/parser.js';
import { streamValues } from 'stream-json/streamers/stream-values.js';
import { z } from 'zod';
import { normalizePrintingName } from '../lib/snapshot';

const SCRYFALL = 'https://api.scryfall.com/cards/search';
const SPELLBOOK = 'https://json.commanderspellbook.com/variants.json.gz';
const HEADERS = { Accept: 'application/json', 'User-Agent': 'DeckLedger/1.0' };
const MAX_DOWNLOAD = 512 * 1024 * 1024;
const MAX_INDEX = 2 * 1024 * 1024;
const DENIAL_EXAMPLES = ['Armageddon', 'Blood Moon', 'Ruination', 'Sunder', 'Winter Orb'];
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byName = (a: string, b: string) => ordinal(normalizePrintingName(a), normalizePrintingName(b));
const name = z.string().trim().min(1).max(500);
const timestamp = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/).pipe(z.iso.datetime({ offset: true }));
const face = z.object({ type_line: name, oracle_text: z.string().optional() });
const scryfallCard = z.object({ name, type_line: name, oracle_text: z.string().optional(), card_faces: z.array(face).optional() });
const scryfallPage = z.object({
  object: z.literal('list'), total_cards: z.number().int().positive(), has_more: z.boolean(),
  next_page: z.url().optional(), data: z.array(scryfallCard).nonempty(),
});
const spellbookMetadata = z.object({ timestamp, version: name });
const spellbookVariant = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/), legalities: z.object({ commander: z.boolean() }), spoiler: z.boolean().optional(),
  requires: z.array(z.unknown()),
  uses: z.array(z.object({ card: z.object({ name }), quantity: z.number().int().positive(), mustBeCommander: z.boolean() })),
  produces: z.array(z.object({ feature: z.object({ name }) })),
});
type ExtraTurns = [string, 'single' | 'multiple' | 'conditional'];
type Combo = [string, string, string, number];

function turnKind(card: z.infer<typeof scryfallCard>): ExtraTurns[1] {
  if (card.name === 'Time Stretch') return 'multiple';
  let single = false;
  for (const item of card.card_faces ?? [card]) {
    if (!/\b(?:Instant|Sorcery)\b/.test(item.type_line.split(' — ')[0])) continue;
    for (const text of (item.oracle_text ?? '').split(/(?<=[.!?])\s+|\n+/)) {
      const sentence = text.trim();
      if (/^Take two extra turns after this one\.$/i.test(sentence)) return 'multiple';
      if (/^(?:Take an|Target player takes an) extra turn after this one\.$/i.test(sentence)) single = true;
    }
  }
  return single ? 'single' : 'conditional';
}

export async function deriveBracketEvidence(denial: unknown[], turns: unknown[], spellbook: Readable, retrievedAt: string) {
  const landDenial = denial.map(card => scryfallCard.parse(card).name).sort(byName);
  const extraTurns = turns.map((raw): ExtraTurns => {
    const card = scryfallCard.parse(raw);
    return [card.name, turnKind(card)];
  }).sort(([a], [b]) => byName(a, b));
  const metadata: { timestamp?: unknown; version?: unknown } = {};
  let seenVariants = false;
  const rows = spellbook.compose(parser.asStream({ streamValues: false, maxDepth: 64, maxPackedLength: 1024 * 1024 }))
    .compose(pick.asStream({
      filter: (path, token) => {
        const [key, index] = path;
        if (path.length === 1) {
          if (key === 'timestamp' || key === 'version') {
            if (Object.hasOwn(metadata, key) || token.name !== 'stringValue') throw new Error(`Invalid Spellbook ${key}.`);
            metadata[key] = token.value;
          } else if (key === 'variants') {
            if (seenVariants || token.name !== 'startArray') throw new Error('Invalid Spellbook variants array.');
            seenVariants = true;
          }
        }
        return key === 'variants' && path.length === 2 && typeof index === 'number';
      },
    })).compose(streamValues.asStream());
  const byPairAndMask = new Map<string, Combo>();
  let sawVariant = false;
  for await (const { value } of rows) {
    sawVariant = true;
    const { id, legalities, spoiler, requires, uses, produces } = spellbookVariant.parse(value);
    if (!legalities.commander || spoiler || requires.length || uses.length !== 2 || uses.some(use => use.quantity !== 1)
      || !produces.some(({ feature }) => /^(?:(?:Near-)?Infinite |(?:Win the game|Each opponent loses the game|Lock)$)/i.test(feature.name))) continue;
    let [a, b] = uses;
    const order = byName(a.card.name, b.card.name);
    if (!order) continue;
    if (order > 0) [a, b] = [b, a];
    const mask = Number(a.mustBeCommander) + 2 * Number(b.mustBeCommander);
    const key = JSON.stringify([normalizePrintingName(a.card.name), normalizePrintingName(b.card.name), mask]);
    const previous = byPairAndMask.get(key);
    if (!previous || id < previous[0]) byPairAndMask.set(key, [id, a.card.name, b.card.name, mask]);
  }
  if (!sawVariant) throw new Error('Commander Spellbook export has no variants.');
  const combos = [...byPairAndMask.values()].sort((a, b) => byName(a[1], b[1]) || byName(a[2], b[2]) || a[3] - b[3]);
  return { scryfallRetrievedAt: timestamp.parse(retrievedAt), spellbook: spellbookMetadata.parse(metadata), landDenial, extraTurns, combos };
}

type Evidence = Awaited<ReturnType<typeof deriveBracketEvidence>>;

export function serializeBracketEvidence(data: Evidence): string {
  for (const card of DENIAL_EXAMPLES) {
    if (!data.landDenial.includes(card)) throw new Error(`Scryfall is missing reference land-denial evidence: ${card}`);
  }
  for (const [card, expected] of [['Time Warp', 'single'], ['Time Stretch', 'multiple']]) {
    if (!data.extraTurns.some(([name, kind]) => name === card && kind === expected)) throw new Error(`Scryfall is missing reference extra-turn evidence: ${card}`);
  }
  for (const [a, b] of [["Thassa's Oracle", 'Demonic Consultation'], ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts']]) {
    if (!data.combos.some(([, one, two, mask]) => mask === 0 && ((one === a && two === b) || (one === b && two === a)))) {
      throw new Error(`Spellbook is missing reference combo evidence: ${a} + ${b}`);
    }
  }
  // A line per record keeps local data updates reviewable without inflating the artifact.
  const list = (records: unknown[]) => `[\n    ${records.map(record => JSON.stringify(record)).join(',\n    ')}\n  ]`;
  const json = `{
  "scryfallRetrievedAt": ${JSON.stringify(data.scryfallRetrievedAt)},
  "spellbook": ${JSON.stringify(data.spellbook)},
  "landDenial": ${list(data.landDenial)},
  "extraTurns": ${list(data.extraTurns)},
  "combos": ${list(data.combos)}
}\n`;
  if (Buffer.byteLength(json) > MAX_INDEX) throw new Error('Generated evidence exceeds 2 MiB.');
  return json;
}

async function download(url: URL | string, timeout: number) {
  const response = await fetch(url, { headers: HEADERS, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response;
}

async function scryfallCards(tag: string) {
  const search = new URL(SCRYFALL);
  search.searchParams.set('q', `game:paper otag:${tag}`);
  search.searchParams.set('unique', 'cards');
  const cards = new Map<string, z.infer<typeof scryfallCard>>();
  const pages = new Set<string>();
  let next: URL | null = search;
  let total: number | null = null;
  while (next) {
    if (next.origin + next.pathname !== SCRYFALL || next.username || next.password || pages.has(next.href)) throw new Error('Invalid Scryfall pagination URL.');
    if (pages.size) await delay(550);
    pages.add(next.href);
    const page = scryfallPage.parse(await (await download(next, 15_000)).json());
    total ??= page.total_cards;
    if (page.total_cards !== total) throw new Error(`Scryfall changed the reported total for ${tag}.`);
    for (const card of page.data) {
      const key = normalizePrintingName(card.name);
      if (cards.has(key)) throw new Error(`Scryfall returned duplicate ${tag} evidence: ${card.name}`);
      cards.set(key, card);
    }
    if (cards.size > total || (page.has_more && (!page.next_page || cards.size === total))) throw new Error(`Invalid Scryfall pagination for ${tag}.`);
    next = page.has_more && page.next_page ? new URL(page.next_page) : null;
  }
  if (cards.size !== total) throw new Error(`Scryfall returned ${cards.size} of ${total} unique ${tag} names.`);
  return [...cards.values()];
}

async function spellbookVariants(): Promise<Readable> {
  const { body } = await download(SPELLBOOK, 90_000);
  if (!body) throw new Error('Empty Commander Spellbook download.');
  const reader = body.getReader();
  async function* chunks() {
    let downloaded = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        downloaded += value.byteLength;
        if (downloaded > MAX_DOWNLOAD) throw new Error('Commander Spellbook download exceeds 512 MiB.');
        yield value;
      }
    } finally {
      await reader.cancel();
    }
  }
  const bytes = chunks();
  const initial = await bytes.next();
  if (initial.done) throw new Error('Empty Commander Spellbook download.');
  let prefix = Buffer.from(initial.value);
  if (prefix.length === 1) {
    const next = await bytes.next();
    if (!next.done) prefix = Buffer.concat([prefix, next.value]);
  }
  const source = Readable.from((async function* () { yield prefix; yield* bytes; })());
  const stream = prefix[0] === 0x1f && prefix[1] === 0x8b ? source.compose(createGunzip()) : source;
  return stream.compose(async function* (chunks: AsyncIterable<Buffer>) {
    let size = 0;
    for await (const buffer of chunks) {
      size += buffer.byteLength;
      if (size > MAX_DOWNLOAD) throw new Error('Decompressed Commander Spellbook export exceeds 512 MiB.');
      yield buffer;
    }
  });
}

async function update() {
  const denial = await scryfallCards('mass-land-denial').catch(error => { throw new Error('Scryfall mass-land-denial request failed', { cause: error }); });
  await delay(550);
  const turns = await scryfallCards('extra-turn').catch(error => { throw new Error('Scryfall extra-turn request failed', { cause: error }); });
  const retrievedAt = new Date().toISOString();
  const spellbook = await spellbookVariants().catch(error => { throw new Error('Commander Spellbook bulk export request failed', { cause: error }); });
  const evidence = await deriveBracketEvidence(denial, turns, spellbook, retrievedAt)
    .catch(error => { throw new Error('Commander Spellbook bulk export processing failed', { cause: error }); });
  const serialized = serializeBracketEvidence(evidence);
  const output = fileURLToPath(new URL('../lib/bracket-evidence.json', import.meta.url));
  const temp = `${output}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, serialized, { flag: 'wx' });
    await rename(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
  console.log(`Wrote ${evidence.landDenial.length} land-denial names, ${evidence.extraTurns.length} extra-turn names, and ${evidence.combos.length} combo records (${Buffer.byteLength(serialized)} bytes).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  update().catch(error => {
    console.error('Bracket evidence was not updated:', error);
    process.exitCode = 1;
  });
}
