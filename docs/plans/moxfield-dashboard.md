# Moxfield dashboard implementation plan

Plan role: configured `modelRoles.plan`. The workspace starts with no application. No Google Sheet, screenshot, or approved Moxfield API contract is available. Use first-party deck pages and exports for evidence, not unattended scraping.

1. Define the deck/card snapshot and access contract. Distinguish unavailable fields from known empty values. Build the owner export path first; cover only syntax with evidence and require explicit owner confirmation before treating missing tags as zero.
2. Build a single-owner Next.js/TypeScript app with TanStack Table and PostgreSQL. Authenticate all dashboard reads, exports, mutations and schedule changes. Keep only explicitly tracked decks in comparisons; discovery is independent.
3. Store snapshots atomically, separate local strategy and retained owner exports, and protect refresh operations with a database advisory lock. A host cron independently invokes the authenticated scheduler endpoint; the database owns the configurable interval. Use an opt-in approved source contract only and honor rate limiting centrally.
4. Deliver comparison, source-labelled color distribution, summary, CSV, tag mappings and per-card contributors. Leave unresolved Sheet columns and rules unavailable; do not infer them from screenshot descriptions.
5. Verify the actual dashboard and integration with an isolated PostgreSQL database. Cover deduplication, removal, pause, tag coverage and overlaps, scheduling, and snapshot preservation. Document authorization, export, cron and exactly what requires the Sheet or Moxfield approval.

Design: use an ink-blue tournament ledger on a pale blue-gray canvas, a serif headline paired with a compact geometric sans and monospaced tabular utility text, and a five-color analysis strip. Keep the comparison grid and source status as the primary work surfaces.
