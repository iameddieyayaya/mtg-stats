# Connected workspace sync and dashboard

## Scope

All connected handles use the authorized Moxfield public API adapter. Deck Ledger never takes a Moxfield password, assumes ownership from a profile string, or reads private decks. A public deck must belong to the connected handle at both discovery and snapshot fetch. Manual exports remain account-scoped.

## Durable path

1. Connecting a handle queues work in PostgreSQL before redirecting. The web action can start a bounded server-side tick after sending the response; browser refreshes only read state.
2. The shared Moxfield worker pages and validates a public author roster and the pinned Favorites set. Publish a roster only after pagination validates, preserve manually imported favorites, and do not carry late writes across profile switches. Skip full snapshots for proven unchanged revisions until the periodic recheck. Missing trustworthy revisions force a normal refresh.
3. PostgreSQL owns the cursor, retry schedule, effort budgets, and workspace isolation. The Vercel Schedule drains the queue every 15 minutes; each profile defaults to daily refresh. An optional minute scheduler on a Node host drains large backlogs faster.
4. Saved snapshot changes feed the analyzer outbox; scoped hash jobs, provider rate/lease tables and revocable per-workspace settings stay separate. Both live providers default on for existing and new workspaces after migration `013`; only the independently enabled sandboxed Chromium worker can run live submissions. The web process never launches Playwright.

## Presentation

Use the existing dark tokens, bold workspace heading, unobtrusive status and narrow controls. Comparison precedes contextual analytics. Unconnected, initial sync and genuinely empty states replace empty tables. Personal decks have separate All decks and Favorites views; their analytics still use the existing role weights and the saved Favorites mana baseline. Consent and any manual analyzer actions sit behind one settings trigger.

## Rollout and proof

Apply additive migrations in deploy order before starting updated code. Roll back code without dropping scheduling data or snapshots. Preserve the legacy demo/auth boundaries and leave external providers off unless independently configured. Use an isolated PostgreSQL database and synthetic first-party/public browser fixtures for typecheck, sync transitions, analyzer events, CSV scoping and browser verification at desktop and narrow widths. No real upstream calls are needed for acceptance proof.
