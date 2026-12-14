/**
 * Turn a stream of fills into closed position episodes.
 *
 * This is the piece that makes measurement possible at all: `fills` records executions, but an
 * *outcome* needs a round trip — what we paid, what we got, how long we held. Nothing in the
 * system did that conversion, which is why no trade has ever been scored.
 *
 * AN EPISODE, NOT A FILL PAIR. A position opens when the running quantity leaves zero and closes
 * when it returns to zero. Everything in between — including cost-averaging adds, which the
 * position manager makes deliberately — belongs to one episode with a volume-weighted entry.
 * Pairing individual buys to individual sells FIFO would split one averaged position into two or
 * three "trades", each with a different entry, and the scoreboard would then report a −20% add
 * that recovered as a loss followed by a win. That is not what happened.
 *
 * Pure: no clock, no I/O. Fills are given, episodes come back.
 */

export interface Fill {
  ticker: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  at: Date | string;
  /**
   * Provenance, carried from the intent and decision behind this fill. All optional: a fill may
   * predate the plumbing, and inventing a value would be worse than recording none — `diagnose()`
   * treats a null `exitReason` as "unknown" rather than letting `noise_stopout` fire on a guess.
   */
  intentId?: string | null;
  decisionId?: string | null;
  strategyId?: string | null;
  /** From `trade_intents.bracket.exit_reason`: why the position manager closed it. */
  exitReason?: string | null;
}

export interface ClosedPosition {
  ticker: string;
  /** 'long' if the episode opened with buys, 'short' if it opened with sells. */
  direction: 'long' | 'short';
  qty: number;
  /** Volume-weighted average of the opening side. */
  entryPrice: number;
  /** Volume-weighted average of the closing side. */
  exitPrice: number;
  openedAt: Date;
  closedAt: Date;
  heldDays: number;
  /** Fills that opened or added to the position. >1 means it was averaged into. */
  entryFills: number;
  exitFills: number;
  /** Gross P&L before costs. `packages/eval/costs` applies the cost model. */
  grossPnlUsd: number;

  // --- provenance, taken from the fills at each end of the episode ---------------------------
  /** From the FIRST opening fill: what proposed this position. */
  openIntentId: string | null;
  openDecisionId: string | null;
  strategyId: string | null;
  /** From the LAST closing fill: what closed it, and why. */
  exitIntentId: string | null;
  exitReason: string | null;
}

export interface OpenPosition {
  ticker: string;
  direction: 'long' | 'short';
  qty: number;
  entryPrice: number;
  openedAt: Date;
  entryFills: number;
}

const ts = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));
const DAY_MS = 86_400_000;

/**
 * Split one ticker's fills into closed episodes, plus whatever remains open.
 *
 * Fills are sorted by time first — `fills` is written from an async trade stream, so arrival
 * order is not guaranteed to be chronological, and an out-of-order fill would otherwise open an
 * episode before the one that closed the previous position.
 *
 * A position that flips directly through zero (selling more than held) closes the episode at the
 * flip and opens a new one in the other direction with the remainder, rather than recording a
 * nonsensical negative-quantity position.
 */
export function pairFills(fills: ReadonlyArray<Fill>): {
  closed: ClosedPosition[];
  open: OpenPosition | null;
} {
  const sorted = [...fills]
    .filter((f) => Number.isFinite(f.qty) && f.qty > 0 && Number.isFinite(f.price) && f.price > 0)
    .sort((a, b) => ts(a.at).getTime() - ts(b.at).getTime());

  const closed: ClosedPosition[] = [];

  // Episode accumulators. `signed` is positive for a long, negative for a short.
  let signed = 0;
  let openQty = 0, openNotional = 0, openFills = 0, openedAt: Date | null = null;
  let closeQty = 0, closeNotional = 0, closeFills = 0;
  let direction: 'long' | 'short' = 'long';
  // First opening fill wins (what started the position); last closing fill wins (what ended it,
  // and why — a scaled exit's final sell carries the reason the manager actually acted on).
  let openMeta: Fill | null = null;
  let closeMeta: Fill | null = null;

  const reset = () => {
    signed = 0;
    openQty = 0; openNotional = 0; openFills = 0; openedAt = null;
    closeQty = 0; closeNotional = 0; closeFills = 0;
    openMeta = null; closeMeta = null;
  };

  const finish = (at: Date, ticker: string) => {
    if (openQty <= 0 || closeQty <= 0 || openedAt === null) return;
    const entryPrice = openNotional / openQty;
    const exitPrice = closeNotional / closeQty;
    // Only the quantity that actually round-tripped is scored.
    const qty = Math.min(openQty, closeQty);
    const gross = direction === 'long'
      ? (exitPrice - entryPrice) * qty
      : (entryPrice - exitPrice) * qty;
    closed.push({
      ticker, direction, qty, entryPrice, exitPrice,
      openedAt, closedAt: at,
      heldDays: (at.getTime() - openedAt.getTime()) / DAY_MS,
      entryFills: openFills, exitFills: closeFills,
      grossPnlUsd: gross,
      openIntentId: openMeta?.intentId ?? null,
      openDecisionId: openMeta?.decisionId ?? null,
      strategyId: openMeta?.strategyId ?? null,
      exitIntentId: closeMeta?.intentId ?? null,
      exitReason: closeMeta?.exitReason ?? null,
    });
  };

  for (const f of sorted) {
    const at = ts(f.at);
    const delta = f.side === 'buy' ? f.qty : -f.qty;

    if (signed === 0) {
      direction = delta > 0 ? 'long' : 'short';
      openedAt = at;
    }

    const opening = (direction === 'long' && delta > 0) || (direction === 'short' && delta < 0);
    if (opening) {
      openQty += f.qty; openNotional += f.qty * f.price; openFills++;
      if (openMeta === null) openMeta = f;
    } else {
      closeQty += f.qty; closeNotional += f.qty * f.price; closeFills++;
      closeMeta = f; // last closing fill wins
    }

    const before = signed;
    signed += delta;

    // Crossed or landed on zero: the episode is over.
    if (before !== 0 && (signed === 0 || Math.sign(signed) !== Math.sign(before))) {
      finish(at, f.ticker);
      const overshoot = Math.abs(signed);
      reset();
      if (overshoot > 0) {
        // Flipped straight through zero — the remainder opens a new episode the other way.
        direction = signed > 0 ? 'long' : 'short';
        openedAt = at;
        signed = delta > 0 ? overshoot : -overshoot;
        openQty = overshoot; openNotional = overshoot * f.price; openFills = 1;
        openMeta = f;
      }
    }
  }

  const open: OpenPosition | null =
    signed !== 0 && openedAt !== null && openQty > 0
      ? {
          ticker: sorted[0]!.ticker,
          direction,
          qty: Math.abs(signed),
          entryPrice: openNotional / openQty,
          openedAt,
          entryFills: openFills,
        }
      : null;

  return { closed, open };
}

/** Group mixed-ticker fills and pair each ticker independently. */
export function pairAllFills(fills: ReadonlyArray<Fill>): {
  closed: ClosedPosition[];
  open: OpenPosition[];
} {
  const byTicker = new Map<string, Fill[]>();
  for (const f of fills) {
    const list = byTicker.get(f.ticker);
    if (list) list.push(f);
    else byTicker.set(f.ticker, [f]);
  }
  const closed: ClosedPosition[] = [];
  const open: OpenPosition[] = [];
  for (const list of byTicker.values()) {
    const r = pairFills(list);
    closed.push(...r.closed);
    if (r.open) open.push(r.open);
  }
  closed.sort((a, b) => a.closedAt.getTime() - b.closedAt.getTime());
  return { closed, open };
}
