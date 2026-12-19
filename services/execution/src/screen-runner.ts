import { DEFAULT_UNIVERSE, pickCandidates, screenUniverse, type PickedCandidate } from '@trading-council/screen';
import { alpaca } from './alpaca.js';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import { loadBars, syncSymbolBars } from './bars-cache.js';
import { pool } from './db.js';
import { easternParts } from './reversal-plan.js';

/**
 * Morning candidate screen. Runs the day-trader setups over a liquid universe and hands the top
 * names to the snapshot writer, so the council chooses among stocks with a reason to look at them
 * instead of a fixed five it mostly already holds. It picks no trades: the council and gate do.
 *
 * Kept in memory for the snapshot writer, and stored in `screen_candidates` (migration 013) so it
 * survives a restart and can be scored later. Without the table it still works until a restart.
 */
export const DEFAULT_MAX_CANDIDATES = 10;
const PAUSE_MS = 400; // ~150 requests/min: inside Alpaca's 200/min alongside everything else

let current: { date: string; picks: PickedCandidate[] } | null = null;
let running = false;

const list = (v: string | undefined): string[] =>
  (v ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

export const universe = (): string[] => {
  const custom = list(process.env['SCREEN_UNIVERSE']);
  return custom.length > 0 ? custom : [...DEFAULT_UNIVERSE];
};

function maxCandidates(): number {
  const n = Number(process.env['SCREEN_MAX_CANDIDATES']);
  return Number.isInteger(n) && n >= 0 && n <= 30 ? n : DEFAULT_MAX_CANDIDATES;
}

/** Today's picks, from memory or the table. Empty when today's screen has not run. */
export async function todaysCandidates(): Promise<PickedCandidate[]> {
  const today = easternParts(new Date()).date;
  if (current?.date === today) return current.picks;
  try {
    const r = await pool.query<{ symbol: string; setups: string[]; trigger: PickedCandidate['trigger'] }>(
      `SELECT symbol, setups, trigger FROM screen_candidates WHERE screen_date = $1 ORDER BY rank`, [today]);
    if (r.rows.length > 0) current = { date: today, picks: r.rows };
    return r.rows;
  } catch {
    return [];
  }
}

export async function runScreen(): Promise<void> {
  if (process.env['SCREEN_ENABLED'] === 'false' || running) return;
  running = true;
  const today = easternParts(new Date()).date;
  try {
    const held = new Set(
      (await alpaca.trading.positions.getAllOpenPositions())
        .filter((p) => String(p.assetClass) !== 'crypto').map((p) => p.symbol),
    );
    const watched = new Set(list(process.env['WATCH_SYMBOLS']));
    const names = universe();

    const entries = [];
    let synced = 0;
    for (const symbol of names) {
      if ((await syncSymbolBars(symbol)) > 0) synced++;
      await new Promise((r) => setTimeout(r, PAUSE_MS));
      // Settled sessions only: the screen runs before the open and must not see a partial bar.
      const bars = (await loadBars(symbol)).filter((b) => b.t.slice(0, 10) < today);
      if (bars.length === 0) continue;
      const last20 = bars.slice(-20);
      entries.push({
        symbol, closes: bars.map((b) => b.c), last: bars[bars.length - 1]!.c,
        advUsd: last20.reduce((s, b) => s + b.c * b.v, 0) / last20.length,
      });
    }

    const hits = screenUniverse(entries);
    const picks = pickCandidates(hits, new Set([...held, ...watched]), maxCandidates(),
      new Map(entries.map((e) => [e.symbol, e.advUsd])));
    current = { date: today, picks };
    console.log(
      `[screen] ${today}: ${names.length} names, ${synced} refreshed, ${entries.length} with bars, ` +
      `${hits.length} setup hits, picked ${picks.map((p) => `${p.symbol}(${p.setups.join('+')})`).join(' ') || 'none'}`,
    );

    // One connection for the whole transaction: pool.query may use a different one per call.
    const client = await pool.connect().catch(() => null);
    if (!client) { console.warn('[screen] picks not stored: no database connection'); return; }
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM screen_candidates WHERE screen_date = $1`, [today]);
      for (const [i, p] of picks.entries()) {
        await client.query(
          `INSERT INTO screen_candidates (screen_date, symbol, rank, setups, trigger, last_close)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [today, p.symbol, i + 1, p.setups, JSON.stringify(p.trigger),
            entries.find((e) => e.symbol === p.symbol)?.last ?? null],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.warn(`[screen] picks not stored (migration 013 applied?): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[screen] failed', err instanceof Error ? err.message : err);
    reportIfAlpacaAuth('screen', err);
  } finally {
    running = false;
  }
}
