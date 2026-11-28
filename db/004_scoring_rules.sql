ALTER TABLE dashboard_settings ADD COLUMN scoring_rules jsonb DEFAULT '{
  "Card Draw": [{"tag": "Card Draw", "weight": 1}, {"tag": "Card Draw-", "weight": 0.5}],
  "Ramp": [{"tag": "Ramp", "weight": 1}, {"tag": "Ramp-", "weight": 0.5}],
  "Removal": [{"tag": "Removal-", "weight": 0.5}, {"tag": "Removal", "weight": 1}, {"tag": "Removal+", "weight": 1.5}],
  "Protection": [{"tag": "Protection", "weight": 1}, {"tag": "Protection-", "weight": 0.5}]
}'::jsonb;
