/**
 * Shared regime scoring primitives.
 *
 * TWO RULES THIS MODULE EXISTS TO ENFORCE:
 *
 * 1. **Missing data is not a signal.** This system has already lost weeks to the opposite: an
 *    unset FRED key made snapshots carry `vix: 0`, the Adversary read that as corrupted macro
 *    data, and it vetoed nearly every trade for a fortnight. So every input here is nullable,
 *    every score reports which inputs were present, and too few inputs returns `unavailable`
 *    rather than a confident-looking neutral.
 *
 * 2. **A regime score is a size multiplier, never a trade.** These functions do not pick
 *    instruments. They say how hard to press whatever a strategy already proposed. Macro signals
 *    are weak stock-pickers and tolerable regime filters; keeping them to a multiplier is what
 *    stops a 40-year-old correlation from becoming a stock tip.
 *
 * STATUS: UNVALIDATED. Nothing here has been backtested. These functions produce a number; that
 * the number predicts anything is an open question for the backtest harness. Do not read the
 * thresholds below as findings — they are pre-registered guesses, fixed BEFORE any P&L is
 * computed precisely so that the backtest can be honest about how many variants were tried.
 * Changing them after seeing results is the whole failure mode the discipline exists to prevent.
 */

export type RegimeLabel = 'risk_on' | 'neutral' | 'risk_off' | 'unavailable';

export interface InputContribution {
  name: string;
  /** Raw value as of the latest observation, or null when the series was absent or too short. */
  value: number | null;
  /** −1 (maximally risk-off) … +1 (maximally risk-on); null when the input could not be used. */
  contribution: number | null;
  note?: string;
}

export interface RegimeScore {
  label: RegimeLabel;
  /** −1 … +1, or null when `label` is 'unavailable'. */
  score: number | null;
  /** What a strategy may multiply its intended size by, in [0, 1]. */
  sizeMultiplier: number;
  inputs: InputContribution[];
  reason: string;
}

// --- pre-registered thresholds. Fixed before any backtest. Do not tune post-hoc. ---------------

/** Below this many usable inputs, the regime is 'unavailable' rather than guessed. */
export const MIN_INPUTS = 2;

/** Minimum non-null observations in a series before its percentile means anything. */
export const MIN_HISTORY = 60;

export const RISK_ON_SCORE = 0.33;
export const RISK_OFF_SCORE = -0.33;
/** Beyond this, stand down entirely rather than merely size smaller. */
// Raised from -0.75 on 2026-12-17, together with the absolute-level guards in macro.ts. The two
// compound deliberately: the guards stop a benign absolute level from producing a maximal stress
// reading, and this makes the harshest response rarer still. Consequence worth stating plainly —
// a macro-only stand-down is now hard to reach, and needs near-unanimous extremes across legs
// whose absolute levels also agree. That is the intent, not an oversight.
export const STAND_DOWN_SCORE = -0.9;

export const MULTIPLIER_RISK_ON = 1.0;
export const MULTIPLIER_NEUTRAL = 0.6;
export const MULTIPLIER_RISK_OFF = 0.25;
export const MULTIPLIER_STAND_DOWN = 0.0;
/** What an 'unavailable' regime permits. Deliberately NOT 1.0: unknown is not the same as calm. */
export const MULTIPLIER_UNAVAILABLE = 0.5;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The last `n` finite values of a series, oldest → newest. Nulls and gaps are dropped, not filled. */
export function cleanTail(series: ReadonlyArray<number | null | undefined>, n: number): number[] {
  const out: number[] = [];
  for (let i = series.length - 1; i >= 0 && out.length < n; i--) {
    const v = series[i];
    if (finite(v)) out.push(v);
  }
  return out.reverse();
}

/**
 * Fraction of `sample` at or below `value`, in [0, 1]. Null when there is too little history.
 *
 * Percentile rather than an absolute threshold because none of these series has a meaningful
 * absolute level: "GPR is 120" and "the 10y-2y spread is 0.4" mean nothing without knowing what
 * is normal for the period. A percentile also survives the regime shifts that make a fixed
 * threshold calibrated on the 1990s useless in the 2020s.
 */
export function percentileRank(sample: ReadonlyArray<number>, value: number): number | null {
  if (sample.length < MIN_HISTORY || !finite(value)) return null;
  let atOrBelow = 0;
  for (const v of sample) if (v <= value) atOrBelow++;
  return atOrBelow / sample.length;
}

/** Map a percentile in [0,1] to a contribution in [−1,+1]. `invert` flips the sense. */
export function percentileToContribution(p: number | null, invert = false): number | null {
  if (p === null) return null;
  const c = p * 2 - 1;
  return invert ? -c : c;
}

/** Percentage change over the last `periods` observations of a cleaned series. */
export function changeOver(values: ReadonlyArray<number>, periods: number): number | null {
  if (values.length < periods + 1) return null;
  const then = values[values.length - 1 - periods]!;
  const now = values[values.length - 1]!;
  if (!finite(then) || !finite(now) || then === 0) return null;
  return now / then - 1;
}

/** Clamp to [-1, 1]. */
const clamp1 = (v: number): number => Math.min(1, Math.max(-1, v));

/**
 * Combine weighted contributions into a regime score.
 *
 * Only inputs that produced a contribution count toward the average — a missing series neither
 * drags the score toward zero nor is silently treated as neutral. Below MIN_INPUTS usable
 * inputs the result is 'unavailable'.
 */
export function combine(
  contributions: ReadonlyArray<InputContribution & { weight?: number }>,
  context: string,
): RegimeScore {
  const usable = contributions.filter((c) => c.contribution !== null);
  const inputs: InputContribution[] = contributions.map(({ name, value, contribution, note }) => ({
    name, value, contribution, ...(note ? { note } : {}),
  }));

  if (usable.length < MIN_INPUTS) {
    const missing = contributions.filter((c) => c.contribution === null).map((c) => c.name);
    return {
      label: 'unavailable',
      score: null,
      sizeMultiplier: MULTIPLIER_UNAVAILABLE,
      inputs,
      reason:
        `${context}: only ${usable.length} usable input(s), need ${MIN_INPUTS}. ` +
        `Missing or too short: ${missing.join(', ') || 'none'}. ` +
        `Treating the regime as UNKNOWN (multiplier ${MULTIPLIER_UNAVAILABLE}), not as calm.`,
    };
  }

  const totalWeight = usable.reduce((s, c) => s + (c.weight ?? 1), 0);
  const raw = usable.reduce((s, c) => s + c.contribution! * (c.weight ?? 1), 0) / totalWeight;
  const score = clamp1(raw);

  let label: RegimeLabel;
  let sizeMultiplier: number;
  if (score <= STAND_DOWN_SCORE) {
    label = 'risk_off';
    sizeMultiplier = MULTIPLIER_STAND_DOWN;
  } else if (score <= RISK_OFF_SCORE) {
    label = 'risk_off';
    sizeMultiplier = MULTIPLIER_RISK_OFF;
  } else if (score >= RISK_ON_SCORE) {
    label = 'risk_on';
    sizeMultiplier = MULTIPLIER_RISK_ON;
  } else {
    label = 'neutral';
    sizeMultiplier = MULTIPLIER_NEUTRAL;
  }

  const detail = usable
    .map((c) => `${c.name}=${c.contribution!.toFixed(2)}`)
    .join(', ');
  return {
    label,
    score,
    sizeMultiplier,
    inputs,
    reason: `${context}: score ${score.toFixed(2)} (${label}, size x${sizeMultiplier}) from ${usable.length}/${contributions.length} inputs — ${detail}`,
  };
}
