-- Reclaim disk by pruning unreferenced market snapshots. Run as the postgres super-user.
--
-- WHY THIS AND NOT A FRESH DATABASE
--
-- `market_snapshots` is written every 5 minutes -- crypto 24/7 (288/day) plus stocks on weekdays
-- (~84/day) -- and each row holds 210 daily bars per symbol as JSONB. That is where the space
-- goes. Meanwhile `decisions`, `trade_intents`, `orders`, `fills` and `nav_history` together are
-- a few thousand small rows, and they are the complete record of everything this system has done:
-- the only data the evaluation layer can ever measure. Dropping them to reclaim space that lives
-- in snapshots would be the worst available trade.
--
-- A snapshot's purpose is to be the input to one decision. After that day it is a copy of market
-- data that can be refetched from Alpaca for free. `decisions.snapshot_id` carries a foreign key,
-- so the handful that are referenced are protected by the database itself -- a DELETE cannot
-- remove them even by mistake. Everything else is an orphan.
--
-- SECTION 1 only measures. Read it before running section 2.

-- ============================================================================================
-- SECTION 1 -- MEASURE. Safe, read-only. Run this first.
-- ============================================================================================

-- Per-table physical size, largest first. This is what counts against the 500 MB.
SELECT
  relname                                            AS table_name,
  pg_size_pretty(pg_total_relation_size(c.oid))      AS total_size,
  pg_size_pretty(pg_relation_size(c.oid))            AS table_only,
  pg_size_pretty(pg_total_relation_size(c.oid) - pg_relation_size(c.oid)) AS indexes_toast,
  n_live_tup                                         AS approx_rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY pg_total_relation_size(c.oid) DESC;

-- Total database size.
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;

-- How many snapshots exist, how many a decision actually references, and how many are orphans
-- older than the retention window. The last number is what section 2 would remove.
SELECT
  count(*)                                                                   AS snapshots_total,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM decisions d WHERE d.snapshot_id = m.snapshot_id))
                                                                             AS referenced,
  count(*) FILTER (WHERE created_at < now() - interval '7 days'
                     AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.snapshot_id = m.snapshot_id))
                                                                             AS deletable_now,
  min(created_at)                                                            AS oldest,
  max(created_at)                                                            AS newest
FROM market_snapshots m;

-- ============================================================================================
-- SECTION 2 -- PRUNE. Deletes rows. Run only after reading section 1.
-- ============================================================================================

-- Unreferenced snapshots older than 7 days. The NOT EXISTS is belt-and-braces: the foreign key
-- would already refuse to delete a referenced row, so this clause turns a hard error into a
-- clean skip rather than providing the only protection.
DELETE FROM market_snapshots m
 WHERE m.created_at < now() - interval '7 days'
   AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.snapshot_id = m.snapshot_id);

-- Old LLM prompt/response text. The ROW is kept -- cost accounting and the daily spend cap read
-- `agent_runs` -- but `raw_output` is only useful while debugging a recent cycle, and it is the
-- second-largest consumer after snapshots. Blanked rather than deleted so history stays countable.
UPDATE agent_runs
   SET raw_output = '[pruned]'
 WHERE created_at < now() - interval '30 days'
   AND raw_output <> '[pruned]';

-- ============================================================================================
-- SECTION 3 -- RECLAIM. Postgres does NOT return space to the filesystem on DELETE: the rows are
-- marked dead and the file stays the same size, so Supabase will still show 500 MB until this
-- runs. VACUUM FULL rewrites the table and takes an ACCESS EXCLUSIVE lock, so run it when the
-- services are idle -- outside market hours, and ideally with the execution worker paused, since
-- a snapshot write blocked on the lock could time out.
-- ============================================================================================

VACUUM FULL market_snapshots;
VACUUM FULL agent_runs;
ANALYZE market_snapshots;
ANALYZE agent_runs;

-- Confirm the space came back.
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size_after;
