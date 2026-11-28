CREATE TABLE dashboard_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  interval_minutes integer NOT NULL DEFAULT 1440 CHECK (interval_minutes BETWEEN 1 AND 10080),
  scheduled boolean NOT NULL DEFAULT true,
  mappings jsonb,
  last_run timestamptz,
  last_success timestamptz,
  upstream_next_request_at timestamptz,
  upstream_blocked_until timestamptz,
  discovered_decks jsonb NOT NULL DEFAULT '[]'::jsonb,
  discovery_checked_at timestamptz,
  discovery_attempt_clock timestamptz,
  discovery_error text
);
INSERT INTO dashboard_settings DEFAULT VALUES;

CREATE TABLE tracked_decks (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  tracking_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  display_name text,
  strategy text,
  paused boolean NOT NULL DEFAULT false,
  remote_snapshot jsonb,
  imported_snapshot jsonb,
  imported_at timestamptz,
  last_attempt timestamptz,
  last_error text,
  last_success timestamptz,
  attempt_clock timestamptz,
  added_at timestamptz NOT NULL DEFAULT now()
);
