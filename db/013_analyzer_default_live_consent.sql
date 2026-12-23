-- The product owner enabled both live providers by default for every workspace.
-- Keep the setting durable so background jobs only follow the workspace's stored state.
INSERT INTO analyzer_consents (scope_key, provider, mode, account_user_id, profile)
VALUES
  ('legacy', 'edh-power-level', 'live', NULL, NULL),
  ('legacy', 'edhcheck', 'live', NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO analyzer_consents (scope_key, provider, mode, account_user_id, profile)
SELECT 'account:' || w.user_id || ':' || w.profile, p.provider, 'live', w.user_id, w.profile
FROM account_workspaces w
CROSS JOIN (VALUES ('edh-power-level'), ('edhcheck')) AS p(provider)
ON CONFLICT DO NOTHING;

-- Existing eligible saved lists enter the durable queue once. Hash deduplication
-- in the worker prevents repeated provider requests for unchanged content.
INSERT INTO analyzer_changes (scope_key, deck_id)
SELECT scope_key, deck_id FROM analyzer_saved_decks WHERE snapshot IS NOT NULL
ON CONFLICT (scope_key, deck_id) DO UPDATE SET changed_at = now();

CREATE FUNCTION analyzer_default_live_consent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workspace_key text := 'account:' || NEW.user_id || ':' || NEW.profile;
BEGIN
  INSERT INTO analyzer_consents (scope_key, provider, mode, account_user_id, profile)
  SELECT workspace_key, p.provider, 'live', NEW.user_id, NEW.profile
  FROM (VALUES ('edh-power-level'), ('edhcheck')) AS p(provider)
  ON CONFLICT DO NOTHING;

  INSERT INTO analyzer_changes (scope_key, deck_id)
  SELECT d.scope_key, d.deck_id FROM analyzer_saved_decks d
  WHERE d.scope_key = workspace_key AND d.snapshot IS NOT NULL
  ON CONFLICT (scope_key, deck_id) DO UPDATE SET changed_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER analyzer_default_live_consent_insert
  AFTER INSERT ON account_workspaces FOR EACH ROW EXECUTE FUNCTION analyzer_default_live_consent();
CREATE TRIGGER analyzer_default_live_consent_profile
  AFTER UPDATE OF profile ON account_workspaces
  FOR EACH ROW WHEN (OLD.profile IS DISTINCT FROM NEW.profile)
  EXECUTE FUNCTION analyzer_default_live_consent();
