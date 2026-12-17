import { describe, it, expect } from 'vitest';
import { planShortStops, trailPercentFor, type OpenOrder } from './short-stop-plan.js';

const msft = { symbol: 'MSFT', qty: -30, avgEntry: 458.13, price: 428.05 };
const nvda = { symbol: 'NVDA', qty: -52, avgEntry: 135.78, price: 126.46 };
const order = (o: Partial<OpenOrder>): OpenOrder =>
  ({ id: 'o1', symbol: 'MSFT', side: 'buy', clientOrderId: 'sstop-MSFT-30-1', remainingQty: 30, ...o });

describe('planShortStops', () => {
  it('protects both real shorts and leaves longs alone', () => {
    const p = planShortStops([msft, nvda, { symbol: 'AAPL', qty: 13, avgEntry: 357, price: 328 }], [], 97_726);
    expect(p.place.map((x) => [x.symbol, x.qty, x.trailPercent])).toEqual([['MSFT', 30, 10], ['NVDA', 52, 10]]);
    expect(p.cancel).toEqual([]);
  });
  it('does nothing when the stop already matches', () => {
    expect(planShortStops([msft], [order({})], 97_726)).toEqual({ cancel: [], place: [] });
  });
  it('cancels a leftover stop once the short is gone, since it would open a long', () => {
    expect(planShortStops([], [order({})], 97_726).cancel).toHaveLength(1);
  });
  it('cancels a wrong-sized stop and waits a sweep before replacing it', () => {
    const p = planShortStops([{ ...msft, qty: -20 }], [order({})], 97_726);
    expect(p.cancel).toHaveLength(1);
    expect(p.place).toEqual([]);
  });
  it('removes a duplicate of our own stop', () => {
    // The first one covers it, so the second is redundant.
    expect(planShortStops([msft], [order({}), order({ id: 'o2' })], 97_726).cancel.map((c) => c.orderId)).toEqual(['o2']);
  });
  it('defers to a bracket leg and never cancels an order it did not place', () => {
    expect(planShortStops([msft], [order({ clientOrderId: 'abc' })], 97_726)).toEqual({ cancel: [], place: [] });
    expect(planShortStops([], [order({ clientOrderId: 'abc' })], 97_726).cancel).toEqual([]);
  });
});

describe('trailPercentFor', () => {
  it('tightens the trail so the first stop stays within 2% of the account', () => {
    const p = { symbol: 'X', qty: -100, avgEntry: 100, price: 115 };
    const t = trailPercentFor(p, 100_000, 10); // limit is $120
    expect(115 * (1 + t / 100)).toBeLessThanOrEqual(120);
    expect(t).toBeGreaterThan(4);
  });
  it('uses the minimum trail when already past the loss limit', () => {
    expect(trailPercentFor({ symbol: 'X', qty: -10, avgEntry: 100, price: 130 }, 100_000, 10)).toBe(1);
  });
});
