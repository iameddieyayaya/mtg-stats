ALTER TABLE tracked_decks
  ADD COLUMN is_favorite boolean NOT NULL DEFAULT false;
