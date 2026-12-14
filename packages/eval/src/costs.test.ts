import { describe, it, expect } from 'vitest';
import {
  paperPnl, applyCosts, buyHoldBenchmark, placeboBenchmark,
  DEFAULT_COST_MODEL, MIN_SLIPPAGE_BPS,
} from './costs.js';
import type { RoundTrip } from './costs.js';

const long: RoundTrip = { side: 'buy', qty: 100, entryPrice: 50, exitPrice: 52 };
const short: RoundTrip = { side: 'sell', qty: 100, entryPrice: 50, exitPrice: 48 };

describe('paperPnl', () => {
  it('profits on a rise when long and on a fall when short', () => {
    expect(paperPnl(long)).toBe(200);
    expect(paperPnl(short)).toBe(200);
  });
  it('loses symmetrically', () => {
    expect(paperPnl({ ...long, exitPrice: 48 })).toBe(-200);
    expect(paperPnl({ ...short, exitPrice: 52 })).toBe(-200);
  });
});

describe('applyCosts', () => {
  it('always reports a costed p&l below the paper figure', () => {
    const r = applyCosts(long);
    expect(r.pnlPaperUsd).toBe(200);
    expect(r.pnlCostedUsd).toBeLessThan(r.pnlPaperUsd);
    expect(r.costUsd).toBeGreaterThan(0);
  });

  it('charges slippage against us on BOTH legs, long or short', () => {
    // A cost model that flattered one direction would quietly bias the scoreboard.
    expect(applyCosts(long).costUsd).toBeGreaterThan(0);
    expect(applyCosts(short).costUsd).toBeGreaterThan(0);
  });

  it('applies the minimum slippage floor when no spread is supplied', () => {
    const r = applyCosts(long);
    expect(r.slippageBpsAssumed).toBe(MIN_SLIPPAGE_BPS);
  });

  it('scales with the quoted spread once it exceeds the floor', () => {
    const tight = applyCosts({ ...long, spreadBpsAtEntry: 2, spreadBpsAtExit: 2 });
    const wide = applyCosts({ ...long, spreadBpsAtEntry: 80, spreadBpsAtExit: 80 });
    expect(wide.costUsd).toBeGreaterThan(tight.costUsd);
    expect(wide.slippageBpsAssumed).toBe(80);
  });

  it('can turn a paper winner into a costed loser — the whole point of the model', () => {
    // Two cents of edge per share on a wide spread: profitable on paper, not in reality.
    const thin: RoundTrip = {
      side: 'buy', qty: 100, entryPrice: 50, exitPrice: 50.02,
      spreadBpsAtEntry: 40, spreadBpsAtExit: 40,
    };
    const r = applyCosts(thin);
    expect(r.pnlPaperUsd).toBeGreaterThan(0);
    expect(r.pnlCostedUsd).toBeLessThan(0);
  });

  it('adds commission per share on both legs and fees per order', () => {
    const withComm = applyCosts(long, { ...DEFAULT_COST_MODEL, commissionPerShare: 0.0035 });
    const free = applyCosts(long);
    expect(withComm.costUsd - free.costUsd).toBeCloseTo(0.0035 * 100 * 2, 6);

    const withFee = applyCosts(long, { ...DEFAULT_COST_MODEL, feePerOrder: 1 });
    expect(withFee.costUsd - free.costUsd).toBeCloseTo(2, 6);
  });

  it('rejects impossible trades instead of returning a plausible number', () => {
    expect(() => applyCosts({ ...long, qty: 0 })).toThrow();
    expect(() => applyCosts({ ...long, entryPrice: 0 })).toThrow();
    expect(() => applyCosts({ ...long, exitPrice: -1 })).toThrow();
  });
});

describe('buyHoldBenchmark', () => {
  it('returns the move on the same notional', () => {
    expect(buyHoldBenchmark({ entryPrice: 50, exitPrice: 52, notionalUsd: 5000 })).toBeCloseTo(200, 6);
  });

  it('exposes a trade that underperformed the underlying it was based on', () => {
    // We made $200 long 100 shares; buy-and-hold on the same notional made the same.
    // Make our exit worse and the benchmark should beat us.
    const ours = paperPnl({ ...long, exitPrice: 50.5 });
    const bench = buyHoldBenchmark({ entryPrice: 50, exitPrice: 52, notionalUsd: 5000 });
    expect(ours).toBeLessThan(bench);
  });

  it('is negative when the underlying fell', () => {
    expect(buyHoldBenchmark({ entryPrice: 50, exitPrice: 45, notionalUsd: 5000 })).toBeCloseTo(-500, 6);
  });

  it('rejects a non-positive entry price', () => {
    expect(() => buyHoldBenchmark({ entryPrice: 0, exitPrice: 10, notionalUsd: 100 })).toThrow();
  });
});

describe('placeboBenchmark', () => {
  it('takes the signalled direction out of the trade', () => {
    // Same entry and exit, direction by coin flip: heads long, tails short.
    expect(placeboBenchmark(long, () => true)).toBe(200);
    expect(placeboBenchmark(long, () => false)).toBe(-200);
  });

  it('is deterministic for a fixed flip, so it can be tested and audited', () => {
    const flip = () => true;
    expect(placeboBenchmark(short, flip)).toBe(placeboBenchmark(short, flip));
  });
});
