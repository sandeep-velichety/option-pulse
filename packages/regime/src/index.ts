/**
 * @trading-council/regime — regime scoring. UNVALIDATED.
 *
 * Produces a size multiplier for other strategies; never picks an instrument, never places an
 * order, never talks to a broker, a model or a database. Whether these scores predict anything
 * is an open question for the backtest harness — read the header of score.ts before using them.
 */
export * from './score.js';
export * from './macro.js';
export * from './geopolitical.js';
export * from './fred.js';
