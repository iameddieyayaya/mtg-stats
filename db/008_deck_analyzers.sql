-- Additive migration. The previous application can keep reading and writing snapshots.
CREATE TABLE analyzer_consents (
  scope_key text NOT NULL,
  provider text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('mock', 'live')),
  account_user_id text REFERENCES account_workspaces(user_id) ON DELETE CASCADE,
  profile text,
  granted_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((account_user_id IS NULL AND profile IS NULL AND scope_key = 'legacy') OR
    (account_user_id IS NOT NULL AND profile IS NOT NULL AND scope_key = 'account:' || account_user_id || ':' || profile)),
  PRIMARY KEY (scope_key, provider, mode)
);
CREATE INDEX analyzer_consents_account ON analyzer_consents (account_user_id) WHERE account_user_id IS NOT NULL;

-- Snapshot writes only record a deduplicated change, not a copy of the decklist.
CREATE TABLE analyzer_changes (
  scope_key text NOT NULL,
  deck_id text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  force boolean NOT NULL DEFAULT false,
  PRIMARY KEY (scope_key, deck_id)
);
CREATE INDEX analyzer_changes_order ON analyzer_changes (changed_at, scope_key, deck_id);

-- A job also serves as the scoped content-addressed result cache.
CREATE TABLE analyzer_jobs (
  scope_key text NOT NULL,
  provider text NOT NULL,
  mode text NOT NULL,
  deck_hash text NOT NULL CHECK (deck_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'analyzing', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  lease_until timestamptz,
  lease_token uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  score double precision CHECK (score BETWEEN 1 AND 10),
  breakdown jsonb CHECK (jsonb_typeof(breakdown) = 'array'),
  error text,
  CHECK ((status = 'analyzing') = (lease_until IS NOT NULL AND lease_token IS NOT NULL)),
  CHECK ((lease_until IS NULL) = (lease_token IS NULL)),
  CHECK (status <> 'completed' OR (completed_at IS NOT NULL AND breakdown IS NOT NULL)),
  PRIMARY KEY (scope_key, provider, mode, deck_hash),
  FOREIGN KEY (scope_key, provider, mode) REFERENCES analyzer_consents ON DELETE CASCADE
);
CREATE INDEX analyzer_jobs_pending ON analyzer_jobs (provider, mode, next_attempt_at) WHERE status = 'pending';
CREATE INDEX analyzer_jobs_leases ON analyzer_jobs (provider, mode, lease_until) WHERE status = 'analyzing';

CREATE TABLE analyzer_targets (
  scope_key text NOT NULL,
  provider text NOT NULL,
  mode text NOT NULL,
  deck_id text NOT NULL,
  deck_hash text NOT NULL,
  previous_hash text,
  PRIMARY KEY (scope_key, provider, mode, deck_id),
  FOREIGN KEY (scope_key, provider, mode, deck_hash) REFERENCES analyzer_jobs ON DELETE CASCADE
);
CREATE INDEX analyzer_targets_job ON analyzer_targets (scope_key, provider, mode, deck_hash);

-- Limit provider requests across all processes, not only within a worker tick.
CREATE TABLE analyzer_provider_rate (
  provider text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('mock', 'live')),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, mode)
);

CREATE INDEX analyzer_workspace_key ON account_workspaces (('account:' || user_id || ':' || profile));

CREATE VIEW analyzer_saved_decks AS
  SELECT 'legacy'::text AS scope_key, id AS deck_id, is_favorite,
    coalesce(remote_snapshot, imported_snapshot) AS snapshot
  FROM tracked_decks WHERE is_favorite
  UNION ALL
  SELECT 'account:' || w.user_id || ':' || w.profile, d.id, true,
    coalesce(d.remote_snapshot, d.imported_snapshot)
  FROM account_workspaces w JOIN account_decks d ON d.user_id = w.user_id AND d.profile = w.profile
  WHERE d.manual_favorite OR d.remote_favorite;

CREATE FUNCTION analyzer_note_deck_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workspace_key text;
  changed_id text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed_id := OLD.id;
    IF TG_TABLE_NAME = 'tracked_decks' THEN workspace_key := 'legacy';
    ELSE workspace_key := 'account:' || OLD.user_id || ':' || OLD.profile;
    END IF;
  ELSE
    changed_id := NEW.id;
    IF TG_TABLE_NAME = 'tracked_decks' THEN workspace_key := 'legacy';
    ELSE workspace_key := 'account:' || NEW.user_id || ':' || NEW.profile;
    END IF;
  END IF;
  INSERT INTO analyzer_changes (scope_key, deck_id)
    SELECT workspace_key, changed_id WHERE EXISTS (SELECT 1 FROM analyzer_consents WHERE scope_key = workspace_key)
    ON CONFLICT (scope_key, deck_id) DO UPDATE SET changed_at = now();
  RETURN NULL;
END;
$$;

CREATE TRIGGER analyzer_legacy_deck_membership AFTER INSERT OR DELETE ON tracked_decks
  FOR EACH ROW EXECUTE FUNCTION analyzer_note_deck_change();
CREATE TRIGGER analyzer_legacy_deck_snapshot AFTER UPDATE OF remote_snapshot, imported_snapshot, is_favorite ON tracked_decks
  FOR EACH ROW WHEN (coalesce(OLD.remote_snapshot, OLD.imported_snapshot) IS DISTINCT FROM coalesce(NEW.remote_snapshot, NEW.imported_snapshot)
    OR OLD.is_favorite IS DISTINCT FROM NEW.is_favorite)
  EXECUTE FUNCTION analyzer_note_deck_change();
CREATE TRIGGER analyzer_account_deck_membership AFTER INSERT OR DELETE ON account_decks
  FOR EACH ROW EXECUTE FUNCTION analyzer_note_deck_change();
CREATE TRIGGER analyzer_account_deck_snapshot AFTER UPDATE OF remote_snapshot, imported_snapshot, manual_favorite, remote_favorite ON account_decks
  FOR EACH ROW WHEN (coalesce(OLD.remote_snapshot, OLD.imported_snapshot) IS DISTINCT FROM coalesce(NEW.remote_snapshot, NEW.imported_snapshot)
    OR (OLD.manual_favorite OR OLD.remote_favorite) IS DISTINCT FROM (NEW.manual_favorite OR NEW.remote_favorite))
  EXECUTE FUNCTION analyzer_note_deck_change();

CREATE FUNCTION analyzer_note_account_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO analyzer_changes (scope_key, deck_id)
    SELECT d.scope_key, d.deck_id FROM analyzer_saved_decks d
    WHERE d.scope_key = 'account:' || NEW.user_id || ':' || NEW.profile
      AND EXISTS (SELECT 1 FROM analyzer_consents c WHERE c.scope_key = d.scope_key)
    ON CONFLICT (scope_key, deck_id) DO UPDATE SET changed_at = now();
  RETURN NULL;
END;
$$;
CREATE TRIGGER analyzer_account_profile AFTER UPDATE OF profile ON account_workspaces
  FOR EACH ROW WHEN (OLD.profile IS DISTINCT FROM NEW.profile) EXECUTE FUNCTION analyzer_note_account_profile();
