/**
 * Position manager for long crypto positions that have no broker-side stop/target:
 * decides whether to HOLD, ADD (cost-average) or EXIT — in one place, so averaging and
 * stops cannot contradict each other.
 *
 * Averaging is conditional, never mechanical. A price drop alone is not a reason to buy
 * more: an add only happens when there is a real discount AND the sell-off is not still
 * accelerating AND the price has stopped making new lows AND the new average is within
 * reach of a plausible rebound AND portfolio risk limits allow it. Otherwise the result is
 * HOLD with the list of blockers, so every skipped add is explainable.
 *
 * Exits target the LOWERED average cost: after an add the break-even moves down, so the
 * position can be closed below the original entry price at a profit (recovery) or a reduced
 * loss (loss_reduction, when a recovery stalls). Long-only. Pure: no I/O, no clock reads.
 */

import { MAX_POSITION_NAV_FRACTION } from "./limits.js";

export type ManageReason =
  /** Halve (or part-sell) a losing position when the evidence says it has further to fall. */
  | "derisk"
  | "take_profit"
  | "recovery"
  | "loss_reduction"
  | "stop_loss"
  | "time_exit"
  | "averaging_add"
  /** At the decision point, the evidence says the fall is not over: take the loss now. */
  | "no_recovery_expected"
  /** Was meaningfully underwater and has climbed back to break-even: get out whole. */
  | "breakeven_escape"
  /** A winner that has given back part of its peak gain. Lets it run instead of a flat target. */
  | "trailing_stop";

export interface ManageConfig {
  // --- averaging ladder ---
  maxAdds: number; // max additional tranches after the opening buy
  addStepFraction: number; // each add needs price this far below the reference (last add or avg cost)
  trancheNavFraction: number; // size of each add, as a fraction of NAV
  maxPositionNavFraction: number; // hard cap: position cost basis incl. the add. Defaults to the gate's own limit.
  // --- "does it make sense?" filters ---
  maxDayDropFraction: number; // do not add into a day that is down more than this
  volumeSpikeZ: number; // ... or a down day on volume at/above this z-score (distribution)
  stabiliseLookback: number; // closes examined for "still making new lows"
  stabiliseBounceFraction: number; // price must be at least this far above the lowest recent close
  maxReboundToBreakeven: number; // new average may be at most this far above the price (else out of reach)
  // --- exits ---
  takeProfitFraction: number; // default target above average cost (clamped to the ranges below)
  minTakeProfitFraction: number;
  maxTakeProfitFraction: number;
  recoveryProfitFraction: number; // after an add: exit once price is this far ABOVE the lowered average
  lossReductionFraction: number; // after an add: accept a loss up to this fraction below average...
  stallDays: number; // ...once this many days have passed since the last add without recovery
  maxLossNavFraction: number; // hard stop: unrealised loss on the position, as a fraction of NAV
  hardStopFraction: number; // price stop while the ladder still has rungs: this far below the reference
  finalStopFraction: number; // tighter stop once the ladder is used up (no more averaging to rely on)
  /**
   * PARTIAL DE-RISK — cut exposure before a loss compounds.
   *
   * Asked for as "open a short position of about 50%" against a losing long. At Alpaca that is
   * not available: the account NETS positions, so a short against a long merely reduces the long.
   * It is also economically the same trade — long 8 then short 4 leaves 4 shares exposed, and
   * selling 4 leaves 4 shares exposed, with identical P&L from that point and no borrow cost. So
   * the mechanism is a partial SELL.
   *
   * Fires when the position is `deriskAtLoss` underwater AND the same bearish filters that would
   * refuse an averaging add are tripped — i.e. the tape says there is further to fall. Selling
   * `deriskFraction` halves what a continued decline can cost, at the price of halving any
   * recovery. That trade-off is the entire point: bounding the loss is worth more than the tail of
   * a recovery the evidence does not support.
   *
   * Deliberately BEFORE the -20% decision point, so the position arrives there smaller.
   * null disables it.
   */
  deriskAtLoss: number | null;
  /** Fraction of the position to sell. 0.5 halves it. */
  deriskFraction: number;
  /** How many times one position may be de-risked, so it cannot be whittled to dust. */
  maxDerisks: number;

  /**
   * BREAK-EVEN ESCAPE — minimise a loss that is already recovering.
   *
   * Between 0% and the -20% decision point the manager used to do nothing: a position that fell
   * 13%, clawed back to +1%, and then rolled over again would give the whole recovery back while
   * waiting for a +30% target that may never come. A position that has been meaningfully
   * underwater and returns to break-even is a chance to get out whole, and taking it is worth
   * more than the tail of a target it is statistically unlikely to reach.
   *
   * Only applies once the position has been at least `breakevenEscapeAfterDrawdown` underwater —
   * otherwise every ordinary wobble would close a healthy position at +1%.
   * null disables it.
   */
  breakevenEscapeAfterDrawdown: number | null;
  /** Exit at avg cost times (1 + this). Must clear round-trip costs, or "break-even" is a loss. */
  breakevenEscapeBuffer: number;

  /**
   * TRAILING STOP — maximise a winner instead of capping it.
   *
   * A flat take-profit exits at +30% whether the move is exhausted or still running, which caps
   * exactly the trades that pay for the losers. Once a position is up `trailActivate`, the trail
   * governs instead: it exits only after giving back `trailGiveBack` of the PEAK gain, so a
   * position that runs to +80% is held, and one that runs to +40% and fades to +27% is closed.
   *
   * When enabled the flat take-profit is SKIPPED above the activation level — otherwise it would
   * fire first and the trail could never engage.
   * null disables it, restoring the flat target.
   */
  trailActivate: number | null;
  /** Fraction of the peak gain surrendered before exiting. 0.33 exits after giving back a third. */
  trailGiveBack: number;

  /**
   * The decision point. When the position is this far below average cost AND the add is declined
   * by BEARISH evidence (still making new lows, sell-off accelerating, distribution volume,
   * break-even out of reach), exit at that loss instead of holding and hoping.
   *
   * Capacity blockers (ladder exhausted, circuit breaker, daily loss limit, position cap) do NOT
   * trigger this: they say we cannot afford to average, which is a fact about us, not evidence
   * about the stock. Those still fall through to HOLD and the price stops below.
   *
   * null disables the branch (the original crypto behaviour: decline the add, keep holding).
   */
  exitOnBearishBlockAtLossFraction: number | null;
  underwaterMaxHoldDays: number; // time exit for a losing position
  defaultMaxHoldDays: number; // time exit for a profitable position when the thesis horizon is unknown
  holdGraceDays: number;
  // --- portfolio risk limits (mirror the risk gate) ---
  maxDrawdownFraction: number;
  dailyLossLimitFraction: number;
  blockOnHaltLevel: number;
}

export const DEFAULT_MANAGE_CONFIG: ManageConfig = {
  maxAdds: 2,
  addStepFraction: 0.07,
  trancheNavFraction: 0.01,
  maxPositionNavFraction: MAX_POSITION_NAV_FRACTION,
  maxDayDropFraction: 0.03,
  volumeSpikeZ: 3,
  stabiliseLookback: 7,
  stabiliseBounceFraction: 0.01,
  maxReboundToBreakeven: 0.12,
  takeProfitFraction: 0.2,
  minTakeProfitFraction: 0.1,
  maxTakeProfitFraction: 0.4,
  recoveryProfitFraction: 0.005,
  lossReductionFraction: 0.03,
  stallDays: 10,
  maxLossNavFraction: 0.03,
  hardStopFraction: 0.2,
  finalStopFraction: 0.1,
  deriskAtLoss: null,
  deriskFraction: 0.5,
  maxDerisks: 1,
  breakevenEscapeAfterDrawdown: null,
  breakevenEscapeBuffer: 0.01,
  trailActivate: null,
  trailGiveBack: 0.33,
  exitOnBearishBlockAtLossFraction: null,
  underwaterMaxHoldDays: 45,
  defaultMaxHoldDays: 14,
  holdGraceDays: 1,
  maxDrawdownFraction: 0.1,
  dailyLossLimitFraction: 0.02,
  blockOnHaltLevel: 2,
};

/**
 * Stock preset: +30% take profit, -20% decision point.
 *
 * The operator's spec was "sell at +30%; at -20% either cost-average if it will bounce, or sell".
 * That is a branch, not two stops, because a single price cannot be both an add trigger and an
 * exit trigger. Mapped as:
 *
 *   +30%  -> exit, take_profit
 *   -20%  -> ADD one tranche IF the sell-off has demonstrably stabilised
 *         -> EXIT at the loss (no_recovery_expected) if the evidence is still bearish
 *         -> HOLD if the only objection is our own capacity
 *   -35%  -> hard price stop, whatever anything else says
 *
 * Why the hard stop sits below the decision point: averaging down is the one move that converts a
 * bounded loss into a larger one, so the ladder needs a floor that no judgement can talk its way
 * past. maxAdds is 1 here rather than 2 — a -20% step is already a wide rung, and two of them
 * would put the average far from any plausible rebound.
 *
 * maxReboundToBreakeven is 0.16, not the crypto 0.12, for arithmetic reasons: entry 100 -> 80 is
 * -20%, and an equal-size add there sets the average near 90, which needs +12.5% from 80 to reach
 * break-even. At 0.12 the add would be rejected as out of reach almost every time and the branch
 * would never fire.
 */
export const STOCK_MANAGE_CONFIG: ManageConfig = {
  ...DEFAULT_MANAGE_CONFIG,
  takeProfitFraction: 0.30,
  minTakeProfitFraction: 0.30,
  maxTakeProfitFraction: 0.30,
  addStepFraction: 0.20,
  maxAdds: 1,
  // Cut exposure at -12%, before the -20% decision point, when the tape says there is further to
  // fall. Halves the position once; the remainder runs under the normal rules.
  deriskAtLoss: 0.12,
  deriskFraction: 0.5,
  maxDerisks: 1,
  // Minimise losses: once a position has been 8% underwater, take break-even plus enough to
  // cover the round trip rather than holding out for the target.
  breakevenEscapeAfterDrawdown: 0.08,
  breakevenEscapeBuffer: 0.02,
  // Maximise winners: start trailing at +15%, exit after giving back a third of the peak gain.
  // Above +15% the flat +30% target no longer applies, so a runner is not capped.
  trailActivate: 0.15,
  trailGiveBack: 0.33,
  exitOnBearishBlockAtLossFraction: 0.20,
  maxReboundToBreakeven: 0.16,
  // After an add, escape rather than hold out for the +30% target. The point of averaging is to
  // get out of trouble, so the ladder below fires long before take_profit can.
  //
  // 2%, not the crypto 0.5%.
  //
  // CORRECTION (2026-12-17): this comment previously justified the 2% by claiming a round trip
  // "costs ~80bp all-in, so a 0.5% profit exit nets a LOSS". That figure was wrong. The shared
  // cost model (`packages/eval/costs.ts`: MIN_SLIPPAGE_BPS 2 per side) charges ~4bp round trip on
  // a liquid name, so 0.5% would net about +0.46% — a real if small profit, not a loss.
  //
  // The 2% is kept, on an honest rationale: a 0.5% exit is not WRONG, it is not worth the trade.
  // Taking a position off for 46bp after it has been underwater enough to need averaging spends
  // the ladder's one add for almost nothing, and leaves no room for the slippage a stressed name
  // actually shows (the 2bp floor is calibrated on calm large-caps, not on the kind of tape that
  // put the position 20% down in the first place). Raise it only if you would rather ride an
  // averaged position for a larger gain.
  recoveryProfitFraction: 0.02,
  // A stalled recovery: accept 3% below the LOWERED average. After an add at -20% that is roughly
  // -11% against the original entry — the loss cut by about half, which is the goal.
  lossReductionFraction: 0.03,
  stallDays: 7,
  hardStopFraction: 0.35,
  finalStopFraction: 0.25,
  maxLossNavFraction: 0.02,
};

export interface ManageInput {
  /** Average cost of the whole position. */
  entryPrice: number;
  lastPrice: number;
  qty: number;
  navUsd: number;
  haltLevel: number;
  drawdownFraction: number;
  dailyPnlUsd: number;
  /** Tranches added after the opening buy. */
  adds: number;
  /** Partial sells already taken on this position. Omit for 0. */
  derisks?: number;
  /** Price at the most recent add (null if there has been none). */
  lastAddPrice?: number | null;
  lastAddAt?: Date | null;
  /** When the position was opened, and the thesis horizon in days, if known. */
  openedAt?: Date | null;
  horizonDays?: number | null;
  /** Absolute take-profit from the opening intent, if known. */
  intentTakeProfitPrice?: number | null;
  // market context (from the latest snapshot)
  prevClose?: number | null;
  volumeZ?: number | null;
  /** Daily closes oldest → newest; the last element may be today's partial bar. */
  recentCloses?: ReadonlyArray<number>;
  /**
   * Lowest and highest price seen SINCE ENTRY. Both optional: when absent they fall back to the
   * `recentCloses` window, which is an approximation — that window may not reach back to entry,
   * so a long-held position's true excursion can be understated. Supplying them explicitly is
   * better, and the fallback is there so the mechanisms still work rather than silently not
   * firing when the caller has no excursion tracking yet.
   */
  lowestSinceEntry?: number | null;
  highestSinceEntry?: number | null;
  now: Date;
}

export interface ManageResult {
  action: "hold" | "add" | "exit" | "derisk";
  reason: ManageReason | null;
  detail: string;
  /** For action 'add': USD to buy. */
  notionalUsd?: number;
  /** For action 'derisk': units to SELL, a fraction of the position rather than all of it. */
  sellQty?: number;
  /** For action 'add': the average cost after the add. */
  newAvgEntry?: number;
  /** Why an add was NOT made (only filled when a discount existed but something said no). */
  blockers: string[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const pct = (x: number) => `${(x * 100).toFixed(2)}%`;

export function managePosition(
  i: ManageInput,
  cfg: ManageConfig = DEFAULT_MANAGE_CONFIG,
): ManageResult {
  const none: string[] = [];
  const { entryPrice: avg, lastPrice: last, qty, navUsd: nav, now } = i;

  if (!ok(avg) || !ok(last) || !ok(qty)) {
    return { action: "hold", reason: null, detail: `invalid inputs avg=${avg} last=${last} qty=${qty} — no action`, blockers: none };
  }

  const vsAvg = last / avg - 1;
  const lossUsd = Math.max(0, (avg - last) * qty);
  const heldDays =
    i.openedAt instanceof Date && !Number.isNaN(i.openedAt.getTime())
      ? (now.getTime() - i.openedAt.getTime()) / 86_400_000
      : null;
  const adds = Math.max(0, i.adds);
  const refPrice = ok(i.lastAddPrice) ? i.lastAddPrice : avg;

  // Excursions since entry. Fall back to the recentCloses window when the caller has no explicit
  // tracking — approximate, and noted as such in ManageInput.
  const closesWindow = i.recentCloses ?? [];
  const lowSince = ok(i.lowestSinceEntry)
    ? i.lowestSinceEntry
    : (closesWindow.length > 0 ? Math.min(...closesWindow, last) : last);
  const highSince = ok(i.highestSinceEntry)
    ? i.highestSinceEntry
    : (closesWindow.length > 0 ? Math.max(...closesWindow, last) : last);
  const worstDrawdown = 1 - lowSince / avg;   // positive when it has been underwater
  const peakGain = highSince / avg - 1;       // positive when it has been in profit

  // Signals that the fall is not over. Computed ONCE here and reused by both the de-risk below
  // and the averaging blockers further down — duplicating them would let the two drift, and a
  // de-risk that fired on different evidence than the add it pre-empts would be incoherent.
  const dayChange = ok(i.prevClose) ? last / i.prevClose - 1 : 0;
  const bearishNow: string[] = [];
  if (dayChange < -cfg.maxDayDropFraction) {
    bearishNow.push(`sell-off still accelerating: ${pct(dayChange)} today`);
  }
  if (typeof i.volumeZ === "number" && i.volumeZ >= cfg.volumeSpikeZ && dayChange < 0) {
    bearishNow.push(`high-volume down day (volume z=${i.volumeZ.toFixed(1)}) — distribution, not a bottom`);
  }
  {
    const w = i.recentCloses ?? [];
    if (w.length >= cfg.stabiliseLookback) {
      const lowest = Math.min(...w.slice(-cfg.stabiliseLookback));
      if (last < lowest * (1 + cfg.stabiliseBounceFraction)) {
        bearishNow.push(
          `still making new lows (price ${last} within ${pct(cfg.stabiliseBounceFraction)} of the ` +
            `${cfg.stabiliseLookback}-day low ${lowest.toFixed(2)})`,
        );
      }
    }
  }

  // 1. TRAILING STOP — maximise a winner. Checked BEFORE take profit, and it suppresses the flat
  //    target above the activation level: otherwise the target fires first and the trail can
  //    never engage, which is exactly the capping behaviour this exists to remove.
  const trailOn = cfg.trailActivate !== null && peakGain >= cfg.trailActivate;
  if (trailOn) {
    const giveBack = peakGain * cfg.trailGiveBack;
    const trailFloor = avg * (1 + peakGain - giveBack);
    if (last <= trailFloor) {
      return {
        action: "exit",
        reason: "trailing_stop",
        detail:
          `peaked at ${pct(peakGain)} vs avg cost ${avg.toFixed(2)}, now ${pct(vsAvg)} — gave back ` +
          `${pct(cfg.trailGiveBack)} of the gain (trail floor ${trailFloor.toFixed(2)})`,
        blockers: none,
      };
    }
  }

  // 2. Take profit — skipped while the trail is governing, so a runner is not capped.
  const tpFrac = clamp(
    ok(i.intentTakeProfitPrice) && i.intentTakeProfitPrice > avg
      ? i.intentTakeProfitPrice / avg - 1
      : cfg.takeProfitFraction,
    cfg.minTakeProfitFraction,
    cfg.maxTakeProfitFraction,
  );
  if (!trailOn && last >= avg * (1 + tpFrac)) {
    return { action: "exit", reason: "take_profit", detail: `price ${last} is ${pct(vsAvg)} vs avg cost ${avg.toFixed(2)} (target +${pct(tpFrac)})`, blockers: none };
  }

  // 4. Recovery: after an add the break-even is lower, so a smaller bounce gets us out.
  //
  // Bounded above by the trail activation for the same reason as the break-even escape below:
  // recovery is an ESCAPE mechanism, and a position that has run well past the lowered average is
  // no longer escaping, it is winning. Without the ceiling an averaged position exits at +2%
  // however far it runs, which caps exactly the trades that pay for the losers.
  if (
    adds > 0 &&
    last >= avg * (1 + cfg.recoveryProfitFraction) &&
    vsAvg < (cfg.trailActivate ?? Infinity)
  ) {
    return { action: "exit", reason: "recovery", detail: `recovered to ${pct(vsAvg)} vs LOWERED avg cost ${avg.toFixed(2)} after ${adds} add(s) — selling below the original entry for a profit`, blockers: none };
  }

  // 5. BREAK-EVEN ESCAPE — minimise a loss that is already recovering.
  //
  // A position that fell far enough to matter and has climbed back to break-even gets out WHOLE,
  // rather than holding for a target it is unlikely to reach and risking the recovery being given
  // back. This closes the gap between 0% and the -20% decision point, where the manager used to
  // do nothing at all.
  //
  // Bounded ABOVE as well as below, which the first version was not: without a ceiling it fired
  // on every profitable exit of a position that had ever dipped, mislabelling a +30% win as an
  // "escape" and pre-empting both take_profit and recovery. Above the trail activation the
  // position is a winner and the trail governs; this band is only the near-break-even zone.
  if (
    cfg.breakevenEscapeAfterDrawdown !== null &&
    worstDrawdown >= cfg.breakevenEscapeAfterDrawdown &&
    last >= avg * (1 + cfg.breakevenEscapeBuffer) &&
    vsAvg < (cfg.trailActivate ?? cfg.takeProfitFraction)
  ) {
    return {
      action: "exit",
      reason: "breakeven_escape",
      detail:
        `was ${pct(-worstDrawdown)} underwater (low ${lowSince.toFixed(2)}) and has recovered to ` +
        `${pct(vsAvg)} vs avg cost ${avg.toFixed(2)} — taking break-even plus ` +
        `${pct(cfg.breakevenEscapeBuffer)} rather than holding for the target`,
      blockers: none,
    };
  }

  // 6. Loss reduction: a stalled recovery — take the smaller loss rather than wait.
  if (adds > 0 && i.lastAddAt instanceof Date) {
    const sinceAdd = (now.getTime() - i.lastAddAt.getTime()) / 86_400_000;
    if (sinceAdd >= cfg.stallDays && last >= avg * (1 - cfg.lossReductionFraction)) {
      return { action: "exit", reason: "loss_reduction", detail: `recovery stalled ${sinceAdd.toFixed(1)}d after last add; price is ${pct(vsAvg)} vs lowered avg cost — closing to cut the loss`, blockers: none };
    }
  }

  // 7. Hard stops.
  if (nav > 0 && lossUsd >= cfg.maxLossNavFraction * nav) {
    return { action: "exit", reason: "stop_loss", detail: `unrealised loss $${lossUsd.toFixed(0)} >= ${pct(cfg.maxLossNavFraction)} of NAV ($${(cfg.maxLossNavFraction * nav).toFixed(0)})`, blockers: none };
  }
  // Price stop, measured below the reference (the last add, else the average cost). It applies
  // whether or not an add is still possible, so a position that cannot be averaged (over the cap,
  // filters blocking, dry-run) is never left without a price stop. Averaging rungs sit at -7%/-14%,
  // above the -20% stop, so the ladder still has room to work before the stop is reached.
  const stopFrac = adds >= cfg.maxAdds ? cfg.finalStopFraction : cfg.hardStopFraction;
  if (last <= refPrice * (1 - stopFrac)) {
    return { action: "exit", reason: "stop_loss", detail: `price ${last} is ${pct(last / refPrice - 1)} below the ${ok(i.lastAddPrice) ? "last add" : "average cost"} ${refPrice.toFixed(2)} (stop at -${pct(stopFrac)}${adds >= cfg.maxAdds ? ", ladder exhausted" : ""})`, blockers: none };
  }

  // 8. Time exit. A loser gets a long leash (it is being averaged); a winner follows the thesis
  //    horizon — EXCEPT while the trail is governing.
  //
  //    Note what the default leashes imply: a winner gets `defaultMaxHoldDays` (14) and a loser
  //    `underwaterMaxHoldDays` (45). That is backwards for "maximise winners, minimise losers" —
  //    it forces a runner out after a fortnight while giving a losing position six weeks. The
  //    asymmetry is left in place for an un-trailed position, where a stale thesis genuinely
  //    should expire, but a position whose trail is active has an objective reason to still be
  //    open and is exempt: the trail, not the calendar, decides when a winner is finished.
  if (heldDays !== null && !trailOn) {
    const limit =
      vsAvg < 0
        ? cfg.underwaterMaxHoldDays
        : (ok(i.horizonDays) ? i.horizonDays : cfg.defaultMaxHoldDays) + cfg.holdGraceDays;
    if (heldDays >= limit) {
      return { action: "exit", reason: "time_exit", detail: `held ${heldDays.toFixed(1)}d >= ${limit}d limit (${pct(vsAvg)} vs avg cost)`, blockers: none };
    }
  }

  // 9. PARTIAL DE-RISK — cut exposure before the loss compounds.
  //
  // Asked for as "open a short of about 50% against the losing long". At Alpaca that is not a
  // thing: the account NETS positions, so a short against a long merely reduces the long. It is
  // also the same trade economically — long 8 then short 4 leaves 4 shares exposed, and selling 4
  // leaves 4 shares exposed, identical P&L from here and no borrow cost. So it is a partial SELL.
  //
  // Gated on the SAME bearish evidence that would refuse an averaging add, which is the coherent
  // pairing: when the tape says there is further to fall, halve the position; when it says the
  // sell-off has stabilised, the add below is allowed instead. The two can never both be right.
  if (
    cfg.deriskAtLoss !== null &&
    (i.derisks ?? 0) < cfg.maxDerisks &&
    vsAvg <= -cfg.deriskAtLoss + 1e-9 &&   // epsilon: 88/100-1 is -0.12000000000000002
    // Bounded BELOW by the decision point: this is the shallow-loss band only. Past -20% the
    // decision point governs — add if the sell-off stabilised, exit in full on bearish evidence —
    // and a half-sell there would pre-empt the full exit that the evidence actually calls for.
    (cfg.exitOnBearishBlockAtLossFraction === null ||
      // Epsilon on this side too: a position exactly at the decision point computes as
      // -0.19999999999999996, which is strictly greater than -0.20, so without it the band would
      // swallow the boundary case and half-sell where a full exit is called for.
      vsAvg > -cfg.exitOnBearishBlockAtLossFraction + 1e-9) &&
    bearishNow.length > 0
  ) {
    const sellQty = i.qty * cfg.deriskFraction;
    if (sellQty > 0) {
      return {
        action: "derisk",
        reason: "derisk",
        detail:
          `${pct(vsAvg)} vs avg cost ${avg.toFixed(2)} and the fall looks unfinished ` +
          `(${bearishNow.join("; ")}) — selling ${pct(cfg.deriskFraction)} of the position ` +
          `(${sellQty} of ${i.qty}) to halve what a further decline costs`,
        sellQty,
        blockers: none,
      };
    }
  }

  // 10. Should we cost-average? Only when it makes sense.
  const discountOk = last <= refPrice * (1 - cfg.addStepFraction);
  if (!discountOk) {
    return { action: "hold", reason: null, detail: `hold: ${pct(vsAvg)} vs avg cost ${avg.toFixed(2)}; add needs price <= ${(refPrice * (1 - cfg.addStepFraction)).toFixed(2)} (${pct(-cfg.addStepFraction)} below ${ok(i.lastAddPrice) ? "last add" : "avg cost"})`, blockers: none };
  }

  // Two kinds of "no". `blockers` are our own capacity limits; `bearish` is evidence about the
  // stock itself. Only the latter can turn a declined add into an exit.
  const blockers: string[] = [];
  const bearish: string[] = [];
  if (adds >= cfg.maxAdds) blockers.push(`ladder exhausted (${adds}/${cfg.maxAdds} adds)`);
  if (i.haltLevel >= cfg.blockOnHaltLevel) blockers.push(`circuit breaker level ${i.haltLevel}`);
  if (i.drawdownFraction >= cfg.maxDrawdownFraction) blockers.push(`portfolio drawdown ${pct(i.drawdownFraction)} >= ${pct(cfg.maxDrawdownFraction)}`);
  if (nav > 0 && i.dailyPnlUsd < -cfg.dailyLossLimitFraction * nav) blockers.push(`daily loss limit hit (${i.dailyPnlUsd.toFixed(0)})`);

  const tranche = nav * cfg.trancheNavFraction;
  if (!(tranche > 0)) blockers.push("no NAV to size a tranche");
  if (nav > 0 && qty * avg + tranche > cfg.maxPositionNavFraction * nav) {
    blockers.push(`position cost cap: $${(qty * avg).toFixed(0)} + $${tranche.toFixed(0)} > ${pct(cfg.maxPositionNavFraction)} of NAV`);
  }

  // Reuse the signals computed at the top rather than recomputing them.
  bearish.push(...bearishNow);
  const closes = i.recentCloses ?? [];
  if (closes.length < cfg.stabiliseLookback) {
    blockers.push(`insufficient history (${closes.length}/${cfg.stabiliseLookback} closes)`);
  }

  let newAvg: number | undefined;
  if (tranche > 0) {
    newAvg = (qty * avg + tranche) / (qty + tranche / last);
    const rebound = newAvg / last - 1;
    if (rebound > cfg.maxReboundToBreakeven) {
      bearish.push(`break-even out of reach: needs +${pct(rebound)} even after averaging (max ${pct(cfg.maxReboundToBreakeven)})`);
    }
  }

  const allBlockers = [...blockers, ...bearish];

  // The decision point: deep enough to matter, and the evidence says the fall is not over.
  const thr = cfg.exitOnBearishBlockAtLossFraction;
  // EPS because 80/100 - 1 is -0.19999999999999996, which is not <= -0.20: without it a
  // position sitting exactly on the decision point silently never fires.
  if (thr !== null && bearish.length > 0 && vsAvg <= -thr + 1e-9) {
    return {
      action: "exit",
      reason: "no_recovery_expected",
      detail:
        `price ${last} is ${pct(vsAvg)} vs avg cost ${avg.toFixed(2)} (decision point -${pct(thr)}) ` +
        `and averaging was declined on bearish evidence: ${bearish.join("; ")} — taking the loss`,
      blockers: allBlockers,
    };
  }

  if (allBlockers.length > 0) {
    return { action: "hold", reason: null, detail: `hold: ${pct(vsAvg)} vs avg cost; add declined`, blockers: allBlockers };
  }

  return {
    action: "add",
    reason: "averaging_add",
    notionalUsd: tranche,
    newAvgEntry: newAvg,
    detail: `add #${adds + 1}/${cfg.maxAdds}: $${tranche.toFixed(0)} at ${last} (${pct(vsAvg)} vs avg cost); lowers average cost ${avg.toFixed(2)} -> ${newAvg!.toFixed(2)}; sell-off has stabilised`,
    blockers: none,
  };
}
