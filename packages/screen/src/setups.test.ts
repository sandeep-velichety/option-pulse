import { describe, it, expect } from 'vitest';
import {
  screenSymbol, screenUniverse, wilderRsi,
  MIN_CLOSES, MA_PERIOD, RSI_OVERSOLD, FLAG_RUN_MIN, FLAG_RANGE_MAX, DEFAULT_FILTERS,
} from './setups.js';
import type { SetupName } from './setups.js';

/** `n` closes, all the same — a flat tape fires nothing. */
const flat = (v: number, n = 40): number[] => Array(n).fill(v);
const fired = (symbol: string, closes: number[]): SetupName[] =>
  screenSymbol(symbol, closes).map((c) => c.setup);

describe('wilderRsi', () => {
  it('returns null until there is enough history, then a value', () => {
    const r = wilderRsi(flat(100, 20).map((v, i) => v + i));
    expect(r[13]).toBeNull();
    expect(r[14]).not.toBeNull();
  });

  it('is 100 when every change is a gain (no losses to divide by)', () => {
    const rising = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(wilderRsi(rising).at(-1)).toBe(100);
  });

  it('is near 0 on a relentless decline', () => {
    const falling = Array.from({ length: 30 }, (_, i) => 200 - i);
    expect(wilderRsi(falling).at(-1)!).toBeLessThan(5);
  });

  it('sits near 50 on an alternating tape', () => {
    const chop = Array.from({ length: 60 }, (_, i) => 100 + (i % 2));
    const r = wilderRsi(chop).at(-1)!;
    expect(r).toBeGreaterThan(30);
    expect(r).toBeLessThan(70);
  });

  it('uses Wilder smoothing, so history beyond the period still affects the value', () => {
    // This is the property that distinguishes Wilder from a simple N-period mean: the smoothed
    // average decays geometrically and never fully forgets. Two series IDENTICAL over their last
    // 20 bars but different before that must therefore give different readings — a 14-period
    // simple mean of changes would give exactly the same number for both.
    const tail = Array.from({ length: 20 }, (_, i) => 100 + (i % 3));
    const calmPast = [...Array(25).fill(100), ...tail];
    const violentPast = [...Array.from({ length: 25 }, (_, i) => 100 + (i % 2) * 40), ...tail];

    const a = wilderRsi(calmPast).at(-1)!;
    const b = wilderRsi(violentPast).at(-1)!;
    expect(a).not.toBeCloseTo(b, 6);
  });

  it('reads 0 when the window holds losses and no gains at all', () => {
    // Not a degenerate case to guard against — it is the correct answer, and worth pinning so
    // nobody "fixes" it later.
    expect(wilderRsi([...flat(100, 25), 80]).at(-1)).toBe(0);
  });

  it('returns all nulls when the series is shorter than the period', () => {
    expect(wilderRsi([1, 2, 3]).every((v) => v === null)).toBe(true);
  });
});

describe('screenSymbol — nothing fires without cause', () => {
  it('fires nothing on a flat tape', () => {
    expect(fired('X', flat(100))).toEqual([]);
  });

  it('returns nothing below the minimum history', () => {
    expect(screenSymbol('X', flat(100, MIN_CLOSES - 1))).toEqual([]);
  });

  it('ignores non-finite and non-positive closes rather than producing NaN triggers', () => {
    const dirty = [...flat(100, 35), NaN, 0, -5, 101] as number[];
    expect(() => screenSymbol('X', dirty)).not.toThrow();
    for (const c of screenSymbol('X', dirty)) {
      for (const v of Object.values(c.trigger)) expect(Number.isFinite(v)).toBe(true);
    }
  });
});

describe('breakout_20d', () => {
  it('fires when today closes above the prior 20-day high', () => {
    const closes = [...flat(100, 30), 105];
    expect(fired('X', closes)).toContain('breakout_20d');
  });

  it('does NOT fire on a close equal to the prior high — strictly above, per the source', () => {
    const closes = [...flat(100, 29), 105, 105];
    const hits = screenSymbol('X', closes).filter((c) => c.setup === 'breakout_20d');
    expect(hits).toEqual([]);
  });

  it('compares against the PRIOR window, so today cannot be its own high', () => {
    // If today were included in the window, max would equal today and nothing could ever fire.
    const closes = [...flat(100, 30), 101];
    expect(fired('X', closes)).toContain('breakout_20d');
  });

  it('records the values that made it fire', () => {
    const hit = screenSymbol('X', [...flat(100, 30), 105]).find((c) => c.setup === 'breakout_20d')!;
    expect(hit.trigger).toMatchObject({ last: 105, hi20: 100 });
  });
});

describe('bull_flag', () => {
  it('fires after a run-up followed by a tight pause', () => {
    // 10 sessions ending 5 ago rise ~20%, then five closes inside a ~1% band.
    const base = flat(100, 20);
    const run = [100, 104, 108, 112, 116, 120, 120, 120, 120, 120, 120];
    const pause = [120, 120.5, 120, 119.8, 120.2];
    expect(fired('X', [...base, ...run, ...pause])).toContain('bull_flag');
  });

  it('does not fire without the run-up', () => {
    const pause = [100, 100.5, 100, 99.8, 100.2];
    expect(fired('X', [...flat(100, 30), ...pause])).not.toContain('bull_flag');
  });

  it('does not fire when the last five closes are still wide', () => {
    const run = [100, 104, 108, 112, 116, 120, 120, 120, 120, 120, 120];
    const wide = [120, 132, 118, 134, 120]; // range well over 5% of last
    expect(fired('X', [...flat(100, 20), ...run, ...wide])).not.toContain('bull_flag');
  });

  it('measures the run over the window ENDING five sessions ago, not the last ten', () => {
    // A run-up in the final five sessions is not a flag — the pause has not happened yet.
    const closes = [...flat(100, 30), 104, 108, 112, 116, 120];
    expect(fired('X', closes)).not.toContain('bull_flag');
  });
});

describe('reclaim_ma20', () => {
  it('fires when price crosses back above the 20-day average', () => {
    // Long decline pulls the SMA down, then a sharp close above it.
    const decline = Array.from({ length: 30 }, (_, i) => 130 - i); // ends at 101
    const closes = [...decline, 125];
    expect(fired('X', closes)).toContain('reclaim_ma20');
  });

  it('does not fire while price stays below the average', () => {
    const decline = Array.from({ length: 35 }, (_, i) => 130 - i);
    expect(fired('X', decline)).not.toContain('reclaim_ma20');
  });

  it('does not fire when price was ALREADY above yesterday — a cross, not a state', () => {
    const rising = Array.from({ length: 40 }, (_, i) => 100 + i);
    expect(fired('X', rising)).not.toContain('reclaim_ma20');
  });

  it('compares each close against its OWN trailing average', () => {
    const hit = screenSymbol('X', [...Array.from({ length: 30 }, (_, i) => 130 - i), 125])
      .find((c) => c.setup === 'reclaim_ma20')!;
    // Yesterday's close was below yesterday's SMA; today's is above today's.
    expect(hit.trigger.prevClose!).toBeLessThan(hit.trigger.ma20Prev!);
    expect(hit.trigger.last!).toBeGreaterThan(hit.trigger.ma20!);
  });
});

describe('oversold and oversold_bounce', () => {
  const beatenDown = Array.from({ length: 40 }, (_, i) => 200 - i * 3);

  it('tags a deeply oversold name', () => {
    expect(fired('X', beatenDown)).toContain('oversold');
  });

  it('fires the bounce only on an UP close after an oversold reading', () => {
    const bounced = [...beatenDown, beatenDown.at(-1)! + 6];
    const hits = fired('X', bounced);
    expect(hits).toContain('oversold_bounce');
  });

  it('does not call a still-falling oversold name a bounce', () => {
    const hits = fired('X', beatenDown);
    expect(hits).toContain('oversold');
    expect(hits).not.toContain('oversold_bounce');
  });

  it('does not fire either tag on a healthy tape', () => {
    const rising = Array.from({ length: 40 }, (_, i) => 100 + i);
    const hits = fired('X', rising);
    expect(hits).not.toContain('oversold');
    expect(hits).not.toContain('oversold_bounce');
  });
});

describe('screenSymbol returns every setup that fired', () => {
  it('reports more than one when more than one is true', () => {
    // A long decline that reclaims the average AND breaks the prior 20-day high in one close.
    const decline = Array.from({ length: 30 }, (_, i) => 130 - i);
    const hits = fired('X', [...decline, 135]);
    expect(hits.length).toBeGreaterThan(1);
    expect(hits).toContain('reclaim_ma20');
    expect(hits).toContain('breakout_20d');
  });
});

describe('screenUniverse — liquidity filters run first', () => {
  const breakout = [...flat(100, 30), 105];
  const cheap = [...flat(2, 30), 2.5];

  it('screens a qualifying name', () => {
    const r = screenUniverse([{ symbol: 'OK', closes: breakout, advUsd: 50_000_000 }]);
    expect(r.map((c) => c.symbol)).toContain('OK');
  });

  it('drops names below the price floor before evaluating setups', () => {
    const r = screenUniverse([{ symbol: 'PENNY', closes: cheap, advUsd: 50_000_000 }]);
    expect(r).toEqual([]);
  });

  it('drops illiquid names — a setup on an untradeable name is not a candidate', () => {
    const r = screenUniverse([{ symbol: 'THIN', closes: breakout, advUsd: 1000 }]);
    expect(r).toEqual([]);
  });

  it('accepts a name with no ADV supplied rather than silently excluding it', () => {
    const r = screenUniverse([{ symbol: 'NOADV', closes: breakout }]);
    expect(r.map((c) => c.symbol)).toContain('NOADV');
  });

  it('prefers an explicit last price over the final close for the price filter', () => {
    // Closes look fine, but the live price has collapsed below the floor.
    const r = screenUniverse([{ symbol: 'GAPPED', closes: breakout, last: 1.0, advUsd: 50_000_000 }]);
    expect(r).toEqual([]);
  });

  it('exposes its defaults so a backtest can pin them as one variant', () => {
    expect(DEFAULT_FILTERS).toEqual({ minPrice: 5.0, minAdvUsd: 5_000_000 });
  });
});

describe('pre-registered thresholds', () => {
  it('match the published day-trader values', () => {
    // Changing any of these is a NEW VARIANT and must count toward the deflated-Sharpe penalty.
    expect(FLAG_RUN_MIN).toBe(0.10);
    expect(FLAG_RANGE_MAX).toBe(0.05);
    expect(RSI_OVERSOLD).toBe(30);
    expect(MA_PERIOD).toBe(20);
  });
});
