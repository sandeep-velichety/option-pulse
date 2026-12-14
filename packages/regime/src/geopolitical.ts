/**
 * `geopolitical-regime-v1` — wars, conflicts and geopolitical shocks as a regime input.
 *
 * WHY THIS USES A PUBLISHED INDEX INSTEAD OF A NEWS SCANNER
 *
 * The obvious build is an LLM reading world news and deciding what it means. Don't: the Federal
 * Reserve already built it, peer-reviewed it in the American Economic Review (Caldara & Iacoviello
 * 2022, AER 112(4)), and publishes it free — daily from 1985, monthly from 1900, updated weekly
 * at matteoiacoviello.com/gpr.htm, with an AI-built variant covering 1960–2026.
 *
 * Four things that beats a custom scanner on: it is validated, it has ~10,000 daily observations
 * to backtest against, it costs nothing in tokens, and — most importantly — it is a NUMBER, so it
 * cannot be contaminated by model memorisation the way scoring historical news text is. A model
 * asked about February 2022 knows exactly what happened next; the measured penalty is around 6
 * percentage points of spurious directional accuracy.
 *
 * WHY THIS IS A REGIME SCORE AND NOT AN EVENT STRATEGY
 *
 * "War breaks out → buy defence" cannot be validated. There have been perhaps 10–20 major shocks
 * since 1985 and roughly 1,100 observations are needed to separate a small edge from zero, so an
 * event study here can never reach significance — and the events are not even homogeneous
 * (9/11, the Gulf War, Russia–Ukraine and COVID share a label and nothing else). Treating GPR as
 * a CONTINUOUS variable turns 20 events into ~10,000 daily observations, which is the entire
 * difference between testable and not.
 *
 * STATUS: UNVALIDATED — see score.ts. This is also the most narrative-prone strategy class in
 * finance: "defence stocks rise in wartime" is among the most back-fitted claims in markets, and
 * confirming examples are trivial to find. The sector map below is deliberately declared as data,
 * BEFORE any backtest, so the number of variants tried can be counted honestly.
 */

import {
  cleanTail, percentileRank, percentileToContribution, changeOver, combine, MIN_HISTORY,
} from './score.js';
import type { RegimeScore, InputContribution } from './score.js';

/** ~1 trading year of daily GPR for percentile context. */
export const GEO_LOOKBACK = 252;

export const GEO_WEIGHTS = {
  level: 3,
  change: 2,
  threatsVsActs: 1,
} as const;

/** Days over which a GPR escalation is measured. */
export const GPR_CHANGE_DAYS = 5;

/** A GPR change of this fraction over GPR_CHANGE_DAYS maps to a full-strength contribution. */
export const GPR_FULL_SCALE_CHANGE = 0.5;

/**
 * PRE-REGISTERED sector map. Declared before any P&L is computed.
 *
 * `up` are expected to benefit from elevated geopolitical risk, `down` to suffer. This is the
 * single most over-fittable object in the package: every pairing below is intuitive, which is
 * exactly why it must be fixed in advance and counted as ONE variant. If a backtest is run with a
 * second map, that is two variants and the deflated-Sharpe penalty doubles.
 *
 * The Fed's own industry work is the better starting point than intuition — see "Measuring
 * Geopolitical Risk Exposure Across Industries: A Firm-Centered Approach" (FEDS Note, Aug 2025).
 */
export const GEO_SECTOR_MAP = {
  up: ['ITA', 'XAR', 'XLE', 'GLD', 'XLU'],
  down: ['XLY', 'JETS', 'XRT'],
} as const;

export interface GeoSeries {
  /** Headline GPR, oldest → newest. */
  gpr?: ReadonlyArray<number | null>;
  /** GPR Threats sub-index — anticipated risk. */
  gprThreats?: ReadonlyArray<number | null>;
  /** GPR Acts sub-index — realised events. */
  gprActs?: ReadonlyArray<number | null>;
}

export interface GeoRegimeScore extends RegimeScore {
  /** Sectors to tilt toward and away from. Empty unless the regime is risk_off. */
  tilt: { up: readonly string[]; down: readonly string[] };
  /**
   * Threats running hot relative to realised acts. The oldest piece of folklore in this area —
   * "sell the rumour, buy the news", markets bottoming AT the invasion — predicts that threats
   * and acts carry OPPOSITE signs. Two free series, one testable hypothesis. Null when either
   * sub-index is unavailable.
   */
  threatsExceedActs: boolean | null;
}

export function scoreGeopoliticalRegime(series: GeoSeries): GeoRegimeScore {
  const gpr = cleanTail(series.gpr ?? [], GEO_LOOKBACK);
  const latest = gpr.length > 0 ? gpr[gpr.length - 1]! : null;

  const contributions: Array<InputContribution & { weight: number }> = [];

  // 1. Level, as a percentile. HIGH geopolitical risk is risk-OFF, hence inverted.
  contributions.push(
    gpr.length < MIN_HISTORY
      ? {
          name: 'gpr_level', value: latest, contribution: null, weight: GEO_WEIGHTS.level,
          note: series.gpr === undefined ? 'series not supplied' : `only ${gpr.length} observations, need ${MIN_HISTORY}`,
        }
      : {
          name: 'gpr_level',
          value: latest,
          contribution: percentileToContribution(percentileRank(gpr, latest!), true),
          weight: GEO_WEIGHTS.level,
        },
  );

  // 2. Escalation. A rising index is risk-off even from a modest level.
  const change = changeOver(gpr, GPR_CHANGE_DAYS);
  contributions.push({
    name: 'gpr_change',
    value: change,
    contribution: change === null ? null : Math.max(-1, Math.min(1, -change / GPR_FULL_SCALE_CHANGE)),
    weight: GEO_WEIGHTS.change,
    ...(change === null ? { note: `need ${GPR_CHANGE_DAYS + 1} observations` } : {}),
  });

  // 3. Threats vs acts. Both normalised to their own percentile first — the sub-indices are not
  //    on a comparable scale, so a raw ratio would be meaningless.
  const threats = cleanTail(series.gprThreats ?? [], GEO_LOOKBACK);
  const acts = cleanTail(series.gprActs ?? [], GEO_LOOKBACK);
  let threatsExceedActs: boolean | null = null;
  if (threats.length >= MIN_HISTORY && acts.length >= MIN_HISTORY) {
    const pT = percentileRank(threats, threats[threats.length - 1]!);
    const pA = percentileRank(acts, acts[acts.length - 1]!);
    if (pT !== null && pA !== null) {
      threatsExceedActs = pT > pA;
      // Anticipation without realisation is read as the milder state, so the contribution is the
      // gap: threats ahead of acts pulls the score UP relative to acts ahead of threats.
      contributions.push({
        name: 'threats_vs_acts',
        value: pT - pA,
        contribution: Math.max(-1, Math.min(1, (pT - pA) * 2)),
        weight: GEO_WEIGHTS.threatsVsActs,
      });
    }
  } else {
    contributions.push({
      name: 'threats_vs_acts', value: null, contribution: null, weight: GEO_WEIGHTS.threatsVsActs,
      note: 'GPR Threats and Acts sub-indices both required',
    });
  }

  const base = combine(contributions, 'geopolitical-regime-v1');
  return {
    ...base,
    threatsExceedActs,
    // A tilt is only expressed when risk is actually elevated. A calm regime gets no sector view:
    // the whole claim is about what happens under stress, so asserting a tilt otherwise would be
    // inventing signal from nothing.
    tilt: base.label === 'risk_off'
      ? { up: GEO_SECTOR_MAP.up, down: GEO_SECTOR_MAP.down }
      : { up: [], down: [] },
  };
}
