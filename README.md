# Deck Ledger

Deck Ledger is a Commander analytics platform for Moxfield collections. Open `/` to start a personal workspace, `/tagging-guide` for role tags, or `/demo` to explore an interactive synthetic comparison. Built with Next.js, TypeScript, TanStack Table, and PostgreSQL.

## Public demo and legacy owner workspace

The homepage preview, public `/demo`, its detail pages, and its CSV use only the fictional, source-controlled lists in `lib/demo-fixtures.ts`. They do not read the legacy roster or personal account decks. The lists are short analytics examples, not full Commander decks. No database seed or network access is required for the public examples.

On Vercel, configure `DATABASE_URL` for personal accounts and legacy owner management, then apply `npm run migrate` before deployment. Leave `DEMO_OWNER_PASSWORD` unset for public demo access. To restrict demo access, set `DEMO_OWNER_PASSWORD` and a separate `OWNER_KEY`. This mode gives password holders the same synthetic examples; it does not disclose the owner workspace.

To manage the legacy roster, keep a strong `OWNER_KEY`, set a distinct `OWNER_PASSWORD`, and choose **Owner sign in** on `/demo`. Only this legacy owner session can read or export that roster. Personal account sign-in does not grant legacy owner access. CLI deployments exclude local `.env*` files; configure secrets in the target environment.

## Run it

Requires Node.js 26.x and PostgreSQL 14+. If using nvm, run `nvm install` from the project directory. Vercel uses `engines.node` for new builds and functions.

```sh
npm ci
cp .env.example .env
chmod 600 .env
# Set DATABASE_URL for a database the app owns.
# Generate distinct OWNER_KEY and SYNC_CRON_KEY values with openssl rand -hex 32.
npm run migrate
npm run dev
```

Open `http://127.0.0.1:3000` for the homepage or `/demo` for the synthetic comparison. In `/demo`, click **Owner sign in** to manage the legacy roster with `OWNER_PASSWORD`, or with `OWNER_KEY` if no separate password is configured. In production run `npm run build` then `npm start` behind HTTPS (the owner cookie is Secure in production). Keep `.env` private. Back up PostgreSQL and pause the scheduler before upgrades. Run `npm run migrate` before starting the new app and sync worker. Migrations are transactional and applied once. Migration `003_favorite_decks.sql` adds `is_favorite` defaulting to `false`; it does not rewrite or delete snapshots. A worker predating migration `003` ignores favorite membership; leave it stopped if the restriction must remain in force.

To require a shared password for read-only viewing, set `DEMO_OWNER_PASSWORD` and `OWNER_KEY` in `.env` and restart `npm run dev`. This disables owner sign-in. Unset `DEMO_OWNER_PASSWORD` and restart to restore public viewing and owner sign-in. Switching modes invalidates existing sessions from the other mode.

### Personal accounts

Set `BETTER_AUTH_URL` to the canonical app origin and `BETTER_AUTH_SECRET` to a separate secret of at least 32 characters. Use HTTPS in production. Enable either or both sign-in methods:

- **Google:** Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Register `<BETTER_AUTH_URL>/api/auth/callback/google` as the Google OAuth redirect URI.
- **Email and password:** Set `AUTH_EMAIL_FROM` to an address on a [verified Resend sending domain](https://resend.com/docs/dashboard/domains/introduction) and set `RESEND_API_KEY` to a sending key. Add both as sensitive deployment variables. Better Auth requires email verification before password sign-in, sends password reset links, and revokes existing sessions after a reset. Users who originally signed in with Google can keep using Google or request a password reset at the same verified address to set a password on the same account.

Without a configured sign-in method, the homepage, guide, and public demo remain available. There is no new database migration for email/password; the existing Better Auth tables store credentials, verification data, and rate limits.

Run `npm run migrate` before enabling sign-in. Migrations `006` and `007` add auth and account tables without changing legacy workspace rows. Roll back by redeploying the prior build and leaving the new tables in place.

Sign in and connect a Moxfield username or profile URL. You can also import a public export or your own Bulk Edit text. A submitted profile is not proof of ownership; Deck Ledger never signs in to Moxfield. Personal snapshots and CSV exports are private to the signed-in account. Changing profiles switches which saved decks appear without deleting prior imports.

All connected Moxfield profiles sync automatically. The personal worker reads owned public decks, pinned Favorites, public deck-specific tags and supported metadata. Connecting queues a durable initial sync before leaving the page. Deck Ledger does not sign in to Moxfield or access private decks; text import remains available. `MOXFIELD_DIRECT_PROFILE` configures the separate legacy owner workspace only.

Apply migrations `010`–`013` with `npm run migrate` before starting this release. `011` expands personal sync state and tracks inventory membership and source revisions; `012` queues eligible snapshots under existing consent. `013` enables both live analyzers for existing workspaces, queues their eligible saved lists, and installs a default for new or reconnected profiles. Users can turn either provider off in Analyzer settings. Roll back the application and worker together and leave the additive columns, consent rows and migrations in place.

With Neon, run migrations using the direct connection URL. The app and workers can use its pooled URL: Moxfield synchronization uses a transaction-level lock while saving progress and rate-limit reservations separately.

Set `MOXFIELD_ACCOUNT_SYNC_MINUTES` (15–10080, default 1440) on the web app and worker. Start at **1,440 minutes (daily)**; shorten only after measuring provider and workspace load. The worker validates paginated author results before reconciling, keeps old good snapshots on temporary failure, and avoids downloading unchanged revisions until the periodic recheck. A missing trustworthy revision triggers a normal refresh. Imported drafts remain available even after their remote counterpart leaves the public roster.

Set `CRON_SECRET` in Vercel Production for `/api/sync/scheduled/accounts`. The [Vercel Schedule](https://vercel.com/docs/schedules/limits) ticks every 15 minutes (plus plan-specific jitter), but only processes profiles due in PostgreSQL. Check for a successful run after deploying. For faster queue drainage or more capacity, schedule `npm run sync:worker` once a minute on a Node host with the same database and environment. The server also starts a bounded tick after connecting or manually refreshing. Closing the tab does not cancel queued work. The project does not provision a separate worker host automatically.

### Local PostgreSQL with Docker

The included [Compose file](compose.yaml) runs PostgreSQL on `127.0.0.1:5433`, leaving port `5432` free for other databases. In `.env`, set `POSTGRES_PASSWORD` to a fresh `openssl rand -hex 32` value and set `DATABASE_URL=postgresql://deck_ledger:<password>@127.0.0.1:5433/deck_ledger` using that same value. Then run:

```sh
docker compose up -d --wait postgres
npm run migrate
```

Data is stored in the `postgres_data` named volume. `docker compose stop postgres` stops the database without deleting data. `POSTGRES_PASSWORD` initializes a new volume; editing `.env` does not change the database password on an existing volume.

### Schedule and refresh

On Vercel, set a distinct `CRON_SECRET` in Production (`openssl rand -hex 32`) and deploy. The `moxfield-sync` schedule in `vercel.json` calls the authenticated sync endpoint once a week, on Mondays at 09:00 UTC plus Vercel scheduling jitter. Enable scheduled sync under **Manage favorites → Settings**. Keep the default 24-hour eligibility interval: it skips recently refreshed decks without making the weekly schedule miss a run if Vercel starts it slightly earlier than the previous week. Turn off the setting to pause automatic refreshes, or click **Sync now** on the dashboard for an immediate manual refresh. Do not configure the secret in environments that should not run this job.

Install [`deploy/deck-ledger.crontab`](deploy/deck-ledger.crontab) on the app host and adapt the paths for your service account and Node installation. It invokes `npm run sync:scheduled` every minute with a separate server-side bearer key; the database decides when decks and profile discovery are due. Set `SYNC_ORIGIN` if the web app is not at `http://127.0.0.1:3000`. The web process and scheduler both need the same `SYNC_CRON_KEY`. Use a long-running Node deployment that can complete sequential upstream requests.

Alternatively, schedule `npm run sync:worker` from the project directory. It runs one tick directly against PostgreSQL, reads `.env`, and works without the web server or an open browser. On macOS use a per-user LaunchAgent; keep Docker/PostgreSQL running. To stop the local `local.deck-ledger.hamlet.sync` job, run `launchctl bootout "gui/$(id -u)/local.deck-ledger.hamlet.sync"`.

The default interval is **1,440 minutes**. Change it or disable scheduled work under **Manage favorites → Settings**. **Sync now** and scheduled deck refreshes target only unpaused favorites. A paused favorite can still be refreshed individually and stays in the comparison. A nonfavorite cannot be refreshed. Unfavoriting keeps its saved snapshots; removing it deletes them. Rediscovering a deck does not add it back automatically. Failed fetches and invalid snapshots leave the previous data intact. Requests are serialized across web workers through PostgreSQL, spaced by 1,500 ms by default, and suspended until `Retry-After` after a 429 (15 minutes if unspecified). Set `MOXFIELD_MIN_REQUEST_INTERVAL_MS` to honor any stricter upstream limit.

## Moxfield access

Personal sync uses the authorized first-party public author, Favorites, and deck JSON routes. They are not a published, versioned integration contract. The app does not use Moxfield cookies, bypass access errors or make upstream writes. The legacy owner source settings below do not constrain personal profiles.

The legacy workspace can use `MOXFIELD_DIRECT_PROFILE` for its configured owner feed. The worker verifies the returned deck's owner and uses the public `authorTags` map as deck-specific tags. Private and owner-global tags are not available on this route.

If Moxfield supplies a different endpoint, authentication scheme, or normalized owner feed, configure the applicable endpoint variables instead. A configured normalized URL takes precedence for that operation. A regular Moxfield profile or deck link is not a feed URL.

| Variable | Value |
| --- | --- |
| `MOXFIELD_DIRECT_PROFILE` | Authorized Moxfield username for direct public discovery and deck reads. Disabled by default. |
| `MOXFIELD_APPROVED_DECK_URL` | Optional approved normalized HTTPS GET URL template containing `{id}`. The feed must be scoped to decks owned by `Philthy_Mofo`; it takes precedence over direct deck reads. |
| `MOXFIELD_APPROVED_PROFILE_URL` | Optional approved HTTPS GET URL returning accessible authored-deck listings; `{profile}` expands to the username saved in **Add deck**. An endpoint without `{profile}` is pinned to `Philthy_Mofo`. |
| `MOXFIELD_APPROVED_TOKEN` | Optional bearer token for the approved feed. Never sent to the browser. |
| `MOXFIELD_APPROVED_USER_AGENT` | Optional identifier supplied or approved by the source operator. |
| `MOXFIELD_MIN_REQUEST_INTERVAL_MS` | Minimum spacing between request starts; 100–60,000 ms. Default: 1,500 ms. |
| `MOXFIELD_ACCOUNT_SYNC_MINUTES` | Personal background refresh interval: 15–10080 minutes; default 1440. |

### Set up Favorites

1. Open the **Favorites** section on the `Philthy_Mofo` Moxfield profile. Copy links only to decks owned by that account, not decks by other authors that also appear in Favorites.
2. In Deck Ledger, open **Add deck → Import Favorites links**. Paste one full Moxfield deck URL per line. The list validates every nonblank line before saving, deduplicates deck IDs, and can be re-imported without changing snapshots or pause settings. One invalid line rejects the whole list.
3. Use **Add deck** for a single URL, or **Manage favorites → Tracked roster** to favorite or unfavorite an existing record. Adding the same single URL twice leaves membership unchanged. Existing tracked decks start as nonfavorites after migration.

With authorized direct access for `Philthy_Mofo`, **Sync now** and scheduled sync reconcile the roster against the public profile’s explicit Favorites (`pinned`), before refreshing deck data. Only owned, public, non-package decks count. Unpinned decks are excluded from comparison and bulk refresh, but their saved snapshots and pause settings remain in the tracked roster. An unavailable or invalid Favorites response leaves membership unchanged. With deck-only feeds or no direct access, use the manual roster workflows above; discovery is an authored-deck picker, not a Favorites feed.

The profile URL returns an array of `{ "id": "<22-character deck ID>", "name": "Deck name" }`; the feed handles pagination and visibility filtering. The deck URL returns one normalized snapshot. Example (**fixture**, not a real Moxfield response):

```json
{
  "name": "Example deck",
  "cards": [
    {
      "board": "main",
      "name": "Forest",
      "quantity": 3,
      "printing": { "set": "FRC", "collector": "92", "finish": null },
      "tags": null,
      "manaCost": "",
      "typeLine": "Basic Land — Forest"
    }
  ],
  "completeBoards": ["main", "commander"],
  "tagScope": null,
  "colorIdentity": ["G"],
  "price": null,
  "averageManaValue": null,
  "strategy": null
}
```

- Boards: `decklist` (one combined primary list; no separate `main`/`commander`), `main`, `commander`, `companion`, `sideboard`, `maybeboard`. Put only verified complete boards in `completeBoards`, including explicitly empty ones. A complete, nonempty `main` or `decklist` is required. Use a single row per board/card/printing and return its total quantity. Printing can be `null`; known finishes are `nonfoil`, `foil`, or `etched`.
- `tagScope: null` means coverage is unavailable. Otherwise use `deck`, `global`, `mixed`, or `unknown` only when the feed confirms complete tags on the primary boards, with `tags: []` for untagged cards. `unknown` means all captured labels are present but their scope is not established, not that coverage is uncertain. A successful refresh with missing or incomplete tag coverage still saves the decklist and shows tag scores and counts as **Unavailable**, instead of using older imported tags.
- Optionally supply canonical `manaCost` (e.g. `"{2}{W/U}{B/P}"`), `typeLine` (e.g. `"Artifact Creature — Golem"`), and numeric `manaValue` per card. An empty mana cost means no cost; omitted or `null` metadata is unknown. Refresh and import may fill missing values using an exact printing lookup through Scryfall. Failed lookups do not block saving.
- Color identity accepts `W`, `U` (blue), `B`, `R`, `G`; `[]` means verified colorless and `null` means unknown. A provider total is displayed only when it is in USD, has an ISO `asOf` timestamp, and attests `basis: "primary-selected-printings"` for all primary copies. Legacy prices without that basis are retained but not displayed. Reported `averageManaValue` fields are retained but do not replace the calculated averages. Feed requests do not follow redirects.

### Import without API access

1. Add an owned Favorites deck by URL, then open its detail page from the tracked roster.
2. For a public list, use **More → Download / Export → Copy for Moxfield** and choose the public format in Deck Ledger. This imports quantities and printing IDs and separated boards when supplied. The app uses [Scryfall’s collection endpoint](https://scryfall.com/docs/api/cards/collection) to look up mana metadata and USD prices by exact set and collector number. It sends no deck names or tags. The export does not confirm tag coverage or color identity.
3. To import tags, sign in to Moxfield as the deck owner (or have the owner send the text), open **Bulk Edit**, and copy its text with the inline `#Tag` labels. [Moxfield staff point to Bulk Edit for tag exports](https://moxfield.nolt.io/2064). Preserve the main list, put commander rows below `COMMANDER:` (include an empty heading for no commander), and place separately copied boards beneath `COMPANION:`, `SIDEBOARD:`, or `MAYBEBOARD:`. A line may contain multiple labels such as `2 Growth Spiral (RNA) 178 #Ramp #Card Draw`. Check the coverage box only if you verified that this copy contains all tags for those primary boards. Set the captured scope if known. A plain public export is not evidence of zero tags.
4. Edit Strategy, scoring rules, and tag mappings independently of refreshes. Invalid imports identify a line without replacing existing data. When a successful approved snapshot exists, it is the source for current scores and counts. Owner imports remain available as a fallback for decks without a remote snapshot.

## What was verified and what is unresolved

- The signed-out [Philthy_Mofo profile](https://moxfield.com/users/Philthy_Mofo) showed a mature-content gate. Authorized discovery loaded **97 owned public decks** from Moxfield’s public author search. [Saruman Ponders His Orb](https://moxfield.com/decks/lMyb-i451E-gp4665s1CRA) was absent from that listing but accessible by URL. Its live API snapshot matched the public card groups: **11 Card Draw, 12 Ramp, 8 Removal** for those exact labels. These remained visible with global tags hidden and disappeared with deck tags hidden. Distinct labels such as `Ramp-`, `P-Control`, and `Win Con` remain distinct and can be mapped in the dashboard.
- Saruman’s direct snapshot included 98 main-deck copies, one commander, two sideboard copies, and 246 maybeboard copies. Its clipboard export contained no inline tags; the direct response did. Automatic sync does not claim owner-global or private tag coverage.
- The screenshot shows a Saruman mana value of **3.08**, matching Moxfield's displayed average without lands (**2.01** with lands). No Google Sheet is connected or included. **Rank, Uniqueness, and the screenshot abbreviations C/X/P** remain unavailable without verified definitions. The dashboard’s `C` devotion column explicitly counts `{C}`.

### Analytics counting rules

- **Primary deck:** Use the complete combined decklist when present, otherwise require complete main and commander boards. Sideboard, maybeboard, and companion never enter primary metrics. Only saved snapshots are read while browsing; a successful approved snapshot takes precedence over the text export.
- **Devotion:** Count quantity-weighted `W/U/B/R/G` components of each mana-cost symbol once per color, including hybrid and Phyrexian symbols. Count standalone `{C}` separately. Generic costs and rules text do not contribute. All saved ` // ` cost faces contribute. Direct/printing metadata stores both faces for split cards and rooms, and the front or main face for layouts such as transforming, modal double-faced and Adventure cards. Missing costs make that deck’s devotion unavailable; an empty cost is known to have no symbols.
- **Card types:** The Moxfield sync verifies each board count against the returned card quantities; the dashboard derives type counts from those saved copies, not from scraped page totals. An artifact creature counts in both columns. A modal double-faced card with a land back counts as a land as well as its front-face type without increasing the deck’s total copies. Mana curves still use the front face. A transform-only land back does not add a land. `0` is a verified zero; missing type metadata makes the deck’s type counts unavailable. Sync or reimport older lists to populate missing modal land metadata.
- **Tag scores and counts:** In **Manage favorites → Settings → Scoring rules**, edit the per-copy points for Draw, Ramp, Removal, and Protection. Rules match whole tags after trimming, Unicode NFC normalization, and case-insensitive comparison; `Ramp` and `Ramp-` are distinct. When several configured tags match a card in one role, only the highest weight applies to its copies. Plan and Flavor count copies without weights. The default Plan mapping `P-` matches tags starting with `P-` (such as `P-Counters` or `P-Exile`); the default Flavor mapping `F-` matches tags starting with `F-`. Other mapped labels match exactly. Each copy counts at most once per role, even if several tags match. Empty rules or incomplete tag coverage are **unavailable**; verified coverage without a match is **0**. Click a score or count to see the saved labels and contributors. Saving rules recalculates from existing snapshots without syncing.
- **Win Cons:** The comparison and CSV show weighted points: `Win Con` is 1 point per copy and `Win Con-` is 0.5 by default. When both tags match, the higher weight applies once per copy and the breakdown flags the overlap. Edit the weights under **Scoring rules**. The optional unweighted **Win Conditions** mapping remains separate.
- **Estimated Power:** `(Draw + 0.9 × Ramp + 0.8 × Removal + 0.7 × Protection + Plan + 0.75 × Flavor + 1.5 × Win Cons + Lands) × (5 + deck MV − mean Favorites MV)`. The formula uses the dashboard’s weighted role scores, not the separate Vegetables tag count. Both mana values exclude lands, and the mean uses all favorites with a known mana value regardless of table filters. The table and CSV display rounded integers; sorting and the filtered median use unrounded scores. A missing input makes the score unavailable.
- **Commander Bracket:** A provisional starting bracket from the December 2026 Wizards guidelines, separate from Estimated Power. Select a bracket to see the saved workspace deck’s supporting evidence, cards that need review, and links to mana and role breakdowns. The column is sortable but has no aggregate or heat band. CSV exports the number or `Unavailable`.
- **Deck price (USD):** Use a timestamped provider total only if it covers every selected printing and finish on the primary deck. Direct sync prefers Moxfield’s TCGplayer Market quotes, then Scryfall for the same printing and finish. If an exact foil quote is unavailable, use a labeled nonfoil quote for the same printing, with TCGplayer preferred. Etched quotes do not use this fallback. Imports without Moxfield quotes use Scryfall. Click a saved price to see vendors, quote date, coverage, and unpriced copies. Missing quotes are omitted, never treated as free. CSV retains the coverage warning. Existing snapshots retain their saved quotes and vendors until the next successful sync.
Use **Price source** to switch the dashboard, deck details, and CSV between TCGplayer Market and Card Kingdom. The choice is saved in the browser. Direct refreshes save both vendors when available; Card Kingdom totals never use TCGplayer or Scryfall quotes. Refresh older snapshots to populate any missing vendor quotes.

In **Price details**, the top-five concentration ranks saved printing/finish entries by unit price × copies in the selected market. Its share uses only the priced subtotal, with copy coverage shown separately. A provider total without per-card contributions cannot show concentration.
- **Mana curve and averages:** Use saved per-card mana values × quantity. The default excludes lands from both the numerator and denominator; add **Avg. Mana Value (With Lands)** under **More columns**. With lands uses their actual mana values, including zero when known. Missing required metadata makes the corresponding average and curve unavailable. Click either average for the same scope’s curve (bins 0–6 and 7+; fractional values use the lower bin). Split cards and rooms use the card’s combined mana value; Adventure and front/back cards use the canonical deck mana value. Reversible cards require an identified face or matching face metadata.

Bracket reports require a complete 100-copy Commander snapshot. They can infer Commander format from a complete main deck and one or two marked commanders. For a combined export, check **This is a Commander deck** on import; the report does not guess the commander. The active approved feed still takes precedence over a text export. A recommendation does not verify legality, intent, or pace. The local bracket calculation does not submit decklists.

Maintainers can refresh the local Scryfall and Commander Spellbook evidence with `node --max-old-space-size=2048 --import tsx scripts/update-bracket-data.ts`. The explicit update streams the public Spellbook bulk export with a 512 MiB compressed and decompressed cap, validates required references, and atomically replaces the checked-in index (up to 2 MiB). Browsing does not refresh it.

### External analyzer jobs

EDH Power Level and EDHcheck have optional, sortable comparison columns and saved per-deck reports. Select a score to see its evidence, analysis date, and any durable result link. Changed decks retain the last score marked **Outdated** until a new result completes. Both live providers are enabled by default per workspace; users can turn either one off in the dashboard’s **Analyzer settings** dialog.

- [EDH Power Level](https://edhpowerlevel.com/button/) documents a browser prefill: `?d=` contains tilde-separated quantity/name lines, spaces as `+`, and the `~Z~` terminator. The adapter uses explicit commander and mainboard sections. Its [public frontend](https://edhpowerlevel.com/js/main-CpuLeVuN.js) calculates scores in the browser but fetches card data. The [MIT-licensed HXDEC library](https://github.com/Runeform/hxdec) converts lists; it does not score them. Prefill links include the decklist and are never stored as result links.
- [EDHcheck](https://edhcheck.com/) documents pasting a list with the commander first. Its [methodology](https://edhcheck.com/how-we-score/) publishes scoring rules, but not a public API or a licensed scoring engine. Its [public frontend](https://edhcheck.com/_next/static/chunks/0q6osk8g.~5j2.js) sends new analyses to a server and supports App Check. Its [terms](https://edhcheck.com/terms/) restrict scraping and automated bulk requests. Use only an independently approved submission path; never automate challenge workarounds or private endpoints. The normal session-local analysis URL is not retained, and the adapter never clicks Save or Share.

**Provider execution remains fail-closed.** The code defaults live adapters off; production operators must explicitly enable each provider, confirm its unattended-submission permission, allowed domains, and interval, and verify the sandboxed worker. A public form or prefill link is not permission. No credentials, challenge workarounds, or private API calls are used. If browser access is refused, that provider is paused in PostgreSQL; the other provider continues. An operator must confirm access before clearing `blocked_at` on that provider’s `mode = 'live'` row in `analyzer_provider_rate`. Refresh failed decks after resuming.

#### Vercel analyzer worker

The `deck-analyzers` Vercel schedule POSTs to `/api/cron/analyzers` daily at 13:00 UTC. The route requires Vercel's `CRON_SECRET` bearer token; the legacy `SYNC_CRON_KEY` is not accepted. Keep the daily cadence on Hobby to preserve the run quota used by Moxfield sync. On Pro, `*/5 * * * *` is a reasonable starting point if the provider-approved throughput warrants it. Moxfield sync persists analyzer changes in PostgreSQL and does not launch a browser or wait for an analyzer.

Use the existing Node.js 26 deployment and pooled `DATABASE_URL`. The analyzer route traces packaged Chromium and Playwright Core into its own function, not other pages or workers. A tick holds one PostgreSQL advisory lock, reuses one sandboxed browser, and visits one provider at a time in separate browser contexts. Per-provider rate reservations, per-job leases, retries and content hashes persist in the existing tables. No new migration or paid service is required for the schedule itself.

The function has a 150-second cap. Its defaults are a 115-second processing deadline, at most two jobs per tick, and at most 35 seconds per job. Optional bounds: `ANALYZER_EXECUTION_MS` (10,000–130,000), `ANALYZER_BATCH_SIZE` (1–8), and `ANALYZER_JOB_TIMEOUT_MS` (5,000–35,000). The worker stops claiming jobs as the deadline approaches; an interrupted job becomes eligible again after its lease and provider rate reservation expire. With the default daily schedule and rate interval, budget at most one new result per enabled provider a day per deployment, across all workspaces.

Before enabling a provider, apply existing migrations with `npm run migrate`, confirm both its independent permission and the provider-approved minimum interval, and verify sandboxed Chromium on the deployed runtime. Test on a Preview deployment with both modes `off`, an unreachable test `DATABASE_URL`, `ANALYZER_PREVIEW_SMOKE=yes`, and a temporary `CRON_SECRET`. An authenticated POST renders only a local static fixture and returns launch, memory and cleanup diagnostics; it never opens a database connection or contacts either analyzer. Only `sandboxed.status: "ready"` qualifies. The offline diagnostic may run without the browser sandbox; the live route never does. Leave both provider modes off if the runtime cannot start Chromium sandboxed.

Set only the approved provider's `*_MODE=browser`, `*_BROWSER_APPROVED=yes`, and `*_INTERVAL_MS` on the verified production deployment. Use at least its approved interval and at least 60 seconds, up to 24 hours. The current production interval is 24 hours per provider. For rollback, disable `deck-analyzers` or redeploy with both modes `off`; keep Moxfield schedules and persisted results intact. An already-sent request cannot be recalled.

For **local development**, use a disposable database and `EDH_POWER_LEVEL_MODE=mock` and/or `EDHCHECK_MODE=mock` for both the app and worker (`NODE_ENV=development`). Mock mode requires a separate local consent and remains synthetic; live workspace consent never authorizes a mock result. Run `npm run analyzers:worker`. Mock scores are labeled, are never executed or read in production, and do not authorize live analysis. Browser adapter tests use local synthetic pages.

Enabled personal decks and legacy favorites with complete 100-card Commander lists qualify. Live providers require marked commanders; EDHcheck accepts one, so partner decks are not sent there. Imports and syncs automatically queue new primary-list hashes. Metadata, tag and optional-board changes do not resend an unchanged list. Per-deck and bulk refresh can re-run a completed hash without duplicating pending work. Turning a provider off deletes that provider’s workspace queue and cache; an already-sent request cannot be recalled. Only primary card names, quantities, and roles are sent. Review provider retention ([EDHcheck privacy policy](https://edhcheck.com/privacy/)).

### Comparison scope

Personal dashboards compare **All decks** or **Favorites**. Search, color identity, and sync status filter the current view. The comparison stays above secondary analytics. The contextual metric help explains coverage, values and controls. Mana curves, color devotion, pricing, card types, roles, shared cards, and deck overlap appear only when their inputs exist. The default Estimated Power baseline remains the mean mana value across saved Favorites, even in the All decks view.

Inside **Typical mana curve**, select one to four favorites and a role to see weighted points by saved mana value, with lands and unknown values shown separately. Open a bucket’s points to see the matched tags and the weight applied per copy. The mana value 0–2 share uses all of that deck’s role points as its denominator; it does not predict when a card can be played.

**Deck overlap** compares each pair of checked favorites by distinct saved card names. The percentage is shared names divided by all distinct names across the pair. Verified basic lands are excluded unless you turn them on; other lands and cards with unknown types still count.

**Favorite cards** ranks nonlands found in at least two matching favorites, counting each deck once regardless of copies or printings. Missing card types or incomplete primary boards can hide matches. Deck selection, table sorting, and visible columns do not change the results.
Thumbnails show one saved printing per card and appear after its snapshot is refreshed or imported. Hover over a thumbnail for a larger preview. Image files load directly from Scryfall’s CDN.

**Color leaders** shows which matching decks have the highest share of each colored pip among their own colored pips. Ties are shown; decks with incomplete costs or no colored pips do not qualify. Sort the devotion columns to compare raw pip counts instead.

The table and CSV summarize copy counts, mana pips, and tag scores with medians, including verified zeros and excluding unavailable values. The table tints those cells relative to the matching median, not deck quality. Mana values still use means, and the combined price sums known deck prices. Shared copies count in each deck; the total is not collection value. Selecting 2–4 favorites compares them against all matching favorites without changing the overview or summary. If a filter hides a checked deck, it clears that deck’s selection.

The default table and unparameterized CSV show deck name, identity, price, mana value without lands, Commander bracket, card type counts, and core role scores and counts. Table headers use short labels where space is tight; tooltips, **Columns**, and CSV keep full names. **Columns** also exposes source, mana value with lands, additional tags, and devotion. **Export CSV** uses the current collection view, filters, and visible local columns; external analyzer scores and client-side sorting do not affect the export.

**Overview, price & devotion** appears above the comparison when matching decks have metric data. It uses the same current filters and remains collapsible.

## Checks

```sh
npm run typecheck
npm run build
TEST_DATABASE_URL=postgresql://localhost/deck_ledger_test npm test
```

Use a disposable PostgreSQL database for integration tests. Each creates and drops its own isolated schema. The legacy sync and account sync tests use synthetic approved feeds or exact destination fixtures, never live Moxfield. The export tests exercise both CSV routes, including isolation across real Better Auth test sessions. Without `TEST_DATABASE_URL`, PostgreSQL integration tests are skipped.

With Playwright Chromium installed, run the signed-in dashboard smoke test with `TEST_DATABASE_URL=postgresql://localhost/deck_ledger_test TEST_DASHBOARD_BROWSER=1 node --import tsx --test tests/dashboard-browser.test.ts`. It starts a temporary app with synthetic Moxfield fixtures, verifies automatic sync with the browser closed, and checks desktop, tablet, and mobile layouts.
