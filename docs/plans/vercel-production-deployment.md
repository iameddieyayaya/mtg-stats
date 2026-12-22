# Deck Ledger production deployment runbook

**Approval required.** The preflight below used read-only PostgreSQL transactions, Vercel metadata and schedule history, the public sign-in page, and local fixture checks. It did not apply a migration, change a Vercel setting, invoke a production job, start OAuth, or deploy.

## What preflight established

| Check | Result |
| --- | --- |
| Vercel target | `deck-ledger-demo` in `iameddieyayayas-projects`, canonical `https://deck-ledger-demo.vercel.app`, current deployment `dpl_HezgxNqZndRDCPFE1rAXKgKheVH2`. No Vercel Git integration was reported. Project still displays Node 22.x; the release manifest’s `engines.node: 26.x` overrides it for the new build and functions. |
| Vercel scheduling | Active Hobby with Fluid Compute in `iad1`. The active production Schedules inventory contains the existing weekly `moxfield-sync` POST, not the new `moxfield-account-sync` schedule. The last five listed weekly executions succeeded at the scheduler level. The new static schedule must appear after promotion. |
| Database | Verified direct TLS connection to Neon PostgreSQL 18.7; migrations `001`–`009` are present and `010`–`012` are pending. The migration role owns the affected tables/view and can create in `public`. One eligible connected workspace, no active account job, no personal deck records or imports, eight legacy decks, one existing Google-linked account, and no live analyzer consents. |
| Google | Production renders **Continue with Google** and has both Google keys. Their values and Google Cloud’s callback settings are not visible in the metadata. The OAuth flow was not started; complete it on the canonical domain after promotion. |
| Authorization | A Node 26 local check verified that a missing secret, missing authorization, a wrong scheme, and a wrong bearer token all return `401` before touching the database. The valid fixture token was recognized. Do not infer that the not-yet-deployed account route has been tested in production. |
| Analyzers | No production mode/approval variables are registered for either provider. Off is the default; no browser worker is required for this release. Keep them explicitly off when staging. |

## Migration review

| Migration | Effect and rollback implications |
| --- | --- |
| `010_account_auto_sync.sql` | Adds nullable `next_auto_sync_at`. Old code can ignore it. |
| `011_account_sync_inventory.sql` | Adds inventory membership, revisions, retry/progress and timestamp fields; backfills `remote_present` for saved remote favorites, creates staging and a due index. Resets workspace due timestamps to `NULL` and invalidates any old roster cursor so the first new scheduler tick enrolls existing valid profiles without reconnecting. Does not delete or rewrite snapshot payloads, imports, accounts, or legacy deck rows. Future validated syncs can hide decks that are no longer public/present; imported fallback remains saved. |
| `012_account_inventory_analyzers.sql` | Replaces the analyzer view without changing its column contract, adds a presence trigger, and backfills outbox entries only for eligible snapshots with existing consent. It changes analyzer eligibility semantics even if rolling back app code, so keep both providers and any browser workers off during rollout or rollback. No deletion of scores or consents. |

`scripts/migrate.mjs` applies all pending files in one PostgreSQL transaction with a transaction advisory lock and migration ledger. DDL locks can briefly wait/block; pause or drain writers first, run one migrator with a short lock timeout, and verify the ledger after commit. Do not rely on individual `Applied` messages: they are emitted before `COMMIT`. Avoid running old and new account workers against the same database after cutover; additive schema compatibility is not a mixed-worker guarantee.

## Production settings

| Setting | Action |
| --- | --- |
| `DATABASE_URL` | Present; runtime can use Neon’s pooled TLS URL. Use Neon’s **direct** URL for the backup/migration. Replace the database credential previously shared in chat; never paste the replacement into chat or command history. |
| `BETTER_AUTH_URL` | Present, marked sensitive. Confirm it is exactly `https://deck-ledger-demo.vercel.app`. In Google Cloud, verify `https://deck-ledger-demo.vercel.app/api/auth/callback/google` is an authorized redirect URI. Do not add a one-off staged deployment hostname. |
| `BETTER_AUTH_SECRET` | Present, sensitive. Keep the current value; the code requires 32+ characters and uses it for existing OAuth tokens/sessions. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Both present, sensitive. Preserve the current OAuth client. |
| `CRON_SECRET` | Present, sensitive. Preserve the working secret if possible; code requires at least 32 characters. Vercel sends it as a bearer token; a host’s separate `SYNC_CRON_KEY` is not a substitute for Vercel. |
| `MOXFIELD_ACCOUNT_SYNC_MINUTES` | Not set. Code defaults to `1440`; set `1440` explicitly in Production. The dispatcher ticks every 15 minutes but normally refreshes a profile once per UTC day. |
| `EDH_POWER_LEVEL_MODE`, `EDHCHECK_MODE` | Set both to `off` and leave `*_BROWSER_APPROVED` unset. Do not run `analyzers:worker`. No production mock scores. |
| Existing legacy settings | Preserve `OWNER_KEY`, `OWNER_PASSWORD`, and `MOXFIELD_DIRECT_PROFILE`; the last one applies only to the legacy owner dashboard. All personal profiles use the public adapter without a feature flag or allowlist. `MOXFIELD_MIN_REQUEST_INTERVAL_MS` defaults to 1500; do not lower it for rollout. |
| `RESEND_API_KEY`, `AUTH_EMAIL_FROM` | Both absent; optional for email/password. No change needed for the existing Google release. |

## Commands — only after approval

1. Make an immutable, reviewed release commit that includes the currently untracked migrations/routes and Node 26 files. Do not deploy the dirty worktree or archive its current `HEAD` blindly. Review all staged files; keep credentials out of Git and the upload. Use [PostgreSQL 18 or newer tools](https://www.postgresql.org/docs/18/app-pgdump.html) for the logical backup; a PostgreSQL 14 `pg_dump` cannot back up this server. Create a pre-release Neon restore point or snapshot as permitted by the Neon plan, and retain an encrypted logical backup outside the repo.
2. In a maintenance window coordinate rotating the exposed credential and updating Production `DATABASE_URL`. Preserve the auth and scheduler secrets. **Once the old DB password is invalid, the existing deployment ID is not a usable rollback target.** Rebuild the current known-good production artifact from source with the replacement secret and smoke-test it before promoting the feature release. If the old source cannot be rebuilt or verified, stop; do not rotate and deploy blindly in one step. For a previous source upload (not `--prebuilt`), the CLI rebuild is `vercel redeploy dpl_HezgxNqZndRDCPFE1rAXKgKheVH2 --environment production --scope iameddieyayayas-projects`; otherwise recreate it from the known-good source. Record the resulting **Current** healthy deployment ID as `ROLLBACK_ID`. Restrict production access during the rotation window if needed.

From the repository, in Bash, set `RELEASE_SHA` to the reviewed commit and `PROD_DB_ENV_FILE` to the `0600` local file holding the **current** production `DATABASE_URL` after any rotation. The helper accepts the matching Neon direct URL or derives it from the known Neon `-pooler` hostname without displaying credentials. Use the absolute path to PostgreSQL 18+ tools in `PG_BIN`.

On this workstation `pg_dump` on PATH is 14.24 and cannot back up PostgreSQL 18. Provision an 18+ client before the window (for example, `brew install postgresql@18` and `export PG_BIN="$(brew --prefix postgresql@18)/bin"`), or run from an approved host with matching tools. Rehearse the migration and backup restore on a disposable database or Neon branch; `pg_restore --list` checks the archive directory, not a full restore.

```bash
set -euo pipefail
umask 077
: "${RELEASE_SHA:?Set to the approved release commit}"
: "${PROD_DB_ENV_FILE:?Set to the protected production env file}"
: "${PG_BIN:?Set to the PostgreSQL 18+ bin directory}"
SCOPE=iameddieyayayas-projects
export VERCEL_ORG_ID=team_w4e6T8tWlOh2lonQnRhsDuwk
export VERCEL_PROJECT_ID=prj_vGgq1YpzQP4A2OcabQ31FrdTjlgo
export PROD_DB_ENV_FILE PG_BIN

RELEASE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/deck-ledger-release.XXXXXX")
git archive "${RELEASE_SHA}^{commit}" | tar -xf - -C "$RELEASE_DIR"
cd "$RELEASE_DIR"
test -f db/012_account_inventory_analyzers.sql
test -f app/api/sync/scheduled/accounts/route.ts
nvm use
node -e 'if (process.versions.node.split(".")[0] !== "26") process.exit(1)'
"$PG_BIN/pg_dump" --version
npm ci --no-audit --no-fund

vercel env add MOXFIELD_ACCOUNT_SYNC_MINUTES --environment production --value 1440 --force --yes --scope "$SCOPE"
vercel env add EDH_POWER_LEVEL_MODE --environment production --value off --force --yes --scope "$SCOPE"
vercel env add EDHCHECK_MODE --environment production --value off --force --yes --scope "$SCOPE"
```

Immediately before migrating, pause both old schedules if present, any host sync runner and any analyzer worker; let in-flight writes settle. The current production inventory has only the weekly schedule. Recheck actual state rather than treating a missing schedule as an error during this step.

```bash
vercel schedules disable moxfield-sync --environment production --scope "$SCOPE"
BACKUP="$HOME/deck-ledger-pre-release-$(date -u +%Y%m%dT%H%M%SZ).dump"
export BACKUP
prod_db() {
  node --input-type=module - "$1" <<'JS'
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { join } from 'node:path';
import pg from 'pg';

const mode = process.argv[2];
const { DATABASE_URL } = parseEnv(readFileSync(process.env.PROD_DB_ENV_FILE, 'utf8'));
const url = new URL(DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname.endsWith('.neon.tech')) {
  throw new Error('Expected the verified Neon production URL.');
}
url.hostname = url.hostname.replace(/-pooler\./, '.');
url.searchParams.set('sslmode', 'verify-full');
if (mode === 'backup') {
  const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: 'system', PGCHANNELBINDING: 'require', PGCONNECT_TIMEOUT: '10' };
  const child = spawnSync(join(process.env.PG_BIN, 'pg_dump'),
    ['--format=custom', '--lock-wait-timeout=5s', '--file', process.env.BACKUP], { env, stdio: 'inherit' });
  process.exitCode = child.status ?? 1;
} else if (mode === 'migrate') {
  url.searchParams.set('options', '-c lock_timeout=5s -c statement_timeout=60s');
  const child = spawnSync(process.execPath, ['scripts/migrate.mjs'], {
    env: { ...process.env, DATABASE_URL: url.href }, stdio: 'inherit',
  });
  process.exitCode = child.status ?? 1;
} else if (mode === 'verify') {
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  const required = ['010_account_auto_sync.sql', '011_account_sync_inventory.sql', '012_account_inventory_analyzers.sql'];
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL statement_timeout = 5000');
    const applied = await client.query('SELECT name FROM deck_ledger_migrations WHERE name = ANY($1::text[]) ORDER BY name', [required]);
    if (applied.rowCount !== required.length) throw new Error('Missing production migration ledger entries.');
    const { rows } = await client.query(`SELECT count(*)::int AS connected,
      count(*) FILTER (WHERE next_auto_sync_at IS NULL AND next_sync_at IS NULL)::int AS first_tick_eligible,
      count(*) FILTER (WHERE sync_run IS NOT NULL)::int AS running,
      count(*) FILTER (WHERE last_sync_at IS NOT NULL)::int AS synced,
      count(*) FILTER (WHERE sync_error)::int AS failed,
      (SELECT count(*)::int FROM account_decks WHERE remote_snapshot IS NOT NULL) AS saved_remote,
      (SELECT count(*)::int FROM account_decks WHERE imported_snapshot IS NOT NULL) AS saved_imports
      FROM account_workspaces`);
    console.log(JSON.stringify({ migrations: applied.rows.map(row => row.name), ...rows[0] }));
  } finally { await client.end(); }
} else throw new Error('Expected backup, migrate, or verify.');
JS
}

prod_db backup
"$PG_BIN/pg_restore" --list "$BACKUP" >/dev/null
prod_db migrate
prod_db verify
```

Before the new schedule runs, `first_tick_eligible` should match the eligible connected workspaces (one at preflight). Compare the saved-row counts to the preflight or a newer immediately pre-migration baseline. The restore point and backup must be retained, not restored over production as a routine rollback.

```bash
CANDIDATE=$(vercel deploy --prod --skip-domain --yes --scope "$SCOPE")
vercel inspect "$CANDIDATE" --scope "$SCOPE"

# The staged URL uses production configuration. No sign-in or legitimate scheduler invocation there.
vercel curl "$CANDIDATE/sign-in" --scope "$SCOPE" -- --fail --silent --show-error | grep -F 'Continue with Google' >/dev/null
for auth in '' 'Authorization: Bearer invalid-smoke-test-token'; do
  headers=(); [ -z "$auth" ] || headers=(-H "$auth")
  status=$(vercel curl "$CANDIDATE/api/sync/scheduled/accounts" --scope "$SCOPE" -- \
    -X POST "${headers[@]}" --silent --show-error -o /dev/null -w '%{http_code}')
  test "$status" = 401
done

vercel promote "$CANDIDATE" --yes --scope "$SCOPE"
vercel schedules list --environment production --json --scope "$SCOPE"
# Re-enable the weekly job if it remains paused; verify the new account schedule is active.
vercel schedules enable moxfield-sync --environment production --scope "$SCOPE"
vercel schedules executions list moxfield-account-sync --environment production --since 2h --json --scope "$SCOPE"
```

## Post-deployment smoke test

1. Confirm the canonical hostname serves the promoted deployment and the build uses Node 26. In Vercel **Observability → Schedules**, confirm active `moxfield-account-sync`, `*/15 * * * *`, `POST /api/sync/scheduled/accounts`, and preserve the weekly schedule. Check the next account execution’s function response is `200`, not just that the schedule was triggered. Hobby has up to 15 minutes of firing jitter. Verify no `401`, `504`, or sustained `busy`/`limited` outcomes. Repeat the staged unauthorized probes against the canonical URL; expect `401` for each and no sync activity.
2. With an authorized test user, sign in via Google on the canonical hostname, land on `/dashboard`, preserve the same account/workspace, and sign out and sign in again. In a signed-out tab, verify `/dashboard` redirects and `/api/dashboard/export` returns `401`. Do not switch the only existing profile just to test onboarding.
3. Let the already-connected workspace sync without reconnecting or clicking refresh. It should move from eligible/pending through a valid snapshot to a non-null `last_sync_at` and cleared `sync_run`. On a **separate test account**, connect a known small public Moxfield profile (one or two decks plus pinned Favorites), close the tab, and check later that both collections populated. Manual refresh is optional, not the success criterion. Use read-only job/status aggregates and the scheduler history to distinguish no work, a partial tick, and a real failure.
4. Compare a known deck’s public Moxfield card quantities and exact tags against **All decks**, **Favorites**, detail view and CSV. Check deck count and pins, one weighted role calculation, average mana value without lands, and a modal double-faced card with a land back: one deck copy, one land contribution, front-face MV. Compare two decks and sort a metric. Change one public test deck or tag and verify the next due sync updates the metric while another unchanged revision avoids a full refetch. Never test against private or other users’ decks without permission.
5. Check private deck and CSV access from a different test account. Confirm analyzer columns/scores are absent, no real or mock calls are made, and the public demo remains separate. Inspect the **Vercel** and **Neon** usage dashboards after the first run and after a day.

## Capacity, limits, and cost

- This uses [Vercel Schedules](https://vercel.com/docs/schedules/configuration), not legacy GET Cron Jobs. [Hobby limits](https://vercel.com/docs/schedules/limits) allow the two schedules and the 15-minute cadence; 2,880 account ticks plus 4–5 legacy ticks in 30 days fit the 5,000-run team cap before other/manual runs. [Fluid Compute](https://vercel.com/docs/functions/configuring-functions/duration) allows 300 seconds on Hobby; the account route declares 150 seconds. The worker starts no new step after its 30-second budget, caps each invocation at 20 steps and each workspace at seven. A step already underway can overrun the soft budget. Moxfield has a 15-second timeout, and changed decks may need up to four 10-second Scryfall batches. The next tick reclaims incomplete work from the stored roster/page/deck checkpoint; valid completed steps are not repeated, but an interrupted fetch can be retried.
- Shared PostgreSQL transaction locking and persisted request spacing prevent concurrent Moxfield fetches and apply `Retry-After` on `429`. Transient profile failures retry with 5-minute exponential backoff capped at six hours. Per-deck `403`/`404` currently hides the remote copy without deleting the snapshot; stop and investigate widespread `403`s instead of assuming all decks were removed. Successful roster reconciliation requires validated full pagination. Browser status refresh reads the database; it does not invoke Moxfield. A once-a-minute Node worker is optional for larger backlogs. On the Vercel schedule alone, an initial 100-deck workspace needs at least 15 ticks at seven steps per tick (roughly four hours); one pre-existing workspace has unknown upstream deck count.
- Each due profile needs one Favorites call and one or more 100-row author pages; only new, changed, missing-revision or seven-day-recheck decks need full deck calls. Revision caching avoids repeated upstream fetches, not per-deck DB reads/updates or aggregate progress counting. The dashboard loads full snapshots and re-renders about every minute per visible idle tab or every eight seconds while active; counts and analyzer consent settings are separate reads. These are likely costs at scale, not measured regressions. Watch query volume, CPU time, response size and Neon egress before changing polling, materializing metrics or adding a worker.
- [Vercel Hobby](https://vercel.com/docs/plans/hobby) is $0 for eligible non-commercial use within included quotas; the new schedule’s path invokes a function on each tick. Check shared plan quotas rather than assuming runtime is free under load. [Pro](https://vercel.com/pricing) starts at $20/month plus applicable usage; no upgrade is required for this cadence alone. [Neon](https://neon.com/pricing) plan/actual use was not verified: Free includes 100 CU-hours and 1 GB Postgres storage per project. With 0.25 CU and five-minute idle suspend, 96 otherwise idle wakeups/day alone are roughly 60 CU-hours per 30 days, before normal traffic and job runtime (and less where they overlap). At Launch pricing that scenario is about $6.36 in compute plus storage/other usage. With both analyzers off, no Chromium worker or paid service is required for this rollout.

The Vercel billing query returned no cost data for the inspected seven-day period; that is not evidence of zero usage. Check remaining schedule and Function quota headroom in the dashboard before the rollout.

## Rollback

Trigger rollback for sustained scheduler `401`/`504`, wrong account scoping, missing eligible public decks, broken Google OAuth, or materially incorrect metrics. Pause the new account schedule and optional host workers and let running functions drain; promotion does not cancel an in-flight function. On Hobby, the immediately previous Current deployment is the Instant Rollback target. Use the last verified ID with **still-valid** environment credentials:

```bash
: "${ROLLBACK_ID:?Set to the last healthy deployment with valid database credentials}"
vercel schedules disable moxfield-account-sync --environment production --scope "$SCOPE"
vercel rollback "$ROLLBACK_ID" --yes --scope "$SCOPE"
vercel inspect "$ROLLBACK_ID" --scope "$SCOPE"
vercel schedules list --environment production --json --scope "$SCOPE"
```

Confirm the canonical URL, sign-in and weekly schedule are healthy. Keep migrations and data in place; do not drop columns, triggers or tables. Do not restart a worker with the wrong application version or old credentials. If a restore is needed for confirmed data corruption, restore into a separate Neon branch, validate/compare, and get separate approval before switching production or replacing any rows. Vercel rollback reuses the older deployment’s frozen variables, not current project settings; never roll back to a deployment with the revoked database password.

## Release record — 2026-12-22

- **Current:** `dpl_4Aah5P2yQBPquTyhcpCmp72SN1NH` at [deck-ledger-demo.vercel.app](https://deck-ledger-demo.vercel.app/), Node.js 26. **Rollback:** `dpl_3Zc41tnCDBpVfrkKqwSb5fPF8vc1`; do not roll back to the earlier deployment with the revoked database password.
- Verified a full restore of the encrypted pre-migration backup in disposable PostgreSQL before applying `010`–`012`. Counts were unchanged by migration. Rotated the production database password, verified the replacement on direct and pooled connections, and confirmed the previous password is rejected on a new connection.
- Both production schedule definitions are active. The 15-minute account schedule completed the existing profile’s initial sync across four successful executions: 20 public deck snapshots, no failed or pending sync, and no external analyzer jobs.
- Read-only analytics spot check on all 20 saved snapshots passed for primary copy counts, land counts including 13 modal land copies, nonland average mana value, and weighted removal.
- Production smoke checks passed for the public comparison table, Google sign-in page, signed-out dashboard redirect, and missing/invalid scheduler bearer tokens returning `401`. Interactive Google login and authenticated dashboard/CSV review remain manual checks.
- EDH Power Level and EDHcheck were off in this release. For the Vercel analyzer schedule and its sandbox requirement, see [Vercel analyzer worker](../../README.md#vercel-analyzer-worker).
