-- DESTRUCTIVE. Wipes every row of trading history. Run as the postgres super-user.
--
-- ============================================================================================
-- RUN scripts/export-history.mjs FIRST AND COMMIT ITS OUTPUT.
--
-- After this runs there is no record of any decision, intent, order, fill or NAV point this
-- system has ever produced. The evaluation layer in packages/eval measures exactly that data,
-- so wiping it resets the measurement clock to zero as well. The export turns the rows into a
-- committed JSON dump plus a readable summary; without it, the history is simply gone.
-- ============================================================================================
--
-- WHY TRUNCATE AND NOT DROP
--
-- TRUNCATE keeps the schema, the roles and every grant, so all four services keep working the
-- moment it finishes -- no re-running migrations 001-006, no recreating cp_user/exec_user/
-- ops_user, no re-granting. It also returns the space to the filesystem IMMEDIATELY, unlike
-- DELETE, which only marks rows dead and leaves the file the same size until a VACUUM FULL.
-- For a database that is full, that difference is the whole point.
--
-- All tables are truncated in ONE statement so the foreign keys between them are satisfied
-- simultaneously; truncating them one at a time would fail on the first referenced table.

-- --------------------------------------------------------------------------------------------
-- Before: what is about to be destroyed. Read this, then run the TRUNCATE below.
-- --------------------------------------------------------------------------------------------
SELECT pg_size_pretty(pg_database_size(current_database())) AS size_before;

SELECT 'decisions' AS t, count(*) FROM decisions
UNION ALL SELECT 'trade_intents', count(*) FROM trade_intents
UNION ALL SELECT 'orders', count(*) FROM orders
UNION ALL SELECT 'fills', count(*) FROM fills
UNION ALL SELECT 'nav_history', count(*) FROM nav_history
UNION ALL SELECT 'market_snapshots', count(*) FROM market_snapshots
UNION ALL SELECT 'agent_runs', count(*) FROM agent_runs
ORDER BY 1;

-- --------------------------------------------------------------------------------------------
-- The reset.
--
-- `expert_roster` is deliberately NOT in the list: it is operator configuration (which Discord
-- authors count as experts), not history. On a database where migration 004 has not been applied
-- it does not exist yet anyway. Add it explicitly if you ever want it cleared too.
--
-- `strategies` and `prompt_versions` ARE included; both are recreated automatically --
-- `ensureStrategy()` / `ensureCryptoStrategy()` run on every control-plane boot, and a prompt
-- version row is written on first use.
-- --------------------------------------------------------------------------------------------

-- Truncates only the tables that actually EXIST.
--
-- A plain `TRUNCATE a, b, c` aborts entirely if any one table is missing, and on this database
-- migrations 002-006 were never applied -- so post_mortems, expert_signals, signal_inbox,
-- expert_roster, signal_outcomes, morning_briefs and news_items may all be absent. This block
-- intersects the wanted list with pg_tables and truncates whatever is there, in a single
-- statement so the foreign keys are still satisfied simultaneously.
DO $$
DECLARE
  wanted text[] := ARRAY[
    'fills', 'orders', 'trade_intents', 'post_mortems', 'signal_outcomes', 'decisions',
    'agent_runs', 'prompt_versions', 'market_snapshots', 'positions_snapshot', 'nav_history',
    'expert_signals', 'signal_inbox', 'morning_briefs', 'news_items', 'strategies'
  ];
  found text;
BEGIN
  SELECT string_agg(quote_ident(tablename), ', ')
    INTO found
    FROM pg_tables
   WHERE schemaname = 'public' AND tablename = ANY(wanted);

  IF found IS NULL THEN
    RAISE NOTICE 'No matching tables found -- nothing to truncate.';
  ELSE
    RAISE NOTICE 'Truncating: %', found;
    EXECUTE format('TRUNCATE TABLE %s RESTART IDENTITY CASCADE', found);
  END IF;
END $$;

-- --------------------------------------------------------------------------------------------
-- After. TRUNCATE frees the space without a VACUUM FULL, but ANALYZE refreshes the planner's
-- statistics so the first queries against the empty tables are not planned as though the old
-- row counts still held.
-- --------------------------------------------------------------------------------------------
ANALYZE;

SELECT pg_size_pretty(pg_database_size(current_database())) AS size_after;

-- --------------------------------------------------------------------------------------------
-- AFTERWARDS -- in this order:
--
--  1. Confirm migrations 002-006 are still applied (TRUNCATE does not drop tables, but if any
--     were never applied they are still missing):
--       SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1;
--
--  2. Reset ops_user's password and update OPS_DATABASE_URL on the ops-web service -- that
--     credential currently fails authentication, so the dashboard cannot read anything.
--
--  3. Restart control-plane so `ensureStrategy()` recreates the strategy rows. Nothing can be
--     journalled until they exist, because decisions.strategy_id is a foreign key.
--
--  4. Apply migration 007 (retention) so this does not recur: snapshots are written every five
--     minutes and will refill the database in roughly the same number of weeks otherwise.
-- --------------------------------------------------------------------------------------------
