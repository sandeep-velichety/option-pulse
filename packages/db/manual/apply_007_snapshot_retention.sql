-- Migration 007 (snapshot retention) as plain SQL, for the Supabase SQL editor. Safe to re-run.
-- Run as the postgres super-user.
--
-- After this, execution prunes unreferenced snapshots older than SNAPSHOT_RETENTION_DAYS (3)
-- after every write. Snapshots a decision referenced are protected by the foreign key and are
-- never removed, so the steady state is: last 3 days at full resolution, then ~2 rows per day.

    -- Makes the prune's "old and unreferenced" scan cheap instead of a sequential read of a
    -- table that may hold tens of thousands of bulky JSONB rows.
    CREATE INDEX IF NOT EXISTS market_snapshots_created_at ON market_snapshots (created_at);

    -- The execution service prunes after each write (see snapshot-writer.ts). DELETE only, and
    -- only on this table: the foreign key from decisions protects every snapshot that matters.
    GRANT DELETE ON market_snapshots TO exec_role;
  
