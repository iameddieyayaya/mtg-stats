# Deck Ledger

A read-only comparison of owned decks from [Philthy_Mofo’s Moxfield Favorites](https://moxfield.com/users/Philthy_Mofo), with password-protected owner controls. Next.js, TypeScript, TanStack Table, and PostgreSQL. Tracking retains snapshots; favorite membership determines what the workspace compares and refreshes.

## Deploy a shareable demo

Connect the GitHub repository to a Node.js 22+ web host that serves **HTTPS**. Create a **separate, empty PostgreSQL 14+ database** for the demo. Do not copy your local `.env`, database, or saved Favorites to the host.

1. Set `DATABASE_URL` to the demo database URL. To require a password for viewing, set `DEMO_OWNER_PASSWORD` and a separate `OWNER_KEY` generated with `openssl rand -hex 32`. For a public read-only demo, omit all three auth variables (`DEMO_OWNER_PASSWORD`, `OWNER_KEY`, and `OWNER_PASSWORD`). On Vercel, set variables in the environment you deploy to (Preview or Production), then redeploy. Leave `MOXFIELD_*` and scheduler secrets unset.
2. Set the **build command** to `npm ci --include=dev && npm run build`.
3. Run `npm run migrate && npm run demo:seed` once as a **release command** or in a host shell with the same environment. The seed creates three illustrative Favorites with tagged cards and turns off scheduled refresh. It refuses a roster with non-demo decks and leaves existing demo decks unchanged on rerun. It uses Scryfall only for printing metadata and current quotes; missing quotes are never invented.
4. Set the **start command** to `npm start`. Next.js uses the host's `PORT` when provided. Open the HTTPS URL and check the three **Demo** Favorites, a score breakdown, and **Export CSV**.

Share the HTTPS URL, and the demo password only if configured. Viewers can compare and export Favorites but cannot edit, sync, or see tracked decks that aren't favorites. Never share `OWNER_KEY`.

For public viewing with owner controls on Vercel, leave `DEMO_OWNER_PASSWORD` unset, keep a strong `OWNER_KEY`, and set `OWNER_PASSWORD` as a separate sensitive variable in the target environment. Redeploy and use **Owner sign in** to make changes. `OWNER_KEY` signs sessions and is not accepted at sign-in when `OWNER_PASSWORD` is set. CLI deployments exclude local `.env*` files; configure production credentials in Vercel.

## Run it

Requires Node.js 22+ and PostgreSQL 14+.

```sh
npm ci
cp .env.example .env
chmod 600 .env
# Set DATABASE_URL for a database the app owns.
# Generate distinct OWNER_KEY and SYNC_CRON_KEY values with openssl rand -hex 32.
npm run migrate
npm run dev
```

Open `http://127.0.0.1:3000` to view Favorites. Click **Owner sign in** to edit and sign in with `OWNER_PASSWORD`, or with `OWNER_KEY` if no separate password is configured. In production run `npm run build` then `npm start` behind HTTPS (the owner cookie is Secure in production). Keep `.env` private. Back up PostgreSQL and pause the scheduler before upgrades. Run `npm run migrate` before starting the new app and sync worker. Migrations are transactional and applied once. Migration `003_favorite_decks.sql` adds `is_favorite` defaulting to `false`; it does not rewrite or delete snapshots. To roll back the application, stop the new app and worker and leave the column intact. An older worker ignores favorite membership, so leave it stopped if the restriction must remain in force.

To require a shared password for read-only viewing, set `DEMO_OWNER_PASSWORD` and `OWNER_KEY` in `.env` and restart `npm run dev`. This disables owner sign-in. Unset `DEMO_OWNER_PASSWORD` and restart to restore public viewing and owner sign-in. Switching modes invalidates existing sessions from the other mode.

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

**Live refresh and profile discovery require authorization.** Moxfield's [Terms of Service](https://moxfield.com/help/terms) prohibit systematic collection without written permission. For direct access, set `MOXFIELD_DIRECT_PROFILE` to the account covered by that permission. The app uses the same first-party JSON read routes as Moxfield’s public site; it does not sign in, use browser cookies, bypass access errors, or make upstream writes. These first-party routes are not a published, versioned integration contract.

Direct discovery uses the public author search, checks ownership, and does not auto-track the results. Direct deck refresh for this workspace requires authorization for `Philthy_Mofo` and verifies the returned deck's owner. It reads the public `authorTags` map as deck-specific tags; private and owner-global tags are not available on this route. Apply `005_favorites_sync.sql` with `npm run migrate` before deploying code that syncs Favorites. It adds a nullable schedule clock only and can stay in place if the code is rolled back.

If Moxfield supplies a different endpoint, authentication scheme, or normalized owner feed, configure the applicable endpoint variables instead. A configured normalized URL takes precedence for that operation. A regular Moxfield profile or deck link is not a feed URL.

| Variable | Value |
| --- | --- |
| `MOXFIELD_DIRECT_PROFILE` | Authorized Moxfield username for direct public discovery and deck reads. Disabled by default. |
| `MOXFIELD_APPROVED_DECK_URL` | Optional approved normalized HTTPS GET URL template containing `{id}`. The feed must be scoped to decks owned by `Philthy_Mofo`; it takes precedence over direct deck reads. |
| `MOXFIELD_APPROVED_PROFILE_URL` | Optional approved HTTPS GET URL returning accessible authored-deck listings; `{profile}` expands to the username saved in **Add deck**. An endpoint without `{profile}` is pinned to `Philthy_Mofo`. |
| `MOXFIELD_APPROVED_TOKEN` | Optional bearer token for the approved feed. Never sent to the browser. |
| `MOXFIELD_APPROVED_USER_AGENT` | Optional identifier supplied or approved by the source operator. |
| `MOXFIELD_MIN_REQUEST_INTERVAL_MS` | Minimum spacing between request starts; 100–60,000 ms. Default: 1,500 ms. |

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
- **Card types:** Creatures, Sorceries, Instants, Artifacts, Enchantments, and Lands are visible by default and can be toggled under **More columns → Card Types**. Counts are by primary-deck copy; an artifact creature counts in both columns. `0` is a verified zero; missing type metadata makes the deck’s type counts unavailable.
- **Tag scores and counts:** In **Manage favorites → Settings → Scoring rules**, edit the per-copy points for Draw, Ramp, Removal, and Protection. Rules match whole tags after trimming, Unicode NFC normalization, and case-insensitive comparison; `Ramp` and `Ramp-` are distinct. When several configured tags match a card in one role, only the highest weight applies to its copies. Plan and Flavor count copies without weights. The default Plan mapping `P-` matches tags starting with `P-` (such as `P-Counters` or `P-Exile`); the default Flavor mapping `F-` matches tags starting with `F-`. Other mapped labels match exactly. Each copy counts at most once per role, even if several tags match. Empty rules or incomplete tag coverage are **unavailable**; verified coverage without a match is **0**. Click a score or count to see the saved labels and contributors. Saving rules recalculates from existing snapshots without syncing.
- **Win Cons:** The comparison and CSV show weighted points: `Win Con` is 1 point per copy and `Win Con-` is 0.5 by default. When both tags match, the higher weight applies once per copy and the breakdown flags the overlap. Edit the weights under **Scoring rules**. The optional unweighted **Win Conditions** mapping remains separate.
- **Estimated Power:** `(Draw + 0.9 × Ramp + 0.8 × Removal + 0.7 × Protection + Plan + 0.75 × Flavor + 1.5 × Win Cons + Lands) × (5 + deck MV − mean Favorites MV)`. The formula uses the dashboard’s weighted role scores, not the separate Vegetables tag count. Both mana values exclude lands, and the mean uses all favorites with a known mana value regardless of table filters. The table and CSV display rounded integers; sorting and the filtered median use unrounded scores. A missing input makes the score unavailable.
- **Deck price (USD):** Use a timestamped provider total only if it covers every selected printing and finish on the primary deck. Direct sync prefers Moxfield’s TCGplayer Market quotes, then Scryfall for the same printing and finish. If an exact foil quote is unavailable, use a labeled nonfoil quote for the same printing, with TCGplayer preferred. Etched quotes do not use this fallback. Imports without Moxfield quotes use Scryfall. Click a saved price to see vendors, quote date, coverage, and unpriced copies. Missing quotes are omitted, never treated as free. CSV retains the coverage warning. Existing snapshots retain their saved quotes and vendors until the next successful sync.
Use **Price source** to switch the dashboard, deck details, and CSV between TCGplayer Market and Card Kingdom. The choice is saved in the browser. Direct refreshes save both vendors when available; Card Kingdom totals never use TCGplayer or Scryfall quotes. Refresh older snapshots to populate any missing vendor quotes.

In **Price details**, the top-five concentration ranks saved printing/finish entries by unit price × copies in the selected market. Its share uses only the priced subtotal, with copy coverage shown separately. A provider total without per-card contributions cannot show concentration.
- **Mana curve and averages:** Use saved per-card mana values × quantity. The default excludes lands from both the numerator and denominator; add **Avg. Mana Value (With Lands)** under **More columns**. With lands uses their actual mana values, including zero when known. Missing required metadata makes the corresponding average and curve unavailable. Click either average for the same scope’s curve (bins 0–6 and 7+; fractional values use the lower bin). Split cards and rooms use the card’s combined mana value; Adventure and front/back cards use the canonical deck mana value. Reversible cards require an identified face or matching face metadata.

### Comparison scope

Search (name or strategy), commander color identity, and sync status filter the favorite set. **Favorites overview** starts with the mana devotion pie (share of mana symbols from decks with complete costs, not commander color identity) and color leaders, followed by combined deck price, unweighted mean of known per-deck mana averages excluding lands, and median primary-deck land copies. Coverage notes appear when available values represent only part of the filtered set. **Typical mana curve** shows the median copy count per mana-value bin, excluding lands, for matching decks with complete curves.

Inside **Typical mana curve**, select one to four favorites and a role to see weighted points by saved mana value, with lands and unknown values shown separately. Open a bucket’s points to see the matched tags and the weight applied per copy. The mana value 0–2 share uses all of that deck’s role points as its denominator; it does not predict when a card can be played.

**Deck overlap** compares each pair of checked favorites by distinct saved card names. The percentage is shared names divided by all distinct names across the pair. Verified basic lands are excluded unless you turn them on; other lands and cards with unknown types still count.

**Favorite cards** ranks nonlands found in at least two matching favorites, counting each deck once regardless of copies or printings. Missing card types or incomplete primary boards can hide matches. Deck selection, table sorting, and visible columns do not change the results.
Thumbnails show one saved printing per card and appear after its snapshot is refreshed or imported. Hover over a thumbnail for a larger preview. Image files load directly from Scryfall’s CDN.

**Color leaders** shows which matching decks have the highest share of each colored pip among their own colored pips. Ties are shown; decks with incomplete costs or no colored pips do not qualify. Sort the devotion columns to compare raw pip counts instead.

The table and CSV summarize copy counts, mana pips, and tag scores with medians, including verified zeros and excluding unavailable values. The table tints those cells relative to the matching median, not deck quality. Mana values still use means, and the combined price sums known deck prices. Shared copies count in each deck; the total is not collection value. Selecting 2–4 favorites compares them against all matching favorites without changing the overview or summary. If a filter hides a checked deck, it clears that deck’s selection.

The default table and unparameterized CSV show deck name, identity, price, mana value without lands, all six card type counts, then core role scores and counts. Table headers use short labels where space is tight; tooltips, the column picker, and CSV keep full names. The table summary shows values only; **Metric definitions & coverage** explains the calculations. **More columns** toggles card types and adds snapshot details, mana value with lands, advanced tags, and devotion. **Export CSV** uses the active filters and visible columns; sorting does not change the export or any summary.

## Checks

```sh
npm run typecheck
npm run build
TEST_DATABASE_URL=postgresql://localhost/deck_ledger_test npm test
```

Use a disposable PostgreSQL database for integration tests. Each creates and drops its own isolated schema. The sync test verifies migration defaults, snapshot preservation, and scheduler authentication with a synthetic approved feed; it never calls Moxfield. The export test sends the dashboard’s filtered CSV request through the real route and checks rows, columns, totals, and coverage. Without `TEST_DATABASE_URL`, both PostgreSQL integration tests are skipped.
