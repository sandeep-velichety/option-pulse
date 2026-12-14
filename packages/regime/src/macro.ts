/**
 * `macro-regime-v1` — bond and credit markets as a risk-appetite gauge for equities.
 *
 * The question this answers is the one asked directly: does what the US is doing in bonds today
 * tell you anything about equities tomorrow? Everything here is free, numeric and has decades of
 * daily history, which matters for two reasons — roughly 10,000 observations is enough to actually
 * test, and a number cannot be memorised by a language model the way news text can.
 *
 * Series (all FRED, all free, a key is instant):
 *   T10Y2Y        10y−2y Treasury spread, published directly.   from 1976
 *   T10Y3M        10y−3m Treasury spread.                        from 1982
 *   BAMLH0A0HYM2  High-yield option-adjusted spread.             from 1996
 *   VIXCLS        VIX.                                           from 1990
 *   plus TLT closes from Alpaca (free SIP) for the flight-to-safety leg.
 *
 * Reading of each leg, and why:
 *   - **Term spread**: a NARROW or inverted curve is the classic recession signal, so a low
 *     percentile is risk-off. Note the well-known caveat: inversions lead downturns by quarters,
 *     not days, so this leg is slow and should not dominate.
 *   - **Credit spread**: the fastest honest risk gauge there is. Credit markets reprice default
 *     risk before equities do; a WIDE high-yield spread is risk-off. Highest weight here.
 *   - **VIX**: a HIGH level is risk-off, but it mean-reverts hard, so it is weighted below credit.
 *   - **TLT momentum**: bonds rallying hard is a flight to safety, i.e. risk-off for equities.
 *     This is the leg most likely to be redundant with the term spread — the backtest should
 *     check whether it adds anything, and it should be dropped if not.
 *
 * STATUS: UNVALIDATED — see score.ts. The weights below are pre-registered guesses fixed before
 * any P&L was computed. They are NOT findings.
 */

import {
  cleanTail, percentileRank, percentileToContribution, changeOver, combine,
  MIN_HISTORY,
} from './score.js';
import type { RegimeScore, InputContribution } from './score.js';

/** Observations used for percentile context: ~1 trading year. */
export const MACRO_LOOKBACK = 252;

/** Pre-registered weights. Credit leads, the curve is slow, TLT is probably redundant. */
export const MACRO_WEIGHTS = {
  creditSpread: 3,
  vix: 2,
  termSpread: 2,
  tltMomentum: 1,
} as const;

/** Days over which a TLT rally counts as a flight to safety. */
export const TLT_MOMENTUM_DAYS = 20;

/** A TLT move of this size over TLT_MOMENTUM_DAYS maps to a full-strength contribution. */
export const TLT_FULL_SCALE_MOVE = 0.06;

export interface MacroSeries {
  /** Oldest → newest. Nulls are permitted (holidays, gaps) and are dropped, never filled. */
  termSpread?: ReadonlyArray<number | null>;
  creditSpread?: ReadonlyArray<number | null>;
  vix?: ReadonlyArray<number | null>;
  tltClose?: ReadonlyArray<number | null>;
}

function leg(
  name: string,
  series: ReadonlyArray<number | null> | undefined,
  invert: boolean,
  weight: number,
): InputContribution & { weight: number } {
  const tail = cleanTail(series ?? [], MACRO_LOOKBACK);
  const value = tail.length > 0 ? tail[tail.length - 1]! : null;
  if (tail.length < MIN_HISTORY) {
    return {
      name, value, contribution: null, weight,
      note: series === undefined
        ? 'series not supplied'
        : `only ${tail.length} usable observations, need ${MIN_HISTORY}`,
    };
  }
  return {
    name,
    value,
    contribution: percentileToContribution(percentileRank(tail, value!), invert),
    weight,
  };
}

/**
 * Score the macro regime.
 *
 * Inversion sense, stated explicitly because getting a sign backwards here would silently invert
 * the whole strategy and still look plausible:
 *   termSpread   — HIGH percentile is risk-ON  → not inverted
 *   creditSpread — HIGH percentile is risk-OFF → inverted
 *   vix          — HIGH percentile is risk-OFF → inverted
 *   tltMomentum  — bonds UP is risk-OFF        → handled separately below
 */
export function scoreMacroRegime(series: MacroSeries): RegimeScore {
  const contributions: Array<InputContribution & { weight: number }> = [
    leg('term_spread', series.termSpread, false, MACRO_WEIGHTS.termSpread),
    leg('credit_spread', series.creditSpread, true, MACRO_WEIGHTS.creditSpread),
    leg('vix', series.vix, true, MACRO_WEIGHTS.vix),
  ];

  // TLT is a momentum leg, not a percentile leg: the LEVEL of a bond ETF says nothing (it tracks
  // rates over decades), but a sharp rally over a few weeks is a recognisable flight to safety.
  const tlt = cleanTail(series.tltClose ?? [], MACRO_LOOKBACK);
  const move = changeOver(tlt, TLT_MOMENTUM_DAYS);
  contributions.push({
    name: 'tlt_momentum',
    value: move,
    // Bonds up → risk-off → negative contribution, hence the leading minus.
    contribution: move === null ? null : Math.max(-1, Math.min(1, -move / TLT_FULL_SCALE_MOVE)),
    weight: MACRO_WEIGHTS.tltMomentum,
    ...(move === null
      ? { note: series.tltClose === undefined ? 'series not supplied' : `need ${TLT_MOMENTUM_DAYS + 1} observations` }
      : {}),
  });

  return combine(contributions, 'macro-regime-v1');
}
