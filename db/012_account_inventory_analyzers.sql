-- The legacy workspace remains favorites-only. Personal work may use any active saved deck.
CREATE OR REPLACE VIEW analyzer_saved_decks AS
  SELECT 'legacy'::text AS scope_key, id AS deck_id, is_favorite,
    coalesce(remote_snapshot, imported_snapshot) AS snapshot
  FROM tracked_decks WHERE is_favorite
  UNION ALL
  SELECT 'account:' || w.user_id || ':' || w.profile, d.id, d.manual_favorite OR d.remote_favorite,
    coalesce(CASE WHEN d.remote_present OR d.remote_favorite THEN d.remote_snapshot END, d.imported_snapshot)
  FROM account_workspaces w JOIN account_decks d ON d.user_id = w.user_id AND d.profile = w.profile
  WHERE d.remote_present OR d.manual_favorite OR d.remote_favorite;

CREATE TRIGGER analyzer_account_deck_presence AFTER UPDATE OF remote_present ON account_decks
  FOR EACH ROW WHEN (OLD.remote_present IS DISTINCT FROM NEW.remote_present)
  EXECUTE FUNCTION analyzer_note_deck_change();

-- Seed newly eligible saved decks only for workspaces that already opted in.
INSERT INTO analyzer_changes (scope_key, deck_id)
SELECT d.scope_key, d.deck_id FROM analyzer_saved_decks d
WHERE NOT d.is_favorite AND d.snapshot IS NOT NULL
  AND EXISTS (SELECT 1 FROM analyzer_consents c WHERE c.scope_key = d.scope_key)
ON CONFLICT (scope_key, deck_id) DO NOTHING;
