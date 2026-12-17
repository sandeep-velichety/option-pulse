import { pool } from './db.js';
import { DUST_MARKET_VALUE_USD } from './tickers.js';

/**
 * What the stock manager must REMEMBER about a position between runs: when it was opened, the
 * prices seen since then, and how many adds / partial sells it has already had.
 *
 * Without it the trailing stop read highs from before the purchase (a flat position was sold in
 * full because the stock once traded higher), and "only once" limits were never enforced.
 *
 * Every gap resolves toward FEWER prices, so missing history can delay an exit based on past
 * prices but can never trigger one. The hard stop needs no history and is unaffected.
 */

export interface SnapshotRow { as_of: Date; positions: unknown }
export interface SubmittedIntent { side: 'buy' | 'sell'; created_at: Date; bracket: unknown }
export interface CloseBar { bar_date: string; close: number }

const asObject = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : v);

function holdsLong(raw: unknown, ticker: string): boolean {
  const arr = asObject(raw);
  if (!Array.isArray(arr)) return false;
  return (arr as Array<Record<string, unknown>>).some((p) => {
    if (String(p['ticker'] ?? '') !== ticker) return false;
    const mv = Math.abs(parseFloat(String(p['market_value'] ?? 'NaN')));
    return parseFloat(String(p['qty'] ?? '0')) > 0 && !(mv < DUST_MARKET_VALUE_USD);
  });
}

/**
 * Start of the CURRENT unbroken holding: walk back from the newest snapshot until the ticker is
 * absent. Snapshots are written on every fill, so a close and re-open starts a new holding. If the
 * history was truncated this is later than the real entry, which is the safe direction.
 */
export function holdingSince(newestFirst: ReadonlyArray<SnapshotRow>, ticker: string): Date | null {
  let since: Date | null = null;
  for (const row of newestFirst) {
    if (!holdsLong(row.positions, ticker)) break;
    since = row.as_of;
  }
  return since;
}

export interface LadderState {
  adds: number;
  derisks: number;
  lastAddPrice: number | null;
  lastAddAt: Date | null;
}

/** Adds and partial sells sent to the broker during the current holding. */
export function ladderSince(intents: ReadonlyArray<SubmittedIntent>, since: Date | null): LadderState {
  const state: LadderState = { adds: 0, derisks: 0, lastAddPrice: null, lastAddAt: null };
  const ordered = [...intents].sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
  for (const it of ordered) {
    if (since !== null && it.created_at < since) continue;
    const b = (asObject(it.bracket) ?? {}) as Record<string, unknown>;
    if (it.side === 'sell' && b['exit_reason'] === 'derisk') state.derisks += 1;
    if (it.side === 'buy' && b['averaging_add'] === true) {
      state.adds += 1;
      state.lastAddAt = it.created_at;
      state.lastAddPrice = typeof b['add_ref_price'] === 'number' ? b['add_ref_price'] : null;
    }
  }
  return state;
}

const easternDay = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);

/**
 * Highest and lowest close STRICTLY AFTER the day the current average cost was set, plus the
 * current price. The window restarts at an add: the add lowers the average, so an older high
 * measured against it would look like a large gain and trip the trailing stop immediately.
 */
export function extremesSince(
  bars: ReadonlyArray<CloseBar>, since: Date | null, lastAddAt: Date | null, last: number,
): { high: number; low: number } {
  if (since === null) return { high: last, low: last };
  const from = easternDay(lastAddAt !== null && lastAddAt > since ? lastAddAt : since);
  const closes = bars.filter((b) => b.bar_date > from && b.close > 0).map((b) => b.close);
  return { high: Math.max(last, ...closes), low: Math.min(last, ...closes) };
}

export interface PositionState extends LadderState {
  since: Date | null;
  highestSinceEntry: number;
  lowestSinceEntry: number;
  /** Side of an order that has not settled yet. The caller must leave the position alone. */
  inFlight: 'buy' | 'sell' | null;
}

export async function loadPositionSnapshots(): Promise<SnapshotRow[]> {
  const r = await pool.query<SnapshotRow>(
    `SELECT as_of, positions FROM positions_snapshot ORDER BY as_of DESC LIMIT 2000`,
  );
  return r.rows;
}

export async function loadPositionState(
  snapshots: ReadonlyArray<SnapshotRow>, ticker: string, last: number,
): Promise<PositionState> {
  // 'submitted' is never advanced to a final status, so it only blocks briefly; same rule as crypto.
  const live = await pool.query<{ side: 'buy' | 'sell' }>(
    `SELECT side FROM trade_intents
      WHERE ticker = $1 AND expires_at > NOW()
        AND (status IN ('pending', 'claimed')
             OR (status = 'submitted' AND created_at > NOW() - INTERVAL '15 minutes'))
      LIMIT 1`,
    [ticker],
  );
  const intents = await pool.query<SubmittedIntent>(
    `SELECT side, created_at, bracket FROM trade_intents
      WHERE ticker = $1 AND status = 'submitted' ORDER BY created_at ASC`,
    [ticker],
  );
  const bars = await pool.query<{ bar_date: string; c: string }>(
    `SELECT bar_date::text, c::text FROM daily_bars WHERE symbol = $1 ORDER BY bar_date ASC`,
    [ticker],
  );

  const since = holdingSince(snapshots, ticker);
  const ladder = ladderSince(intents.rows, since);
  const { high, low } = extremesSince(
    bars.rows.map((b) => ({ bar_date: b.bar_date, close: Number(b.c) })), since, ladder.lastAddAt, last,
  );
  return {
    ...ladder, since, highestSinceEntry: high, lowestSinceEntry: low,
    inFlight: live.rows[0]?.side ?? null,
  };
}
