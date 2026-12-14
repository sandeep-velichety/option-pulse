-- Did every apply_*.sql actually land? Read-only. Run as any user that can read the catalog.
--
-- Checks the OBJECTS each migration is supposed to create, not just the table names -- migrations
-- 004 and 006 contain guarded ALTERs that silently no-op if their predecessor has not run, so a
-- table can exist while the columns it was supposed to gain are missing. That failure is
-- invisible until something queries the column at runtime.
--
-- Every row should read OK. Anything reading MISSING names the file to re-run.

SELECT * FROM (
  -- migration 002
  SELECT '002' AS migration, 'table  post_mortems' AS object,
         CASE WHEN to_regclass('public.post_mortems') IS NOT NULL THEN 'OK' ELSE 'MISSING' END AS status
  UNION ALL
  -- migration 003
  SELECT '003', 'table  expert_signals',
         CASE WHEN to_regclass('public.expert_signals') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  -- migration 004: two tables, one role, and four columns added to expert_signals
  SELECT '004', 'table  signal_inbox',
         CASE WHEN to_regclass('public.signal_inbox') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  SELECT '004', 'table  expert_roster',
         CASE WHEN to_regclass('public.expert_roster') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  SELECT '004', 'role   inbox_role',
         CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inbox_role') THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  SELECT '004', 'column expert_signals.kind',
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
                            WHERE table_name = 'expert_signals' AND column_name = 'kind')
              THEN 'OK' ELSE 'MISSING (re-run 004 AFTER 003)' END
  UNION ALL
  SELECT '004', 'column expert_signals.channel_id',
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
                            WHERE table_name = 'expert_signals' AND column_name = 'channel_id')
              THEN 'OK' ELSE 'MISSING (re-run 004 AFTER 003)' END
  UNION ALL
  SELECT '004', 'column expert_signals.source_message_id',
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
                            WHERE table_name = 'expert_signals' AND column_name = 'source_message_id')
              THEN 'OK' ELSE 'MISSING (re-run 004 AFTER 003)' END
  UNION ALL
  -- migration 005
  SELECT '005', 'table  signal_outcomes',
         CASE WHEN to_regclass('public.signal_outcomes') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  SELECT '005', 'view   trader_scoreboard',
         CASE WHEN to_regclass('public.trader_scoreboard') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  -- migration 006
  SELECT '006', 'table  morning_briefs',
         CASE WHEN to_regclass('public.morning_briefs') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  SELECT '006', 'table  news_items',
         CASE WHEN to_regclass('public.news_items') IS NOT NULL THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  -- migration 007: the index and the narrow DELETE grant that lets execution self-prune
  SELECT '007', 'index  market_snapshots_created_at',
         CASE WHEN EXISTS (SELECT 1 FROM pg_indexes
                            WHERE schemaname = 'public' AND indexname = 'market_snapshots_created_at')
              THEN 'OK' ELSE 'MISSING' END
  UNION ALL
  SELECT '007', 'grant  DELETE market_snapshots -> exec_role',
         CASE WHEN has_table_privilege('exec_role', 'public.market_snapshots', 'DELETE')
              THEN 'OK' ELSE 'MISSING' END
) checks
ORDER BY migration, object;

-- --------------------------------------------------------------------------------------------
-- Grants the services need. All should be true, or that service fails at runtime.
-- --------------------------------------------------------------------------------------------
SELECT 'cp_role    SELECT morning_briefs'  AS grant_check,
       has_table_privilege('cp_role',    'public.morning_briefs', 'INSERT') AS granted
WHERE to_regclass('public.morning_briefs') IS NOT NULL
UNION ALL
SELECT 'exec_role  INSERT news_items',
       has_table_privilege('exec_role',  'public.news_items', 'INSERT')
WHERE to_regclass('public.news_items') IS NOT NULL
UNION ALL
SELECT 'inbox_role INSERT signal_inbox',
       has_table_privilege('inbox_role', 'public.signal_inbox', 'INSERT')
WHERE to_regclass('public.signal_inbox') IS NOT NULL
UNION ALL
-- Deliberately expected FALSE: inbox_role must not be able to read the room back out.
SELECT 'inbox_role SELECT signal_inbox  (expected FALSE)',
       has_table_privilege('inbox_role', 'public.signal_inbox', 'SELECT')
WHERE to_regclass('public.signal_inbox') IS NOT NULL;

-- --------------------------------------------------------------------------------------------
-- Row counts and current size, to confirm the reset took and the space came back.
-- --------------------------------------------------------------------------------------------
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;

SELECT relname AS table_name, n_live_tup AS rows
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY n_live_tup DESC, relname
LIMIT 25;
