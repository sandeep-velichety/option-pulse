-- Migration 010 (RLS off + column grant for the prune) as plain SQL. Safe to re-run.
-- Run as the postgres super-user.
--
-- Fixes two failures visible in the execution logs:
--   bars-cache: upsert failed ... new row violates row-level security policy for "daily_bars"
--   snapshot prune skipped ... permission denied for table decisions
--
-- The first blocks EVERY table added after migration 001, not just daily_bars. On Supabase a
-- GRANT is necessary but not sufficient: with RLS enabled and no policy, every row is denied.

    -- 1. Disable RLS on every table these migrations created. Idempotent, and skips any table
    --    that does not exist yet so the order of application does not matter.
    DO $$
    DECLARE t text;
    BEGIN
      FOREACH t IN ARRAY ARRAY[
        'prompt_versions', 'market_snapshots', 'nav_history', 'positions_snapshot',
        'strategies', 'decisions', 'agent_runs', 'trade_intents', 'orders', 'fills',
        'post_mortems', 'expert_signals', 'signal_inbox', 'expert_roster',
        'signal_outcomes', 'morning_briefs', 'news_items', 'daily_bars'
      ] LOOP
        IF to_regclass('public.' || t) IS NOT NULL THEN
          EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
        END IF;
      END LOOP;
    END $$;
  

    -- 2. The prune needs to know whether a snapshot is referenced, and nothing more.
    --    Column-level SELECT keeps exec_role unable to read any decision content.
    GRANT SELECT (snapshot_id) ON decisions TO exec_role;
  
