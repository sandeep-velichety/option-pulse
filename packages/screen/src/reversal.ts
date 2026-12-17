import { screenSymbol, wilderRsi, MA_PERIOD, MIN_CLOSES, FLAG_RUN_MIN, FLAG_RANGE_MAX } from './setups.js';

/**
 * Reversal warnings for a position already held. A short is threatened by the day-trader bullish
 * setups; a long by their bearish mirrors, which are OURS, not the source pack's.
 *
 * Bar-size agnostic: pass daily closes or 30-minute closes. Neither has been shown to have an edge.
 */
export type ReversalSetup =
  | 'breakout_20d' | 'bull_flag' | 'reclaim_ma20' | 'oversold_bounce'
  | 'breakdown_20d' | 'bear_flag' | 'lose_ma20' | 'overbought_fade';

export const RSI_OVERBOUGHT = 70;

export function reversalSetups(held: 'long' | 'short', closes: readonly number[]): ReversalSetup[] {
  const c = closes.filter((v) => Number.isFinite(v) && v > 0);
  if (c.length < MIN_CLOSES) return [];

  if (held === 'short') {
    // Plain `oversold` is excluded: still falling is good news for a short, not a reversal.
    return screenSymbol('', c).map((x) => x.setup).filter((s) => s !== 'oversold') as ReversalSetup[];
  }

  const n = c.length;
  const last = c[n - 1]!;
  const prev = c[n - 2]!;
  const mean = (end: number): number =>
    c.slice(end - MA_PERIOD, end).reduce((a, b) => a + b, 0) / MA_PERIOD;
  const out: ReversalSetup[] = [];

  if (last < Math.min(...c.slice(n - 1 - MA_PERIOD, n - 1))) out.push('breakdown_20d');

  const run = c[n - 6]! / c[n - 16]! - 1;
  const win5 = c.slice(n - 5);
  if (run < -FLAG_RUN_MIN && (Math.max(...win5) - Math.min(...win5)) / last < FLAG_RANGE_MAX) {
    out.push('bear_flag');
  }

  if (prev > mean(n - 1) && last < mean(n)) out.push('lose_ma20');

  const rsiPrev = wilderRsi(c)[n - 2];
  if (typeof rsiPrev === 'number' && rsiPrev > RSI_OVERBOUGHT && last < prev) out.push('overbought_fade');
  return out;
}
