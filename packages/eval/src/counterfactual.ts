import { applyCosts } from './costs.js';

/**
 * Scoring the COUNCIL as a classifier, including the trades it refused.
 *
 * `packages/eval` scores settled trades — positions that were actually opened and closed. That
 * leaves the larger half of the council's behaviour unmeasured: every reject and abstain produces
 * no fill, so nothing in the system has ever been able to say whether refusing was right.
 *
 * The 2x2 this resolves:
 *
 *                      | thesis was RIGHT        | thesis was WRONG
 *   -------------------|------------------------|-------------------------
 *   approved           | true_positive          | false_positive
 *   rejected/abstained | false_negative         | true_negative
 *                      | (a good trade refused) | (a bad trade avoided)
 *
 * A refusal is only a success when the thesis it blocked would have LOST. A gate that blocks
 * everything scores a perfect true-negative rate on the trades it refused and is still worthless,
 * which is why `summariseGateCalls` reports precision and recall rather than a single accuracy
 * number — accuracy alone rewards a gate that never approves anything.
 *
 * WHAT MAKES A THESIS "RIGHT" is deliberately path-dependent where it can be. A position with a
 * target and a stop is right only if the target was reached BEFORE the stop: a trade that drops
 * 20% to the stop and then rallies to the target was a loss, not a win, because the stop would
 * have closed it. Scoring on the horizon's closing price alone would credit theses that never
 * survived to see it.
 */

export type GateCall =
  | 'true_positive'
  | 'false_positive'
  | 'true_negative'
  | 'false_negative'
  /** No direction was recorded, so there is nothing to validate. Counted, never scored. */
  | 'unresolvable';

export type Verdict = 'approve' | 'reject' | 'abstain' | 'gate_rejected' | string;

/** A daily bar of the price path AFTER the decision, oldest → newest. */
export interface PathBar {
  high: number;
  low: number;
  close: number;
}

export interface DecisionThesis {
  /** 'buy' expects the price to rise, 'sell' to fall. Null when none was recorded. */
  side: 'buy' | 'sell' | null;
  /** Price when the decision was made. */
  refPrice: number;
  /** Proposed exit levels, when the council got far enough to propose them. */
  target?: number | null;
  stop?: number | null;
}

export interface ThesisOutcome {
  /** Null when the thesis could not be evaluated (no side, no path). */
  correct: boolean | null;
  /** Return the thesis would have produced, signed for direction and net of costs. */
  netReturn: number | null;
  /** How it resolved, for reporting. */
  resolution: 'target_first' | 'stop_first' | 'horizon_close' | 'no_path' | 'no_side';
  /** Best and worst excursion over the path, signed for direction. */
  maxFavourable: number | null;
  maxAdverse: number | null;
}

/**
 * Did the thesis play out? Walks the path bar by bar rather than jumping to the final close.
 *
 * A BAR THAT TOUCHES BOTH target and stop is scored as the STOP. Daily bars carry no intrabar
 * sequence, so the order is genuinely unknown — and resolving the ambiguity in favour of the
 * winner would inflate every result in exactly the direction that flatters the system. The
 * pessimistic reading is the only honest one from daily data.
 */
/**
 * Net return on a hypothetical round trip, using the SAME cost model as settled trades
 * (`applyCosts`) rather than a second, laxer one. A counterfactual scored on gross returns while
 * real trades are scored net would make every refused trade look better than every taken one, and
 * the whole comparison would be meaningless.
 *
 * Quantity is notional: the return is scale-invariant, and the gate's sizing is not what is being
 * judged here — only whether the DIRECTION was right.
 */
function netReturnOf(side: 'buy' | 'sell', entryPrice: number, exitPrice: number): number {
  const qty = 1;
  const costed = applyCosts({ side, qty, entryPrice, exitPrice });
  return costed.pnlCostedUsd / (entryPrice * qty);
}

export function evaluateThesis(
  thesis: DecisionThesis,
  path: ReadonlyArray<PathBar>,
): ThesisOutcome {
  if (thesis.side === null) {
    return { correct: null, netReturn: null, resolution: 'no_side', maxFavourable: null, maxAdverse: null };
  }
  if (path.length === 0 || !(thesis.refPrice > 0)) {
    return { correct: null, netReturn: null, resolution: 'no_path', maxFavourable: null, maxAdverse: null };
  }

  const long = thesis.side === 'buy';
  const ref = thesis.refPrice;
  const signed = (price: number): number => (long ? price / ref - 1 : 1 - price / ref);

  let maxFavourable = -Infinity;
  let maxAdverse = Infinity;

  for (const bar of path) {
    // For a long the best case is the high and the worst the low; for a short, reversed.
    const best = signed(long ? bar.high : bar.low);
    const worst = signed(long ? bar.low : bar.high);
    if (best > maxFavourable) maxFavourable = best;
    if (worst < maxAdverse) maxAdverse = worst;

    const hitTarget =
      thesis.target != null && (long ? bar.high >= thesis.target : bar.low <= thesis.target);
    const hitStop = thesis.stop != null && (long ? bar.low <= thesis.stop : bar.high >= thesis.stop);

    // Stop wins a tie: daily bars have no intrabar order, and resolving the ambiguity toward the
    // winner would inflate every result in the flattering direction.
    if (hitStop) {
      return {
        correct: false,
        netReturn: netReturnOf(thesis.side, ref, thesis.stop!),
        resolution: 'stop_first',
        maxFavourable,
        maxAdverse,
      };
    }
    if (hitTarget) {
      const net = netReturnOf(thesis.side, ref, thesis.target!);
      return { correct: net > 0, netReturn: net, resolution: 'target_first', maxFavourable, maxAdverse };
    }
  }

  // Neither level reached within the horizon: score the closing price.
  const lastBar = path[path.length - 1]!;
  const net = netReturnOf(thesis.side, ref, lastBar.close);
  return { correct: net > 0, netReturn: net, resolution: 'horizon_close', maxFavourable, maxAdverse };
}

/** Did the council let this through? `approve` alone is a pass; everything else blocked it. */
export function wasApproved(verdict: Verdict): boolean {
  return verdict === 'approve';
}

/**
 * Classify one decision against what the price subsequently did.
 *
 * Note the asymmetry this encodes, which is the user's framing and is correct: a refusal is
 * judged by whether the thesis it blocked would have LOST. Blocking a winner is a real cost, even
 * though it never shows up as a loss in the P&L.
 */
export function classifyGateCall(verdict: Verdict, outcome: ThesisOutcome): GateCall {
  if (outcome.correct === null) return 'unresolvable';
  const approved = wasApproved(verdict);
  if (approved) return outcome.correct ? 'true_positive' : 'false_positive';
  return outcome.correct ? 'false_negative' : 'true_negative';
}

export interface GateSummary {
  counts: Record<GateCall, number>;
  /** Of the trades approved, the share whose thesis was right. Null when none were approved. */
  precision: number | null;
  /** Of the theses that were right, the share approved. Null when none were right. */
  recall: number | null;
  /** Of the trades blocked, the share whose thesis was wrong — "was the refusal justified". */
  blockedCorrectly: number | null;
  /** Mean net return of approved theses, and of the ones refused. */
  approvedMeanReturn: number | null;
  blockedMeanReturn: number | null;
  resolved: number;
  notes: string[];
}

/**
 * Aggregate many classified decisions.
 *
 * Reports precision AND recall rather than accuracy, because accuracy rewards a gate that
 * approves nothing: refuse every trade in a market where most theses fail and accuracy looks
 * excellent while the system earns nothing. `blockedMeanReturn` is the number that catches this —
 * if the refused theses were on average profitable, the gate is destroying value however good its
 * true-negative count looks.
 */
export function summariseGateCalls(
  rows: ReadonlyArray<{ call: GateCall; outcome: ThesisOutcome; verdict: Verdict }>,
): GateSummary {
  const counts: Record<GateCall, number> = {
    true_positive: 0, false_positive: 0, true_negative: 0, false_negative: 0, unresolvable: 0,
  };
  for (const r of rows) counts[r.call] += 1;

  const approvedTotal = counts.true_positive + counts.false_positive;
  const rightTotal = counts.true_positive + counts.false_negative;
  const blockedTotal = counts.true_negative + counts.false_negative;

  const mean = (xs: number[]): number | null =>
    xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length;

  const approvedReturns = rows
    .filter((r) => wasApproved(r.verdict) && r.outcome.netReturn !== null)
    .map((r) => r.outcome.netReturn!);
  const blockedReturns = rows
    .filter((r) => !wasApproved(r.verdict) && r.outcome.netReturn !== null)
    .map((r) => r.outcome.netReturn!);

  const notes: string[] = [];
  if (counts.unresolvable > 0) {
    notes.push(
      `${counts.unresolvable} decision(s) recorded no direction, so there was nothing to validate. ` +
        `These are counted and excluded from every rate, not scored as correct.`,
    );
  }
  if (approvedTotal === 0 && blockedTotal > 0) {
    notes.push(
      'Nothing was approved in this window. A gate that blocks everything scores a perfect ' +
        'true-negative rate and earns nothing — read blockedMeanReturn, not blockedCorrectly.',
    );
  }

  return {
    counts,
    precision: approvedTotal === 0 ? null : counts.true_positive / approvedTotal,
    recall: rightTotal === 0 ? null : counts.true_positive / rightTotal,
    blockedCorrectly: blockedTotal === 0 ? null : counts.true_negative / blockedTotal,
    approvedMeanReturn: mean(approvedReturns),
    blockedMeanReturn: mean(blockedReturns),
    resolved: rows.length - counts.unresolvable,
    notes,
  };
}
