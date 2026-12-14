/**
 * Edge verdicts.
 *
 * This module exists to say "I don't know" loudly enough that nobody acts on noise. The failure
 * mode it guards against is specific and nearly universal: a run of winners arrives, a hit rate
 * gets quoted as a point estimate, and capital follows it. An audit of 91 LLM-trading papers
 * found a median test window of 12 months, ~25% at six months or less, and only 5 papers in the
 * whole corpus combining cost modelling, leakage control and multiplicity adjustment.
 *
 * So the contract here is: no verdict below a minimum sample, and every rate carries an interval.
 */

export type EdgeVerdict =
  /** Too few settled trades to say anything. The default, and where you will live for weeks. */
  | 'insufficient_data'
  /** Enough data to measure, not enough separation to distinguish from a coin flip. */
  | 'indistinguishable_from_noise'
  /** Beats a coin flip AND beats buy-and-hold, net of costs. Still not proof. */
  | 'possible_edge'
  /** Measurably worse than a coin flip, or materially behind buy-and-hold. */
  | 'likely_negative';

/**
 * No verdict at all below this many SETTLED trades. Deliberately coarse: 30 is roughly where a
 * Wilson interval can exclude 0.5 for a strong effect. It cannot detect a SMALL edge — see
 * `tradesNeededFor`.
 */
export const MIN_SETTLED_FOR_VERDICT = 30;

/**
 * Per-trade return dispersion in R multiples, used only for sample-size estimates.
 * 1.5 reproduces the ~1,100-trade figure the pre-registered critiques use for a 0.13R edge.
 */
export const ASSUMED_R_DISPERSION = 1.5;

export interface ScoreInput {
  /** Trades with a known outcome. Unsettled positions must NOT be counted. */
  settled: number;
  /** Wins measured on COSTED p&l, never on the paper figure. */
  wins: number;
  totalPnlCostedUsd: number;
  /** Buy-and-hold the same tickers, same notionals, same windows. */
  totalBenchmarkUsd: number;
}

export interface Score {
  verdict: EdgeVerdict;
  n: number;
  hitRate: number;
  /** Wilson 95% interval for the hit rate. Wilson, not normal: it behaves at small n and near 0/1. */
  hitRateCI: [number, number];
  pnlVsBenchmarkUsd: number;
  /** One sentence a human can act on, or decline to act on. */
  reason: string;
  /** Additional settled trades before a small-edge question could be answered; null once past it. */
  moreTradesNeeded: number | null;
}

/**
 * Wilson score interval. Chosen over the normal approximation because the normal interval is
 * badly wrong exactly where this will be used: small samples and rates near 0 or 1, where it
 * happily returns bounds outside [0, 1].
 */
export function wilsonInterval(wins: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  if (wins < 0 || wins > n) throw new Error(`wins must be within [0, n], got ${wins}/${n}`);
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/**
 * Settled trades needed to distinguish an edge of `edgeR` from zero.
 * n = ((z_alpha + z_beta) * sigma / delta)^2 — two-sided 95%, 80% power by default.
 */
export function tradesNeededFor(edgeR: number, dispersionR = ASSUMED_R_DISPERSION): number {
  if (edgeR <= 0) throw new Error(`edgeR must be positive, got ${edgeR}`);
  const zAlpha = 1.96;
  const zBeta = 0.8416;
  return Math.ceil(Math.pow(((zAlpha + zBeta) * dispersionR) / edgeR, 2));
}

/**
 * Judge a set of settled outcomes.
 *
 * Two conditions must BOTH hold for `possible_edge`: the hit-rate interval must sit entirely
 * above a coin flip, and costed p&l must beat buy-and-hold. Either alone is not enough — a 70%
 * hit rate that loses money is a strategy with the wrong payoff ratio, and beating buy-and-hold
 * on three lucky trades is nothing.
 *
 * Note what this never returns: "no edge, proven". Absence of separation at n=40 is ignorance,
 * not a negative result, and the wording of `reason` keeps that distinction visible.
 */
export function scoreOutcomes(input: ScoreInput, targetEdgeR = 0.13): Score {
  const { settled: n, wins } = input;
  if (n < 0 || wins < 0) throw new Error('settled and wins must be non-negative');
  if (wins > n) throw new Error(`wins (${wins}) cannot exceed settled (${n})`);

  const hitRate = n === 0 ? 0 : wins / n;
  const ci = wilsonInterval(wins, n);
  const vsBenchmark = input.totalPnlCostedUsd - input.totalBenchmarkUsd;
  const needed = tradesNeededFor(targetEdgeR);
  const moreTradesNeeded = n >= needed ? null : needed - n;

  if (n < MIN_SETTLED_FOR_VERDICT) {
    return {
      verdict: 'insufficient_data',
      n,
      hitRate,
      hitRateCI: ci,
      pnlVsBenchmarkUsd: vsBenchmark,
      moreTradesNeeded,
      reason:
        `${n} settled trade(s); no verdict below ${MIN_SETTLED_FOR_VERDICT}. ` +
        `Separating a ${targetEdgeR}R edge from zero needs about ${needed}.`,
    };
  }

  const beatsCoinFlip = ci[0] > 0.5;
  const losesToCoinFlip = ci[1] < 0.5;
  const beatsBenchmark = vsBenchmark > 0;

  if (losesToCoinFlip || (beatsBenchmark === false && vsBenchmark < 0 && ci[1] < 0.55)) {
    return {
      verdict: 'likely_negative',
      n, hitRate, hitRateCI: ci, pnlVsBenchmarkUsd: vsBenchmark, moreTradesNeeded,
      reason:
        `Hit rate ${(hitRate * 100).toFixed(1)}% (95% CI ${(ci[0] * 100).toFixed(1)}–${(ci[1] * 100).toFixed(1)}%) ` +
        `over ${n} trades, ${vsBenchmark >= 0 ? 'ahead of' : 'behind'} buy-and-hold by ` +
        `$${Math.abs(vsBenchmark).toFixed(2)}. Measurably worse than a coin flip.`,
    };
  }

  if (beatsCoinFlip && beatsBenchmark) {
    return {
      verdict: 'possible_edge',
      n, hitRate, hitRateCI: ci, pnlVsBenchmarkUsd: vsBenchmark, moreTradesNeeded,
      reason:
        `Hit rate ${(hitRate * 100).toFixed(1)}% (95% CI ${(ci[0] * 100).toFixed(1)}–${(ci[1] * 100).toFixed(1)}%) ` +
        `over ${n} trades, beating buy-and-hold by $${vsBenchmark.toFixed(2)} net of costs. ` +
        `Consistent with an edge; ${moreTradesNeeded === null ? 'sample is adequate' : `${moreTradesNeeded} more trades to confirm`}.`,
    };
  }

  return {
    verdict: 'indistinguishable_from_noise',
    n, hitRate, hitRateCI: ci, pnlVsBenchmarkUsd: vsBenchmark, moreTradesNeeded,
    reason:
      `Hit rate ${(hitRate * 100).toFixed(1)}% (95% CI ${(ci[0] * 100).toFixed(1)}–${(ci[1] * 100).toFixed(1)}%) ` +
      `over ${n} trades — interval includes 50%, so this cannot be told from chance. ` +
      `${beatsBenchmark ? 'Ahead of' : 'Behind'} buy-and-hold by $${Math.abs(vsBenchmark).toFixed(2)}. ` +
      `This is ignorance, not a proven absence of edge.`,
  };
}
