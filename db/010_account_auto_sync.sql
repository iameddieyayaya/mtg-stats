-- Nullable makes existing workspaces eligible when their profile is explicitly enabled.
-- Older app versions can ignore this column during rollback.
ALTER TABLE account_workspaces ADD COLUMN next_auto_sync_at timestamptz;
