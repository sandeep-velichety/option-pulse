-- Migration 011, as plain SQL for the Supabase SQL editor.
-- Records WHAT each decision predicted, so a reject or an abstain can be scored later.
-- Safe to run more than once.

ALTER TABLE decisions
  ADD COLUMN IF NOT EXISTS thesis_side          TEXT,
  ADD COLUMN IF NOT EXISTS thesis_ref_price     NUMERIC(20, 8),
  ADD COLUMN IF NOT EXISTS thesis_horizon_days  INTEGER,
  ADD COLUMN IF NOT EXISTS thesis_target        NUMERIC(20, 8),
  ADD COLUMN IF NOT EXISTS thesis_stop          NUMERIC(20, 8);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'decisions_thesis_side_check'
  ) THEN
    ALTER TABLE decisions
      ADD CONSTRAINT decisions_thesis_side_check
      CHECK (thesis_side IS NULL OR thesis_side IN ('buy', 'sell'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS decision_reviews (
  decision_id     UUID        PRIMARY KEY REFERENCES decisions(decision_id) ON DELETE CASCADE,
  resolved_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  horizon_end     DATE        NOT NULL,
  bars_used       INTEGER     NOT NULL,
  resolution      TEXT        NOT NULL,
  thesis_correct  BOOLEAN,
  net_return      NUMERIC(12, 6),
  max_favourable  NUMERIC(12, 6),
  max_adverse     NUMERIC(12, 6),
  gate_call       TEXT        NOT NULL,
  verdict         TEXT        NOT NULL
);

CREATE INDEX IF NOT EXISTS decision_reviews_call ON decision_reviews (gate_call, resolved_at DESC);
CREATE INDEX IF NOT EXISTS decision_reviews_resolved ON decision_reviews (resolved_at DESC);

GRANT SELECT, INSERT, UPDATE ON decision_reviews TO cp_role;
GRANT SELECT ON decision_reviews TO ops_role;

-- Migration 010's lesson: a GRANT is necessary but not sufficient on Supabase. Without this,
-- every insert is denied silently by RLS however many privileges cp_role holds.
ALTER TABLE decision_reviews DISABLE ROW LEVEL SECURITY;

-- Verify.
SELECT column_name FROM information_schema.columns
 WHERE table_name = 'decisions' AND column_name LIKE 'thesis%'
 ORDER BY column_name;
SELECT to_regclass('public.decision_reviews') AS reviews_table;
