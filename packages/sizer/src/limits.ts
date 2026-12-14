/**
 * Hard risk limits — the single source of truth.
 *
 * These were previously literal `0.05`s in kelly.ts, gate.ts and averaging.ts, with the agreement
 * between them recorded only in a code comment ("matches the 5% gate cap"). A comment does not
 * enforce anything: change one and the others diverge silently, and the sizer would then produce
 * positions the gate rejects, or worse, the gate would wave through positions the sizer never
 * intended. They live here so that cannot happen.
 *
 * Changing a number in this file changes what the system is allowed to risk. Nothing here should
 * be edited to make a test pass or to unblock a trade.
 */

/**
 * Maximum fraction of NAV in any ONE position, including anything added by cost-averaging.
 *
 * Raised from 0.05 to 0.10 on 2026-12-05 at the operator's instruction ("no trade has sizing more
 * than 10 percent"). Two consequences, both deliberate:
 *
 *  - Maximum single-name exposure doubles. On $100k NAV that is $10k in one stock.
 *  - Cost-averaging becomes possible for the first time. At a 5% cap, a position opened at the cap
 *    could never add, so the -20% averaging branch collapsed to exit-or-hold. A position opened at
 *    5% now has room for a tranche beneath it.
 */
export const MAX_POSITION_NAV_FRACTION = 0.1;

/**
 * Per-position cap for `asymmetric` bets, unchanged at 1%.
 *
 * Deliberately NOT raised with the cap above. An asymmetric bet is a longshot, and an LLM's stated
 * confidence on a longshot is mostly noise — so these are flat-sized regardless of conviction.
 * 1% is far below the 10% ceiling, so the operator's instruction does not reach it.
 */
export const ASYM_PER_POSITION_NAV_FRACTION = 0.01;

/**
 * Total NAV across ALL open asymmetric positions, unchanged at 5%.
 *
 * This is a PORTFOLIO budget, not a trade size, so "no trade more than 10 percent" does not apply
 * to it. Raising it would increase aggregate longshot exposure, which nobody asked for.
 */
export const ASYM_AGGREGATE_NAV_FRACTION = 0.05;

/** Fraction of Kelly actually deployed. Quarter-Kelly: survival first, growth second. */
export const KELLY_FRACTION = 0.25;
