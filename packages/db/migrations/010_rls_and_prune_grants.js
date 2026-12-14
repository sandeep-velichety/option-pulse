/**
 * Migration 010 — two runtime failures found in the execution logs.
 *
 * ---------------------------------------------------------------------------------------------
 * 1. ROW LEVEL SECURITY silently blocked every insert into `daily_bars`.
 *
 *   bars-cache: upsert failed for AAPL: new row violates row-level security policy
 *     for table "daily_bars"
 *   snapshot written: 0/5 symbols
 *
 * A GRANT is necessary but not sufficient on Supabase: RLS is enabled on tables created in
 * `public`, and with RLS on and no policy, every row is denied no matter what privileges the role
 * holds. Migration 008's `GRANT INSERT ... TO exec_role` was correct and still produced nothing.
 *
 * This affects EVERY table added after migration 001, not just `daily_bars` — the same wall was
 * waiting for `signal_inbox` inserts from the capture endpoint, `signal_outcomes` from the outcome
 * writer, `morning_briefs` from the brief, and `news_items` from the news fetcher. Each would have
 * failed identically, at a different time, and been diagnosed separately.
 *
 * RLS is disabled rather than given policies, because this system's security model is Postgres
 * ROLE GRANTS, not RLS. The Ship Order explicitly rejected Supabase's auto-generated Data API and
 * RLS on the grounds that it would reintroduce the "public endpoint, weak guard" failure mode the
 * whole architecture exists to avoid. Nothing here is reached through PostgREST; every connection
 * authenticates as `cp_user`, `exec_user`, `ops_user` or `inbox_user`, and the grants in 001–009
 * are the access control. Leaving RLS on would mean maintaining two parallel permission systems
 * where the second one only ever denies.
 *
 * ---------------------------------------------------------------------------------------------
 * 2. The snapshot prune could not read `decisions`.
 *
 *   snapshot prune skipped (migration 007 applied?): permission denied for table decisions
 *
 * The prune deletes unreferenced snapshots and checks `NOT EXISTS (SELECT 1 FROM decisions ...)`
 * to skip referenced ones. But `exec_role` deliberately cannot read `decisions` — that is a
 * design property, recorded in journal.ts: the exit path carries its reason in
 * `trade_intents.bracket.exit_reason` precisely because execution has no access to decisions.
 *
 * So rather than granting the table, this grants SELECT on the single column the prune needs.
 * Column-level privileges keep the property intact: execution can resolve whether a snapshot is
 * referenced, and still cannot read a verdict, a ticker, or any reasoning.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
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
  `);

  pgm.sql(`
    -- 2. The prune needs to know whether a snapshot is referenced, and nothing more.
    --    Column-level SELECT keeps exec_role unable to read any decision content.
    GRANT SELECT (snapshot_id) ON decisions TO exec_role;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    REVOKE SELECT (snapshot_id) ON decisions FROM exec_role;
    -- RLS is deliberately NOT re-enabled: turning it back on would break every service with the
    -- same silent denial this migration exists to fix.
  `);
};
