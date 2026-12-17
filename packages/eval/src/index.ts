/**
 * @trading-council/eval — measurement, not decision.
 *
 * Nothing here places a trade, sizes a position, or talks to a broker, a model or a database.
 * It is pure arithmetic over settled outcomes, so the one thing in this system that is supposed
 * to tell the truth can be unit-tested without any of it.
 */
export * from './costs.js';
export * from './verdict.js';
export * from './diagnose.js';
export * from './positions.js';
export * from './counterfactual.js';
