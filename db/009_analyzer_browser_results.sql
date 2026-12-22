-- Expand-only: older workers can keep writing scores and breakdowns unchanged.
ALTER TABLE analyzer_jobs
  ADD COLUMN bracket smallint CHECK (bracket BETWEEN 1 AND 5),
  ADD COLUMN result_url text CHECK (length(result_url) <= 1000);

-- EDHcheck documents a 0–10 scale; EDH Power Level remains 1–10.
ALTER TABLE analyzer_jobs
  DROP CONSTRAINT analyzer_jobs_score_check,
  ADD CONSTRAINT analyzer_jobs_score_check CHECK (score BETWEEN (CASE WHEN provider = 'edhcheck' THEN 0 ELSE 1 END) AND 10);

-- A provider rejection pauses that integration across all workers until an operator clears it.
ALTER TABLE analyzer_provider_rate ADD COLUMN blocked_at timestamptz;

-- Keep the most recent suitable result visible when a favorite becomes incomplete.
ALTER TABLE analyzer_targets ADD COLUMN runnable boolean NOT NULL DEFAULT true;
