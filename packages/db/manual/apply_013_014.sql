-- Migrations 013 and 014 together, for the Supabase SQL editor. Safe to run more than once.

-- 013: the morning screen's picks, written by execution.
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


-- 014
-- Fills from orders the council did not place (short stops, bracket stop/target legs, manual)
-- get an orders row with no trade intent, so the fill can be stored and scored.
ALTER TABLE orders ALTER COLUMN intent_id DROP NOT NULL;
ALTER TABLE orders ALTER COLUMN client_order_id DROP NOT NULL;

-- execution keeps the broker status current (it stayed 'pending_new' forever).
GRANT UPDATE (alpaca_status) ON orders TO exec_role;

-- Verify: expect screen_candidates | YES | YES | true
SELECT to_regclass('public.screen_candidates') AS screen_table,
       (SELECT is_nullable FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'intent_id') AS intent_nullable,
       (SELECT is_nullable FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'client_order_id') AS client_nullable,
       has_column_privilege('exec_role', 'orders', 'alpaca_status', 'UPDATE') AS exec_can_update_status;
