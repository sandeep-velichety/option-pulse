-- Migration 008 (daily_bars) as plain SQL, for the Supabase SQL editor. Safe to re-run.
-- Run as the postgres super-user.
--
-- After this, execution syncs daily bars once a day (16:30 ET and on boot) and the 5-minute
-- snapshot writer READS the cache instead of re-fetching 420 days per symbol per cycle.
-- Snapshots embed only a 30-bar tail, since the allocator never saw bars and the exit managers
-- need ~7 recent closes.
--
-- IMPORTANT: apply this BEFORE the next execution deploy. The snapshot writer now throws
-- "no cached bars" per symbol without it, which degrades snapshots until the table exists.

    CREATE TABLE IF NOT EXISTS daily_bars (
      symbol     TEXT          NOT NULL,
      bar_date   DATE          NOT NULL,
      o          NUMERIC(18,6) NOT NULL,
      h          NUMERIC(18,6) NOT NULL,
      l          NUMERIC(18,6) NOT NULL,
      c          NUMERIC(18,6) NOT NULL,
      v          NUMERIC(20,4) NOT NULL,
      -- When this row was last written. A bar for TODAY is provisional until the session closes,
      -- so the sync overwrites it; a bar for a past date never changes and is written once.
      fetched_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
      PRIMARY KEY (symbol, bar_date)
    );

    -- The access pattern is "latest N bars for one symbol", so the index is descending by date
    -- within symbol. The primary key alone would serve, but ordering it this way lets the
    -- common query be an index-only scan.
    CREATE INDEX IF NOT EXISTS daily_bars_symbol_date ON daily_bars (symbol, bar_date DESC);

    GRANT INSERT, SELECT, UPDATE ON daily_bars TO exec_role;
    GRANT SELECT                 ON daily_bars TO cp_role;
    GRANT SELECT                 ON daily_bars TO ops_role;
  
