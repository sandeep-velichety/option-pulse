/**
 * Migration 008 — daily_bars: fetch once, reuse all day.
 *
 * THE WASTE THIS REMOVES
 *
 * `writeSnapshot()` calls `getStockBarsFor(symbol, …)` once per symbol, every 5 minutes, each
 * pulling 420 calendar days and keeping 210 — then embedding all 210 in the snapshot JSONB. Two
 * costs follow:
 *
 *   Disk.  ~20 KB of bars per symbol per snapshot. At 5 symbols that is ~8 MB/day; at 100 it is
 *          ~156 MB/day, which refills a 500 MB database in three days even with migration 007's
 *          3-day retention. The watchlist cannot grow past a handful of names.
 *   Rate.  One request per symbol per cycle. A 100-name universe eats half the 200 req/min
 *          budget on data that cannot have changed — only the LAST daily bar can move intraday,
 *          and the other 209 are re-downloaded 78 times a day.
 *
 * Both are the same mistake: treating slow-moving data as if it were live. A daily bar is final
 * once the session closes. This table stores it once.
 *
 * WHAT STILL GOES IN THE SNAPSHOT
 *
 * Technicals (ma20/ma50/ma200/atr14/vol/volume-z/adv) are computed from the FULL history read
 * here and continue to be embedded — they are a few numbers, and they are what the council
 * actually reads. The snapshot keeps only a short tail of raw bars, because the only consumers of
 * `bars_1d` are the two exit managers, which need ~7 recent closes to decide whether a sell-off
 * has stabilised. The allocator prompt never saw the bars at all.
 *
 *   exec_role — INSERT + SELECT + UPDATE     cp_role — SELECT     ops_role — SELECT
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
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
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS daily_bars;`);
};
