-- Where is the disk actually going? Read-only. Run as the postgres super-user.
--
-- Written after `reset_all.sql` truncated every application table and the database still
-- reported 463 MB. That result disproves the earlier assumption that `market_snapshots` held the
-- space: it was inferred from the 5-minute write cadence in the schema, never measured. These
-- queries measure.
--
-- Run them in order and stop at whichever one shows a big number. The likely answers, roughly in
-- order of how often they are the real cause on Supabase:
--
--   1. WAL pinned by an inactive replication slot  -- the classic one. A logical slot nobody
--      consumes stops Postgres recycling WAL, so the disk grows forever and NOTHING you delete
--      from a table helps. Supabase's reported usage includes WAL; pg_database_size() does not,
--      which is exactly why a TRUNCATE can look like it did nothing.
--   2. A non-public schema -- Supabase ships `storage`, `auth`, `realtime`, `extensions`,
--      `cron`, `net`. `pg_stat_statements` and `cron.job_run_details` both grow unbounded.
--   3. Catalog or table bloat that TRUNCATE does not touch.

-- ============================================================================================
-- 1. The headline numbers. If pg_database_size is far BELOW the figure Supabase shows you, the
--    difference is WAL or backups, and no amount of row deletion will change it.
-- ============================================================================================
SELECT
  pg_size_pretty(pg_database_size(current_database()))        AS database_size,
  (SELECT pg_size_pretty(sum(size)) FROM pg_ls_waldir())      AS wal_size,
  (SELECT count(*) FROM pg_ls_waldir())                       AS wal_files;

-- ============================================================================================
-- 2. REPLICATION SLOTS. An inactive slot with a large retained_bytes is the single most common
--    cause of "I deleted everything and the disk is still full". Supabase Realtime creates one.
--    A slot that is `active = false` and holding hundreds of MB is your answer.
-- ============================================================================================
SELECT
  slot_name,
  slot_type,
  active,
  pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained_wal,
  wal_status,
  safe_wal_size
FROM pg_replication_slots
ORDER BY pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) DESC NULLS LAST;

-- If a slot is inactive and retaining a lot, and you are certain nothing consumes it:
--   SELECT pg_drop_replication_slot('<slot_name>');
-- Do NOT drop a slot Supabase Realtime or a read replica depends on. Check what uses it first.

-- ============================================================================================
-- 3. SIZE BY SCHEMA. `public` is only part of a Supabase database.
-- ============================================================================================
SELECT
  n.nspname                                            AS schema,
  pg_size_pretty(sum(pg_total_relation_size(c.oid)))   AS total,
  count(*)                                             AS relations
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'm', 'i', 't')
GROUP BY 1
ORDER BY sum(pg_total_relation_size(c.oid)) DESC;

-- ============================================================================================
-- 4. THE 25 LARGEST RELATIONS, every schema, including TOAST and indexes. This is the query
--    that should have been run first.
-- ============================================================================================
SELECT
  n.nspname || '.' || c.relname                        AS relation,
  c.relkind                                            AS kind,
  pg_size_pretty(pg_total_relation_size(c.oid))        AS total_size,
  pg_size_pretty(pg_relation_size(c.oid))              AS heap_only,
  pg_size_pretty(pg_indexes_size(c.oid))               AS indexes,
  s.n_live_tup                                         AS live_rows,
  s.n_dead_tup                                         AS dead_rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE c.relkind IN ('r', 'm', 't')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
ORDER BY pg_total_relation_size(c.oid) DESC
LIMIT 25;

-- ============================================================================================
-- 5. Did the truncate actually take? All of these should read 0.
-- ============================================================================================
SELECT 'decisions' AS t, count(*) FROM decisions
UNION ALL SELECT 'trade_intents', count(*) FROM trade_intents
UNION ALL SELECT 'market_snapshots', count(*) FROM market_snapshots
UNION ALL SELECT 'agent_runs', count(*) FROM agent_runs
UNION ALL SELECT 'nav_history', count(*) FROM nav_history
ORDER BY 1;

-- ============================================================================================
-- 6. Two Supabase tables that grow without limit and that nothing in this project truncates.
--    Both are safe to clear; both are diagnostics, not data.
-- ============================================================================================

-- Query statistics. Resets harmlessly.
--   SELECT pg_stat_statements_reset();
SELECT pg_size_pretty(pg_total_relation_size('extensions.pg_stat_statements'::regclass)) AS pg_stat_statements_size
WHERE to_regclass('extensions.pg_stat_statements') IS NOT NULL;

-- pg_cron history, if pg_cron is installed. Unbounded by default.
--   DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days';
SELECT pg_size_pretty(pg_total_relation_size('cron.job_run_details'::regclass)) AS cron_history_size
WHERE to_regclass('cron.job_run_details') IS NOT NULL;
