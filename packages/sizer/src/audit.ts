/**
 * Daily audit of OPEN positions against the gate's own limits.
 *
 * WHY THIS IS SEPARATE FROM THE GATE
 *
 * `riskGate` checks a trade intent at the moment it is created. Nothing re-examines a position
 * once it is open, so a position can sit indefinitely at a size the gate would never have
 * approved — which is precisely what happened: a 30-share MSFT short at ~$13.7k against a $98k
 * NAV, roughly 13.7%, above even the raised 10% cap and more than double the 5% cap in force when
 * it was opened. It had been in the book unremarked.
 *
 * Three ways a position gets there, all of them real:
 *   - it predates the current limit (the cap moved 5% -> 10% on 2026-12-14);
 *   - it was opened outside the system, by hand at the broker;
 *   - NAV fell, so a compliant position became non-compliant without trading.
 *
 * THIS REPORTS. IT DOES NOT ENFORCE.
 *
 * Deliberately so. Forcing a position back under the cap means selling into whatever the market
 * is doing at 08:00, which is a trading decision dressed as a compliance one — and the position
 * manager already has stop, target and decision-point logic that reasons about price. The audit's
 * job is to make sure an oversized position is never a surprise. Acting on it stays a human call,
 * or the manager's.
 */

import {
  MAX_POSITION_NAV_FRACTION,
  ASYM_AGGREGATE_NAV_FRACTION,
} from "./limits.js";

export interface AuditPosition {
  ticker: string;
  /** Negative for a short. */
  qty: number;
  /** Signed market value as the broker reports it; negative for a short. */
  marketValue: number;
  unrealisedPl?: number;
}

export interface PositionFinding {
  ticker: string;
  /** Absolute exposure in USD — a short's risk is its size, not its negative sign. */
  notionalUsd: number;
  navFraction: number;
  direction: "long" | "short";
  /** Empty when the position is within every limit. */
  violations: string[];
}

export interface AuditResult {
  navUsd: number;
  /** Sum of ABSOLUTE exposures. A long and a short do not cancel for risk purposes. */
  grossExposureUsd: number;
  grossFraction: number;
  positions: PositionFinding[];
  /** Only the positions with at least one violation, for the brief's compliance section. */
  violations: PositionFinding[];
  /** Plain statements for a human. Empty when everything is within limits. */
  notes: string[];
}

/** Gross exposure beyond this fraction of NAV is called out. Not a gate check — a reporting line. */
export const GROSS_EXPOSURE_NOTE_FRACTION = 0.5;

/**
 * Audit open positions.
 *
 * Exposure is measured as the ABSOLUTE market value. A 30-share short is 30 shares of risk, and
 * treating its negative market value as "less exposure" would read a large short as no exposure at
 * all — which is how an oversized short hides from a naive check.
 */
export function auditPositions(
  positions: ReadonlyArray<AuditPosition>,
  navUsd: number,
): AuditResult {
  const notes: string[] = [];
  if (!(navUsd > 0)) {
    return {
      navUsd, grossExposureUsd: 0, grossFraction: 0, positions: [], violations: [],
      notes: ["NAV is zero or unknown — cannot audit position sizes against it."],
    };
  }

  const findings: PositionFinding[] = positions
    .filter((p) => Number.isFinite(p.marketValue) && p.marketValue !== 0)
    .map((p) => {
      const notionalUsd = Math.abs(p.marketValue);
      const navFraction = notionalUsd / navUsd;
      const violations: string[] = [];
      if (navFraction > MAX_POSITION_NAV_FRACTION) {
        violations.push(
          `${(navFraction * 100).toFixed(1)}% of NAV exceeds the ` +
            `${(MAX_POSITION_NAV_FRACTION * 100).toFixed(0)}% position cap`,
        );
      }
      return {
        ticker: p.ticker,
        notionalUsd,
        navFraction,
        direction: p.qty < 0 ? ("short" as const) : ("long" as const),
        violations,
      };
    })
    .sort((a, b) => b.navFraction - a.navFraction);

  const grossExposureUsd = findings.reduce((s, f) => s + f.notionalUsd, 0);
  const grossFraction = grossExposureUsd / navUsd;
  const violations = findings.filter((f) => f.violations.length > 0);

  for (const v of violations) {
    notes.push(
      `${v.ticker} (${v.direction}) is $${v.notionalUsd.toFixed(0)}, ` +
        `${(v.navFraction * 100).toFixed(1)}% of NAV — over the ` +
        `${(MAX_POSITION_NAV_FRACTION * 100).toFixed(0)}% cap. The gate checks intents at creation, ` +
        `so an already-open position is not resized by it.`,
    );
  }

  if (grossFraction > GROSS_EXPOSURE_NOTE_FRACTION) {
    notes.push(
      `Gross exposure is $${grossExposureUsd.toFixed(0)}, ${(grossFraction * 100).toFixed(0)}% of NAV ` +
        `(longs and shorts summed absolutely, since they do not cancel for risk).`,
    );
  }

  if (violations.length === 0 && findings.length > 0) {
    notes.push(`All ${findings.length} open position(s) are within the ${(MAX_POSITION_NAV_FRACTION * 100).toFixed(0)}% cap.`);
  }

  return { navUsd, grossExposureUsd, grossFraction, positions: findings, violations, notes };
}

/** Exposed so the brief can state which limits it audited against, rather than hardcoding them. */
export const AUDITED_LIMITS = {
  maxPositionNavFraction: MAX_POSITION_NAV_FRACTION,
  asymAggregateNavFraction: ASYM_AGGREGATE_NAV_FRACTION,
} as const;
