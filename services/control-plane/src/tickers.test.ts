import { describe, it, expect } from "vitest";
import { parsePositionTickers } from './tickers.js';


describe('parsePositionTickers', () => {
  const pos = (ticker: string, qty: number, market_value?: number) =>
    ({ ticker, qty: String(qty), ...(market_value !== undefined ? { market_value: String(market_value) } : {}) });

  it('counts a normal long position as held', () => {
    expect(parsePositionTickers([pos('AAPL', 13, 4262)])).toEqual(['AAPL']);
  });

  it('counts a SHORT as held — the gate must not allow re-shorting a name already short', () => {
    // The previous `qty > 0` filter excluded negative quantities entirely, so no_open_position
    // silently did not apply to shorts.
    expect(parsePositionTickers([pos('MSFT', -30, -12690)])).toEqual(['MSFT']);
  });

  it('treats a dust remainder as NOT held', () => {
    // Closing BTC left 0.000000001 at Alpaca. Counting that as held re-creates the deadlock
    // that froze the crypto sleeve for a month.
    expect(parsePositionTickers([pos('BTCUSD', 0.000000001, 0.00004)])).toEqual([]);
  });

  it('normalises a crypto ticker to the intent format', () => {
    expect(parsePositionTickers([pos('BTCUSD', 0.5, 20000)])).toEqual(['BTC/USD']);
  });

  it('falls back to a quantity epsilon when market_value is absent', () => {
    expect(parsePositionTickers([pos('ETHUSD', 0.000000004)])).toEqual([]);
    expect(parsePositionTickers([pos('ETHUSD', 0.5)])).toEqual(['ETH/USD']);
  });

  it('ignores a fully closed position', () => {
    expect(parsePositionTickers([pos('GONE', 0, 0)])).toEqual([]);
  });

  it('survives malformed input rather than throwing', () => {
    expect(parsePositionTickers(null)).toEqual([]);
    expect(parsePositionTickers('not json')).toEqual([]);
    expect(parsePositionTickers([null, undefined])).toEqual([]);
  });
});
