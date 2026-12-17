import { describe, it, expect, vi } from 'vitest';
import { managePosition, STOCK_MANAGE_CONFIG } from '@trading-council/sizer';

vi.mock('./db.js', () => ({ pool: { query: vi.fn() } }));
const { holdingSince, ladderSince, extremesSince } = await import('./position-state.js');

const at = (s: string): Date => new Date(s);
const held = (ticker: string, qty = 8, mv = 800) => [{ ticker, qty: String(qty), market_value: String(mv) }];

describe('holdingSince', () => {
  it('finds the start of the current holding, not an earlier one', () => {
    const rows = [
      { as_of: at('2026-12-16T21:00:00Z'), positions: held('TSLA') },
      { as_of: at('2026-12-14T15:00:00Z'), positions: held('TSLA') },
      { as_of: at('2026-12-10T15:00:00Z'), positions: [] },
      { as_of: at('2026-12-01T15:00:00Z'), positions: held('TSLA') },
    ];
    expect(holdingSince(rows, 'TSLA')).toEqual(at('2026-12-14T15:00:00Z'));
  });
  it('treats dust and shorts as not held long', () => {
    expect(holdingSince([{ as_of: at('2026-12-16T21:00:00Z'), positions: held('TSLA', 0.001, 0.4) }], 'TSLA')).toBeNull();
    expect(holdingSince([{ as_of: at('2026-12-16T21:00:00Z'), positions: held('MSFT', -30, -12690) }], 'MSFT')).toBeNull();
  });
});

describe('ladderSince', () => {
  const since = at('2026-12-10T15:00:00Z');
  it('counts adds and de-risks from this holding only', () => {
    const s = ladderSince([
      { side: 'sell', created_at: at('2026-12-01T15:00:00Z'), bracket: { exit_reason: 'derisk' } },
      { side: 'sell', created_at: at('2026-12-11T15:00:00Z'), bracket: { exit_reason: 'derisk' } },
      { side: 'buy', created_at: at('2026-12-12T15:00:00Z'), bracket: '{"averaging_add":true,"add_ref_price":80}' },
    ], since);
    expect(s).toEqual({ adds: 1, derisks: 1, lastAddPrice: 80, lastAddAt: at('2026-12-12T15:00:00Z') });
  });
});

describe('extremesSince', () => {
  const bars = [
    { bar_date: '2026-12-01', close: 130 }, { bar_date: '2026-12-10', close: 125 },
    { bar_date: '2026-12-11', close: 104 }, { bar_date: '2026-12-14', close: 96 },
  ];
  const since = at('2026-12-10T15:00:00Z');
  it('ignores prices from before and on the entry day', () => {
    expect(extremesSince(bars, since, null, 100)).toEqual({ high: 104, low: 96 });
  });
  it('restarts at an add, because the add changes the average cost', () => {
    expect(extremesSince(bars, since, at('2026-12-11T15:00:00Z'), 98)).toEqual({ high: 98, low: 96 });
  });
  it('uses only the current price when the entry date is unknown', () => {
    expect(extremesSince(bars, null, null, 100)).toEqual({ high: 100, low: 100 });
  });
});

describe('the two reproduced bugs, through the real manager', () => {
  const run = (last: number, closes: number[], extra: object) => managePosition({
    entryPrice: 100, lastPrice: last, qty: 8, navUsd: 100_000, haltLevel: 0, drawdownFraction: 0,
    dailyPnlUsd: 0, adds: 0, lastAddPrice: null, prevClose: last, volumeZ: 0, recentCloses: closes,
    now: at('2026-12-16T15:00:00Z'), ...extra,
  }, STOCK_MANAGE_CONFIG);

  it('does not sell a flat position because of a high from before it was bought', () => {
    const closes = [130, 125, 118, 110, 104, 101, 100];
    const x = extremesSince([{ bar_date: '2026-12-01', close: 130 }], at('2026-12-15T15:00:00Z'), null, 100);
    expect(run(100, closes, { highestSinceEntry: x.high, lowestSinceEntry: x.low }).action).toBe('hold');
  });
  it('halves a falling position once, not on every run', () => {
    const closes = [100, 98, 95, 92, 90, 88, 87];
    expect(run(87, closes, { derisks: 0 }).action).toBe('derisk');
    expect(run(87, closes, { derisks: 1 }).action).toBe('hold');
  });
});
