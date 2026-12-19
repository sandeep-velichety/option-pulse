/**
 * @trading-council/screen — deterministic candidate generation.
 *
 * Pure functions over daily closes. Picks no trades, sizes nothing, calls no API. A setup firing
 * is a reason to LOOK at a name, not a reason to buy it: whether any of these has an edge is a
 * question for packages/eval, which refuses to answer below 30 settled trades.
 */
export * from './setups.js';
export * from './reversal.js';
export * from './universe.js';
