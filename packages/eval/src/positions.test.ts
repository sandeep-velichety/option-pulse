import { describe, it, expect } from 'vitest';
import { pairFills, pairAllFills } from './positions.js';
import type { Fill } from './positions.js';

const f = (side: 'buy' | 'sell', qty: number, price: number, day: number, ticker = 'AAPL'): Fill =>
  ({ ticker, side, qty, price, at: new Date(Date.UTC(2026, 11, day)) });

describe('pairFills — a simple round trip', () => {
  it('pairs one buy and one sell into a closed long', () => {
    const { closed, open } = pairFills([f('buy', 10, 100, 1), f('sell', 10, 110, 5)]);
    expect(open).toBeNull();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      ticker: 'AAPL', direction: 'long', qty: 10,
      entryPrice: 100, exitPrice: 110, grossPnlUsd: 100, heldDays: 4,
    });
  });

  it('scores a short correctly — profit when the exit is lower', () => {
    const { closed } = pairFills([f('sell', 10, 100, 1), f('buy', 10, 90, 3)]);
    expect(closed[0]).toMatchObject({ direction: 'short', grossPnlUsd: 100 });
  });

  it('scores a losing long', () => {
    const { closed } = pairFills([f('buy', 10, 100, 1), f('sell', 10, 92, 2)]);
    expect(closed[0]!.grossPnlUsd).toBe(-80);
  });
});

describe('pairFills — cost averaging is ONE episode', () => {
  // This is the case the whole module exists for. The position manager deliberately adds at -20%,
  // so a naive FIFO pairing would split one averaged position into two trades and report a loss
  // followed by a win — which is not what happened.
  it('treats an add as part of the same position, with a volume-weighted entry', () => {
    const { closed } = pairFills([
      f('buy', 10, 100, 1),   // open
      f('buy', 10, 80, 5),    // average down
      f('sell', 20, 95, 9),   // close the lot
    ]);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.entryPrice).toBe(90);        // (10*100 + 10*80) / 20
    expect(closed[0]!.qty).toBe(20);
    expect(closed[0]!.entryFills).toBe(2);
    expect(closed[0]!.grossPnlUsd).toBe(100);      // (95 - 90) * 20
  });

  it('reports an averaged exit above the lowered entry as a WIN, though it is below the first buy', () => {
    // Bought at 100, added at 80 (avg 90), sold at 94: a loss against the original entry but a
    // genuine gain against the position. Scoring it as a loss would misattribute the strategy.
    const { closed } = pairFills([f('buy', 10, 100, 1), f('buy', 10, 80, 3), f('sell', 20, 94, 6)]);
    expect(closed[0]!.grossPnlUsd).toBeGreaterThan(0);
    expect(closed[0]!.exitPrice).toBeLessThan(100);
  });

  it('handles a scaled exit — several sells closing one position', () => {
    const { closed, open } = pairFills([
      f('buy', 20, 100, 1), f('sell', 10, 110, 4), f('sell', 10, 120, 6),
    ]);
    expect(open).toBeNull();
    expect(closed).toHaveLength(1);
    expect(closed[0]!.exitFills).toBe(2);
    expect(closed[0]!.exitPrice).toBe(115);        // (10*110 + 10*120) / 20
  });
});

describe('pairFills — open positions are not scored', () => {
  it('reports a still-open position separately and closes nothing', () => {
    const { closed, open } = pairFills([f('buy', 10, 100, 1)]);
    expect(closed).toEqual([]);
    expect(open).toMatchObject({ direction: 'long', qty: 10, entryPrice: 100 });
  });

  it('reports the remaining quantity after a partial exit', () => {
    const { closed, open } = pairFills([f('buy', 10, 100, 1), f('sell', 4, 110, 3)]);
    expect(closed).toEqual([]);              // not flat yet
    expect(open!.qty).toBe(6);
  });

  it('returns nothing at all for an empty fill list', () => {
    expect(pairFills([])).toEqual({ closed: [], open: null });
  });
});

describe('pairFills — awkward real-world cases', () => {
  it('sorts out-of-order fills before pairing', () => {
    // fills is written from an async trade stream; arrival order is not guaranteed.
    const { closed } = pairFills([f('sell', 10, 110, 5), f('buy', 10, 100, 1)]);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ direction: 'long', entryPrice: 100, exitPrice: 110 });
  });

  it('closes one episode and opens the next when a position flips through zero', () => {
    const { closed, open } = pairFills([
      f('buy', 10, 100, 1),
      f('sell', 15, 110, 4),   // closes the long and opens a 5-share short
    ]);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ direction: 'long', qty: 10, grossPnlUsd: 100 });
    expect(open).toMatchObject({ direction: 'short', qty: 5 });
  });

  it('records two separate episodes when the same ticker is traded twice', () => {
    const { closed } = pairFills([
      f('buy', 10, 100, 1), f('sell', 10, 110, 3),
      f('buy', 10, 120, 6), f('sell', 10, 115, 9),
    ]);
    expect(closed).toHaveLength(2);
    expect(closed[0]!.grossPnlUsd).toBe(100);
    expect(closed[1]!.grossPnlUsd).toBe(-50);
  });

  it('ignores zero, negative and non-finite fills rather than producing NaN', () => {
    const dirty = [
      { ticker: 'AAPL', side: 'buy' as const, qty: 0, price: 100, at: new Date() },
      { ticker: 'AAPL', side: 'buy' as const, qty: 10, price: NaN, at: new Date() },
      f('buy', 10, 100, 1), f('sell', 10, 110, 2),
    ];
    const { closed } = pairFills(dirty);
    expect(closed).toHaveLength(1);
    expect(Number.isFinite(closed[0]!.grossPnlUsd)).toBe(true);
  });

  it('handles fractional crypto quantities', () => {
    const { closed } = pairFills([
      { ticker: 'BTC/USD', side: 'buy', qty: 0.0125, price: 80_000, at: new Date(Date.UTC(2026, 11, 1)) },
      { ticker: 'BTC/USD', side: 'sell', qty: 0.0125, price: 84_000, at: new Date(Date.UTC(2026, 11, 2)) },
    ]);
    expect(closed[0]!.grossPnlUsd).toBeCloseTo(50, 6);
  });

  it('computes held time in fractional days', () => {
    const { closed } = pairFills([
      { ticker: 'X', side: 'buy', qty: 1, price: 100, at: new Date('2026-12-01T14:30:00Z') },
      { ticker: 'X', side: 'sell', qty: 1, price: 101, at: new Date('2026-12-01T20:30:00Z') },
    ]);
    expect(closed[0]!.heldDays).toBeCloseTo(0.25, 6);
  });
});

describe('pairAllFills', () => {
  it('pairs each ticker independently and does not mix them', () => {
    const { closed } = pairAllFills([
      f('buy', 10, 100, 1, 'AAPL'), f('buy', 5, 200, 2, 'MSFT'),
      f('sell', 10, 110, 3, 'AAPL'), f('sell', 5, 190, 4, 'MSFT'),
    ]);
    expect(closed).toHaveLength(2);
    expect(closed.find((c) => c.ticker === 'AAPL')!.grossPnlUsd).toBe(100);
    expect(closed.find((c) => c.ticker === 'MSFT')!.grossPnlUsd).toBe(-50);
  });

  it('returns closed positions in the order they closed', () => {
    const { closed } = pairAllFills([
      f('buy', 1, 100, 1, 'A'), f('sell', 1, 101, 9, 'A'),
      f('buy', 1, 100, 2, 'B'), f('sell', 1, 101, 4, 'B'),
    ]);
    expect(closed.map((c) => c.ticker)).toEqual(['B', 'A']);
  });

  it('separates still-open positions by ticker', () => {
    const { closed, open } = pairAllFills([
      f('buy', 10, 100, 1, 'AAPL'), f('sell', 10, 110, 2, 'AAPL'),
      f('buy', 5, 200, 3, 'MSFT'),
    ]);
    expect(closed).toHaveLength(1);
    expect(open).toHaveLength(1);
    expect(open[0]!.ticker).toBe('MSFT');
  });
});

describe('pairFills — provenance', () => {
  const withMeta = (
    side: 'buy' | 'sell', qty: number, price: number, day: number,
    meta: Partial<Fill> = {},
  ): Fill => ({ ...f(side, qty, price, day), ...meta });

  it('takes the opening provenance from the FIRST opening fill', () => {
    const { closed } = pairFills([
      withMeta('buy', 10, 100, 1, { intentId: 'i-open', decisionId: 'd-1', strategyId: 'default-stock-v1' }),
      withMeta('buy', 10, 80, 3, { intentId: 'i-add', decisionId: 'd-2', strategyId: 'default-stock-v1' }),
      withMeta('sell', 20, 95, 6, { intentId: 'i-exit' }),
    ]);
    // The add did not start the position, so its intent must not be recorded as the opener.
    expect(closed[0]).toMatchObject({
      openIntentId: 'i-open', openDecisionId: 'd-1', strategyId: 'default-stock-v1',
    });
  });

  it('takes the exit reason from the LAST closing fill of a scaled exit', () => {
    // A scaled exit's final sell carries the reason the manager actually acted on.
    const { closed } = pairFills([
      withMeta('buy', 20, 100, 1),
      withMeta('sell', 10, 110, 4, { intentId: 'i-x1', exitReason: 'take_profit' }),
      withMeta('sell', 10, 112, 5, { intentId: 'i-x2', exitReason: 'recovery' }),
    ]);
    expect(closed[0]).toMatchObject({ exitIntentId: 'i-x2', exitReason: 'recovery' });
  });

  it('carries a stop_loss reason through, so diagnose can tell a stop from a target', () => {
    const { closed } = pairFills([
      withMeta('buy', 10, 100, 1),
      withMeta('sell', 10, 88, 3, { exitReason: 'stop_loss' }),
    ]);
    expect(closed[0]!.exitReason).toBe('stop_loss');
  });

  it('leaves provenance null when the fills carry none, rather than inventing it', () => {
    const { closed } = pairFills([f('buy', 10, 100, 1), f('sell', 10, 110, 3)]);
    expect(closed[0]).toMatchObject({
      openIntentId: null, openDecisionId: null, strategyId: null,
      exitIntentId: null, exitReason: null,
    });
  });

  it('attributes the new episode to the flipping fill when a position reverses through zero', () => {
    const { closed, open } = pairFills([
      withMeta('buy', 10, 100, 1, { intentId: 'i-long' }),
      withMeta('sell', 15, 110, 4, { intentId: 'i-flip', exitReason: 'stop_loss' }),
    ]);
    expect(closed[0]).toMatchObject({ openIntentId: 'i-long', exitReason: 'stop_loss' });
    expect(open).toMatchObject({ direction: 'short', qty: 5 });
  });
});
