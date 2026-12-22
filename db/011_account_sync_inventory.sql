-- Additive rollout: snapshots and manual imports are never rewritten or deleted.
-- Rollback: deploy the previous application, leaving these additive columns/tables in place.
ALTER TABLE account_decks
  ADD COLUMN remote_present boolean NOT NULL DEFAULT false,
  ADD COLUMN roster_revision text,
  ADD COLUMN remote_revision text;
UPDATE account_decks SET remote_present = true WHERE remote_favorite;

ALTER TABLE account_workspaces
  ADD COLUMN sync_pins_loaded boolean NOT NULL DEFAULT false,
  ADD COLUMN sync_page integer NOT NULL DEFAULT 1,
  ADD COLUMN sync_total_pages integer,
  ADD COLUMN sync_total_results integer,
  ADD COLUMN sync_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN sync_error boolean NOT NULL DEFAULT false,
  ADD COLUMN last_sync_at timestamptz;

-- Runs created by an older binary must rebuild a complete inventory before reconciliation.
UPDATE account_workspaces SET sync_roster_loaded = false, next_sync_at = NULL,
  next_auto_sync_at = NULL;

CREATE TABLE account_sync_inventory (
  user_id text NOT NULL REFERENCES account_workspaces(user_id) ON DELETE CASCADE,
  profile text NOT NULL,
  sync_run uuid NOT NULL,
  id text NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  name text,
  revision text,
  pinned boolean NOT NULL DEFAULT false,
  observed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id, profile, sync_run, id)
);
CREATE INDEX account_workspaces_sync_due ON account_workspaces (next_sync_at, next_auto_sync_at);
