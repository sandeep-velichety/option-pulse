import { TimeFrame } from '@alpacahq/alpaca-trade-api';
import { alpaca } from './alpaca.js';
import { pool } from './db.js';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import type { Bar } from './compute-technicals.js';

/**
 * Daily bar cache: fetch once, reuse all day.
 *
 * Replaces the per-symbol, per-5-minute fetch of 420 days of history. A daily bar is final once
 * the session closes, so re-downloading 209 settled bars 78 times a day was pure waste — in
 * requests against a 200/min budget, and in disk, since all 210 were then embedded in every
 * snapshot.
 *
 * The incremental path is what makes a large universe affordable: after the first sync a symbol
 * needs only the days since its newest cached bar, which on a normal morning is one.
 */

/** Calendar days of history on a cold fetch. ~420 ≈ 290 trading days, enough for a 200-day MA. */
export const COLD_START_DAYS = 420;

/** Bars kept per symbol. 210 trading days covers ma200 with margin. */
export const KEEP_BARS = 210;

/** Overlap re-fetched on an incremental sync, to repair a provisional or revised bar. */
export const REFETCH_OVERLAP_DAYS = 5;

const toDate = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Fetch and store daily bars for one symbol, pulling only what is missing.
 *
 * Returns the number of bars written. Never throws: a symbol that fails leaves whatever is
 * already cached in place, and the caller continues with the rest of the universe.
 */
export async function syncSymbolBars(symbol: string): Promise<number> {
  let since: Date;
  try {
    const r = await pool.query<{ newest: string | null }>(
      `SELECT max(bar_date)::text AS newest FROM daily_bars WHERE symbol = $1`,
      [symbol],
    );
    const newest = r.rows[0]?.newest;
    // Re-fetch a few days of overlap. Today's bar is provisional while the session is open, and
    // vendors occasionally revise a settled one; the upsert makes repeats harmless.
    since = newest
      ? new Date(new Date(newest).getTime() - REFETCH_OVERLAP_DAYS * 86_400_000)
      : new Date(Date.now() - COLD_START_DAYS * 86_400_000);
  } catch (err) {
    console.warn(
      `[execution] bars-cache: cannot read daily_bars (migration 008 applied?): ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return 0;
  }

  let rows: Array<{ timestamp: Date; open: number; high: number; low: number; close: number; volume: number }>;
  try {
    // `start` is REQUIRED: without it Alpaca defaults to "since the start of today", which before
    // the open returns zero bars. No `limit`: with ascending sort a limit returns the OLDEST bars.
    rows = (await alpaca.data.getStockBarsFor(symbol, {
      timeframe: TimeFrame.Day,
      start: since,
    })) as typeof rows;
  } catch (err) {
    console.warn(`[execution] bars-cache: fetch failed for ${symbol}: ${err instanceof Error ? err.message : String(err)}`);
    reportIfAlpacaAuth('market data', err);
    return 0;
  }

  if (rows.length === 0) return 0;

  try {
    const res = await pool.query(
      `INSERT INTO daily_bars (symbol, bar_date, o, h, l, c, v, fetched_at)
       SELECT $1, * , now() FROM UNNEST(
         $2::date[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[]
       )
       ON CONFLICT (symbol, bar_date) DO UPDATE
         SET o = EXCLUDED.o, h = EXCLUDED.h, l = EXCLUDED.l, c = EXCLUDED.c,
             v = EXCLUDED.v, fetched_at = now()`,
      [
        symbol,
        rows.map((b) => toDate(b.timestamp)),
        rows.map((b) => b.open),
        rows.map((b) => b.high),
        rows.map((b) => b.low),
        rows.map((b) => b.close),
        rows.map((b) => b.volume),
      ],
    );
    return res.rowCount ?? 0;
  } catch (err) {
    console.warn(`[execution] bars-cache: upsert failed for ${symbol}: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

/** Sync a whole universe, sequentially so the request rate stays well inside 200/min. */
export async function syncDailyBars(symbols: ReadonlyArray<string>): Promise<void> {
  let written = 0;
  let failed = 0;
  for (const s of symbols) {
    const n = await syncSymbolBars(s);
    if (n === 0) failed++;
    written += n;
  }
  console.log(
    `[execution] bars-cache: synced ${symbols.length} symbol(s), ${written} bar(s) written` +
      (failed > 0 ? `, ${failed} with nothing written` : ''),
  );
}

/**
 * Read the most recent `limit` bars for a symbol, oldest → newest.
 *
 * Returns [] rather than throwing when the table is absent, so a missing migration degrades the
 * snapshot instead of stopping the writer.
 */
export async function loadBars(symbol: string, limit = KEEP_BARS): Promise<Bar[]> {
  try {
    const r = await pool.query<{ t: string; o: string; h: string; l: string; c: string; v: string }>(
      `SELECT bar_date::text AS t, o::text, h::text, l::text, c::text, v::text
         FROM (
           SELECT bar_date, o, h, l, c, v FROM daily_bars
            WHERE symbol = $1 ORDER BY bar_date DESC LIMIT $2
         ) recent
        ORDER BY bar_date ASC`,
      [symbol, limit],
    );
    return r.rows.map((b) => ({
      // The contracts Bar wants an ISO timestamp; a daily bar is dated, so anchor it at UTC midnight.
      t: new Date(`${b.t}T00:00:00.000Z`).toISOString(),
      o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c), v: Number(b.v),
    }));
  } catch {
    return [];
  }
}
