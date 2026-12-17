-- Migration 012, for the Supabase SQL editor. Safe to run more than once.
-- Reversal warnings on held positions, written by execution, shown by ops-web.

CREATE TABLE IF NOT EXISTS reversal_signals (
  signal_key      TEXT          PRIMARY KEY,
  detected_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  symbol          TEXT          NOT NULL,
  held_side       TEXT          NOT NULL CHECK (held_side IN ('long', 'short')),
  level           TEXT          NOT NULL CHECK (level IN ('alert', 'watch')),
  signals         TEXT[]        NOT NULL,
  headlines       JSONB         NOT NULL DEFAULT '[]'::jsonb,
  price           NUMERIC(20,8) NOT NULL,
  unrealised_pct  NUMERIC(12,6)
);
CREATE INDEX IF NOT EXISTS reversal_signals_recent ON reversal_signals (detected_at DESC);

GRANT SELECT, INSERT ON reversal_signals TO exec_role;
GRANT SELECT ON reversal_signals TO cp_role, ops_role;
ALTER TABLE reversal_signals DISABLE ROW LEVEL SECURITY;

-- Verify: should return reversal_signals.
SELECT to_regclass('public.reversal_signals') AS reversal_table;
