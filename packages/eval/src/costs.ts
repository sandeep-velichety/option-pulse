/**
 * Cost model.
 *
 * Paper fills are optimistic by construction: Alpaca's paper engine fills at or near the quote
 * with no slippage and no queue position. Published LLM-trading results have flipped from
 * "beats the market" to "loses to buy-and-hold" on frictions alone, and an independent QQQ
 * replication of the opening-range literature found break-even at ~2.2 cents per share against
 * a ~1 cent spread. So a paper P&L figure is not evidence of anything until costs are applied.
 *
 * Everything here is pure arithmetic, deliberately: it must be unit-testable without a broker,
 * a database or a model.
 */

/** Default: pay the full spread each way, twice over. Pessimistic on purpose. */
export const DEFAULT_SLIPPAGE_SPREAD_MULTIPLE = 2;

/** Floor on assumed slippage, for a name whose quoted spread looks implausibly tight. */
export const MIN_SLIPPAGE_BPS = 2;

export interface CostModel {
  /** Multiple of the half-spread assumed lost on EACH side of the round trip. */
  spreadMultiple: number;
  /** Per-share commission in USD. Alpaca equities are commission-free, so 0 by default. */
  commissionPerShare: number;
  /** Fixed per-order fee in USD, charged on entry and exit. */
  feePerOrder: number;
  /** Never assume less slippage than this, in basis points of notional, per side. */
  minSlippageBps: number;
}

export const DEFAULT_COST_MODEL: CostModel = {
  spreadMultiple: DEFAULT_SLIPPAGE_SPREAD_MULTIPLE,
  commissionPerShare: 0,
  feePerOrder: 0,
  minSlippageBps: MIN_SLIPPAGE_BPS,
};

export interface RoundTrip {
  side: 'buy' | 'sell';
  qty: number;
  entryPrice: number;
  exitPrice: number;
  /** Quoted bid-ask spread at entry, in basis points of price. Omit and minSlippageBps applies. */
  spreadBpsAtEntry?: number;
  spreadBpsAtExit?: number;
}

export interface CostedResult {
  pnlPaperUsd: number;
  pnlCostedUsd: number;
  /** Total modelled cost in USD — the gap between the two P&Ls. */
  costUsd: number;
  /** Slippage actually assumed, per side, in basis points. Stored for audit. */
  slippageBpsAssumed: number;
}

const bps = (x: number): number => x / 10_000;

/**
 * Gross P&L on a round trip, as a paper account would report it.
 * A short ('sell' entry) profits when the exit price is lower.
 */
export function paperPnl(t: RoundTrip): number {
  const direction = t.side === 'buy' ? 1 : -1;
  return (t.exitPrice - t.entryPrice) * t.qty * direction;
}

/**
 * Apply the cost model to a round trip.
 *
 * Slippage is charged AGAINST us on both legs regardless of direction — you cross the spread to
 * get in and again to get out. This is the conservative reading and the right default: a cost
 * model that flatters the strategy is worse than no cost model, because it produces a number
 * that feels earned.
 */
export function applyCosts(t: RoundTrip, model: CostModel = DEFAULT_COST_MODEL): CostedResult {
  if (t.qty <= 0) throw new Error(`qty must be positive, got ${t.qty}`);
  if (t.entryPrice <= 0 || t.exitPrice <= 0) {
    throw new Error(`prices must be positive, got entry=${t.entryPrice} exit=${t.exitPrice}`);
  }

  const halfSpreadBps = (spread: number | undefined): number =>
    spread === undefined ? 0 : spread / 2;

  const entryBps = Math.max(halfSpreadBps(t.spreadBpsAtEntry) * model.spreadMultiple, model.minSlippageBps);
  const exitBps = Math.max(halfSpreadBps(t.spreadBpsAtExit) * model.spreadMultiple, model.minSlippageBps);

  const slipEntry = t.entryPrice * bps(entryBps) * t.qty;
  const slipExit = t.exitPrice * bps(exitBps) * t.qty;
  const commission = model.commissionPerShare * t.qty * 2;
  const fees = model.feePerOrder * 2;

  const costUsd = slipEntry + slipExit + commission + fees;
  const pnlPaperUsd = paperPnl(t);

  return {
    pnlPaperUsd,
    pnlCostedUsd: pnlPaperUsd - costUsd,
    costUsd,
    // Reported as the average of the two sides, which is what "slippage assumed" means to a reader.
    slippageBpsAssumed: (entryBps + exitBps) / 2,
  };
}

/**
 * Buy-and-hold the same ticker, same notional, over the same window.
 *
 * This is the comparator that matters most. A trade that returns 1.5% while the underlying rose
 * 2% has NEGATIVE edge, and a scoreboard without this column cannot tell signal skill from
 * market drift — a look-ahead-free benchmark of LLM trading agents found a median 78% of their
 * return was simply factor exposure.
 */
export function buyHoldBenchmark(args: {
  entryPrice: number;
  exitPrice: number;
  notionalUsd: number;
}): number {
  if (args.entryPrice <= 0) throw new Error('entryPrice must be positive');
  const shares = args.notionalUsd / args.entryPrice;
  return (args.exitPrice - args.entryPrice) * shares;
}

/**
 * The same entries and exits with the direction decided by a coin flip instead of the signal.
 *
 * Catches the case where the entry TIMING carries the performance and the direction call adds
 * nothing — the failure mode that showed up as agents earning identical returns with their news
 * headlines removed. `coinFlip` is injected so this stays pure and testable.
 */
export function placeboBenchmark(t: RoundTrip, coinFlip: () => boolean): number {
  const side: 'buy' | 'sell' = coinFlip() ? 'buy' : 'sell';
  return paperPnl({ ...t, side });
}
