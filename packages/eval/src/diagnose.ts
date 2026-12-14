/**
 * Failure diagnosis.
 *
 * The existing post-mortem writer maps take_profit -> thesis_right and stop_loss -> thesis_wrong.
 * That records the OUTCOME, not the cause, so it cannot imply a fix. These classes are chosen so
 * that each one points at a different action:
 *
 *   signal_wrong         -> de-weight this trader
 *   translation_failure  -> stop converting their non-directional plays into share trades
 *   late_entry           -> cut signal->fill latency
 *   noise_stopout        -> widen stops or size smaller
 *   horizon_mismatch     -> match their holding period, or skip signals we cannot hold
 *   execution_bug        -> fix the code
 *   unknown              -> look at it by hand
 *
 * `translation_failure` is the one that protects you from firing a good trader. The experts trade
 * options; this system trades shares. A straddle, a condor or a protective put is not a
 * directional call, so translating it into a long or a short can lose money while the trader was
 * entirely right about what they actually traded.
 */

export type FailureClass =
  | 'win'
  | 'signal_wrong'
  | 'translation_failure'
  | 'late_entry'
  | 'noise_stopout'
  | 'horizon_mismatch'
  | 'execution_bug'
  | 'unknown';

export interface DiagnoseInput {
  pnlCostedUsd: number;
  /** 'buy' | 'sell' as WE traded it. */
  side: 'buy' | 'sell';
  entryPrice: number;
  exitPrice: number;
  exitReason: string | null;
  /** The signal as posted, before translation to shares. */
  signalInstrument: string | null;
  signalView: string | null;
  /** Seconds from the expert's post to our fill. */
  latencySeconds: number | null;
  /** Days we actually held, and the horizon the expert stated. */
  heldDays: number | null;
  statedHorizonDays: number | null;
  /**
   * Best price reached in our direction while the position was open, if known. Lets a stop-out
   * that was later vindicated be separated from a thesis that was simply wrong.
   */
  bestFavourablePrice?: number | null;
  /** Set when the trade failed for a mechanical reason: rejected order, bad qty, wrong price. */
  executionError?: string | null;
}

/** Instruments whose thesis is not a direction on the underlying. */
const NON_DIRECTIONAL = new Set(['spread', 'other']);

/** A fill this far behind the post has already given up most of an intraday move. */
export const LATE_ENTRY_SECONDS = 15 * 60;

/** Held this fraction of the stated horizon or less, and exited on a stop: horizon mismatch. */
export const SHORT_HOLD_FRACTION = 0.25;

/**
 * Classify one settled outcome.
 *
 * Order matters. Mechanical causes are checked before judgement ones, because an execution bug
 * that happens to lose money must never be recorded as the trader being wrong — that is how you
 * end up "learning" from your own defects.
 */
export function diagnose(input: DiagnoseInput): { failureClass: FailureClass; note: string } {
  // 1. Our fault, mechanically. Always first.
  if (input.executionError) {
    return { failureClass: 'execution_bug', note: `execution error: ${input.executionError}` };
  }

  // 2. A win needs no diagnosis. Judge on costed p&l, never paper.
  if (input.pnlCostedUsd > 0) {
    return { failureClass: 'win', note: `+$${input.pnlCostedUsd.toFixed(2)} net of costs` };
  }

  // 3. Did we translate a non-directional options thesis into a directional share trade?
  //    Checked before signal_wrong so a good trader is not blamed for our conversion.
  if (input.signalInstrument && NON_DIRECTIONAL.has(input.signalInstrument.toLowerCase())) {
    return {
      failureClass: 'translation_failure',
      note:
        `signal instrument was "${input.signalInstrument}" — not a directional call on the underlying. ` +
        `Traded as ${input.side} shares anyway.`,
    };
  }
  if (input.signalView?.toLowerCase() === 'neutral') {
    return {
      failureClass: 'translation_failure',
      note: 'signal view was neutral (volatility play); a share trade cannot express it',
    };
  }

  // 4. Were we simply too slow? An intraday options call is stale within minutes.
  if (input.latencySeconds !== null && input.latencySeconds > LATE_ENTRY_SECONDS) {
    return {
      failureClass: 'late_entry',
      note: `filled ${Math.round(input.latencySeconds / 60)} min after the post (threshold ${LATE_ENTRY_SECONDS / 60} min)`,
    };
  }

  // 5. Stopped out, but the price later went our way: the thesis may have been right and the
  //    stop too tight. A different fix from a wrong call, so it gets a different class.
  const stopped = input.exitReason === 'stop_loss';
  if (stopped && input.bestFavourablePrice != null) {
    const favourable =
      input.side === 'buy'
        ? input.bestFavourablePrice > input.entryPrice
        : input.bestFavourablePrice < input.entryPrice;
    if (favourable) {
      return {
        failureClass: 'noise_stopout',
        note:
          `stopped at ${input.exitPrice} but reached ${input.bestFavourablePrice} in our favour ` +
          `from ${input.entryPrice} — stop may be too tight`,
      };
    }
  }

  // 6. Did we hold anything like the horizon they stated?
  if (
    input.statedHorizonDays != null &&
    input.statedHorizonDays > 0 &&
    input.heldDays != null &&
    input.heldDays <= input.statedHorizonDays * SHORT_HOLD_FRACTION
  ) {
    return {
      failureClass: 'horizon_mismatch',
      note: `held ${input.heldDays}d against a stated horizon of ${input.statedHorizonDays}d`,
    };
  }

  // 7. Directional call, entered promptly, held a fair share of the horizon, still lost.
  //    This is the only case that should count against the trader.
  if (input.signalView && ['bullish', 'bearish'].includes(input.signalView.toLowerCase())) {
    return {
      failureClass: 'signal_wrong',
      note:
        `${input.signalView} call lost $${Math.abs(input.pnlCostedUsd).toFixed(2)} net ` +
        `(${input.entryPrice} -> ${input.exitPrice}, exit: ${input.exitReason ?? 'unknown'})`,
    };
  }

  return {
    failureClass: 'unknown',
    note: `loss of $${Math.abs(input.pnlCostedUsd).toFixed(2)} with no matching diagnosis — review by hand`,
  };
}

/**
 * Which failures should count against a trader's score.
 *
 * Only `signal_wrong` reflects on their judgement. Our latency, our stop placement, our horizon
 * and our conversion of their options trade into shares are OUR defects, and charging them to
 * the trader would corrupt the only measurement in this system that means anything.
 */
export function countsAgainstTrader(c: FailureClass): boolean {
  return c === 'signal_wrong';
}
