-- Migration 013, for the Supabase SQL editor. Safe to run more than once.
-- The morning day-trader screen's picks, written by execution.

CREATE TABLE IF NOT EXISTS screen_candidates (
  screen_date  DATE          NOT NULL,
  symbol       TEXT          NOT NULL,
  rank         INTEGER       NOT NULL,
  setups       TEXT[]        NOT NULL,
  trigger      JSONB         NOT NULL DEFAULT '{}'::jsonb,
  last_close   NUMERIC(20,8),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (screen_date, symbol)
);

GRANT SELECT, INSERT, DELETE ON screen_candidates TO exec_role;
GRANT SELECT ON screen_candidates TO cp_role, ops_role;
ALTER TABLE screen_candidates DISABLE ROW LEVEL SECURITY;

-- Verify: should return screen_candidates.
SELECT to_regclass('public.screen_candidates') AS screen_table;
