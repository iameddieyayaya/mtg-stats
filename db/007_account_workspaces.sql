CREATE TABLE account_workspaces (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  profile text NOT NULL CHECK (profile = lower(profile)),
  next_sync_at timestamptz,
  next_import_at timestamptz,
  sync_run uuid,
  sync_roster_loaded boolean NOT NULL DEFAULT false
);

CREATE TABLE account_decks (
  user_id text NOT NULL REFERENCES account_workspaces(user_id) ON DELETE CASCADE,
  profile text NOT NULL CHECK (profile = lower(profile)),
  id text NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  display_name text,
  manual_favorite boolean NOT NULL DEFAULT false,
  remote_favorite boolean NOT NULL DEFAULT false,
  remote_snapshot jsonb,
  imported_snapshot jsonb,
  imported_at timestamptz,
  last_attempt timestamptz,
  last_error text,
  last_success timestamptz,
  attempted_run uuid,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, profile, id)
);
