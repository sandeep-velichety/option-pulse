/**
 * Deterministic screening setups — the candidate generator.
 *
 * Ported from the day-trader-skill pack (MIT, Jake Schincariol). The rules there live in Python,
 * not in prose, so the thresholds are facts and reimplementing them carries no licence
 * obligation. Transcribed faithfully; any deviation is marked DEVIATION with a reason.
 *
 * WHY THIS EXISTS, AND WHAT IT IS NOT
 *
 * Until now the only thing selecting stocks in this system was an LLM reading a snapshot and
 * naming one. That cannot be replayed — the model may answer differently tomorrow on identical
 * data — so it can never be backtested, scored, or retired. These setups either fire or they do
 * not, on data you can replay for a decade.
 *
 * That does NOT make them profitable. The published evidence on opening-range breakouts is poor
 * (the authors' own unfiltered result is Sharpe 0.48 against the S&P's 0.78; two pre-registered
 * studies passed 0 of 225 cells after costs), and day-trader-skill's own worked example comes out
 * at −0.062R over 59 sessions. These are CANDIDATE GENERATORS whose job is to narrow a few hundred
 * names to a handful, with a label saying why. Whether any of them has an edge is a question for
 * `packages/eval`, which refuses to answer it below 30 settled trades.
 *
 * All functions are pure and take plain closes/volumes, so they can be run over a decade of bars
 * in a backtest exactly as they run live. Four of the five need only daily closes.
 */

export type SetupName =
  | 'breakout_20d'
  | 'bull_flag'
  | 'reclaim_ma20'
  | 'oversold'
  | 'oversold_bounce';

export interface Candidate {
  symbol: string;
  setup: SetupName;
  /** The values that made it fire. Stored on the outcome row so a hit can be re-checked later. */
  trigger: Record<string, number>;
}

// --- thresholds, transcribed from the source scripts ------------------------------------------
// Pre-registered: these are the published values, fixed before any P&L is computed here. Changing
// one is a new variant and must count toward the deflated-Sharpe penalty in the backtest.

/** bull_flag: run-up required over the 10 sessions ending 5 sessions ago. */
export const FLAG_RUN_MIN = 0.10;
/** bull_flag: the last 5 closes must sit inside this fraction of the last close. */
export const FLAG_RANGE_MAX = 0.05;
/** RSI period (Wilder). */
export const RSI_PERIOD = 14;
/** RSI level below which a name is oversold. */
export const RSI_OVERSOLD = 30;
/** Lookback for the 20-day breakout and the 20-day SMA. */
export const MA_PERIOD = 20;

/** Minimum closes needed before any setup can be evaluated. */
export const MIN_CLOSES = 30;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Simple mean of the last `period` values ending at `end` (exclusive). */
function sma(closes: readonly number[], period: number, end: number): number | null {
  if (end - period < 0) return null;
  let sum = 0;
  for (let i = end - period; i < end; i++) sum += closes[i]!;
  return sum / period;
}

/**
 * Wilder's RSI. Returns the series so the previous value is available without recomputation —
 * `oversold_bounce` needs yesterday's reading, and recomputing it on a shifted window is both
 * wasteful and a classic off-by-one.
 *
 * Wilder smoothing, not a simple mean: the first value is a simple average of the initial
 * `period` changes, and each subsequent value carries `(period-1)/period` of the previous. A
 * simple moving average gives visibly different numbers and would not reproduce the source.
 */
export function wilderRsi(closes: readonly number[], period = RSI_PERIOD): (number | null)[] {
  const out: (number | null)[] = closes.map(() => null);
  if (closes.length <= period) return out;

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/**
 * Evaluate every setup against one symbol's daily closes, oldest → newest.
 *
 * Returns every setup that fired, not just the first: a name breaking out while also reclaiming
 * its 20-day average is a different situation from one doing only the first, and collapsing them
 * would hide that from the eval layer.
 */
export function screenSymbol(symbol: string, closes: readonly number[]): Candidate[] {
  const c = closes.filter(finite);
  if (c.length < MIN_CLOSES) return [];

  const n = c.length;
  const last = c[n - 1]!;
  const out: Candidate[] = [];

  // 1. breakout_20d — close above the highest of the PRIOR 20 closes.
  //    The prior window excludes today, so a new high is compared against history, not itself.
  const prior20 = c.slice(n - 1 - MA_PERIOD, n - 1);
  if (prior20.length === MA_PERIOD) {
    const hi20 = Math.max(...prior20);
    if (last > hi20) out.push({ symbol, setup: 'breakout_20d', trigger: { last, hi20 } });
  }

  // 2. bull_flag — a run-up, then a tight pause.
  //    run  = close[-6] / close[-16] - 1, i.e. the 10 sessions ENDING 5 sessions ago.
  //    rng5 = (max-min of the last 5 closes) / last.  Denominator is the LAST close, per source.
  if (n >= 16) {
    const run = c[n - 6]! / c[n - 16]! - 1;
    const win5 = c.slice(n - 5);
    const rng5 = (Math.max(...win5) - Math.min(...win5)) / last;
    if (run > FLAG_RUN_MIN && rng5 < FLAG_RANGE_MAX) {
      out.push({ symbol, setup: 'bull_flag', trigger: { run, rng5, last } });
    }
  }

  // 3. reclaim_ma20 — crossed back above the 20-day SMA.
  //    Each close is compared against ITS OWN trailing SMA, so yesterday uses yesterday's.
  const ma20 = sma(c, MA_PERIOD, n);
  const ma20Prev = sma(c, MA_PERIOD, n - 1);
  if (ma20 !== null && ma20Prev !== null && c[n - 2]! < ma20Prev && last > ma20) {
    out.push({ symbol, setup: 'reclaim_ma20', trigger: { last, ma20, prevClose: c[n - 2]!, ma20Prev } });
  }

  // 4 & 5. oversold / oversold_bounce.
  const rsi = wilderRsi(c);
  const r = rsi[n - 1];
  const rPrev = rsi[n - 2];
  if (r !== null && r !== undefined && r < RSI_OVERSOLD) {
    out.push({ symbol, setup: 'oversold', trigger: { rsi: r } });
  }
  // The bounce needs YESTERDAY oversold and an up close today — a name still falling while
  // oversold is the 'oversold' tag, not a bounce.
  if (rPrev !== null && rPrev !== undefined && rPrev < RSI_OVERSOLD && last > c[n - 2]!) {
    out.push({ symbol, setup: 'oversold_bounce', trigger: { rsiPrev: rPrev, last, prevClose: c[n - 2]! } });
  }

  return out;
}

export interface UniverseEntry {
  symbol: string;
  closes: readonly number[];
  /** Latest price, for the liquidity filter. Falls back to the last close when absent. */
  last?: number;
  /** 20-day average dollar volume, for the liquidity filter. */
  advUsd?: number;
}

export interface ScreenFilters {
  minPrice: number;
  minAdvUsd: number;
}

/**
 * day-trader's own defaults are `--min-price 5.0` and `--min-volume 1000000` (shares).
 *
 * DEVIATION: dollar volume rather than share count. A million shares of a $5 stock and a million
 * of a $500 stock are not comparable liquidity, and the sizer works in dollars — $5m/day is the
 * nearest honest equivalent that survives a price filter.
 */
export const DEFAULT_FILTERS: ScreenFilters = { minPrice: 5.0, minAdvUsd: 5_000_000 };

/**
 * Screen a universe. Liquidity filters are applied BEFORE the setups, because a setup firing on
 * an illiquid name is not a tradeable candidate and would only waste a research slot.
 */
export function screenUniverse(
  universe: ReadonlyArray<UniverseEntry>,
  filters: ScreenFilters = DEFAULT_FILTERS,
): Candidate[] {
  const out: Candidate[] = [];
  for (const u of universe) {
    const price = finite(u.last) ? u.last : u.closes[u.closes.length - 1];
    if (!finite(price) || price < filters.minPrice) continue;
    if (u.advUsd !== undefined && u.advUsd < filters.minAdvUsd) continue;
    out.push(...screenSymbol(u.symbol, u.closes));
  }
  return out;
}
