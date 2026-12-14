import { describe, it, expect } from 'vitest';
import {
  wilsonInterval, tradesNeededFor, scoreOutcomes,
  MIN_SETTLED_FOR_VERDICT, ASSUMED_R_DISPERSION,
} from './verdict.js';

describe('wilsonInterval', () => {
  it('brackets the point estimate', () => {
    const [lo, hi] = wilsonInterval(60, 100);
    expect(lo).toBeLessThan(0.6);
    expect(hi).toBeGreaterThan(0.6);
  });

  it('stays inside [0,1] at the extremes, where the normal approximation does not', () => {
    for (const [w, n] of [[0, 10], [10, 10], [1, 3], [0, 1]] as const) {
      const [lo, hi] = wilsonInterval(w, n);
      expect(lo).toBeGreaterThanOrEqual(0);
      expect(hi).toBeLessThanOrEqual(1);
    }
  });

  it('narrows as n grows', () => {
    const small = wilsonInterval(6, 10);
    const large = wilsonInterval(600, 1000);
    expect(large[1] - large[0]).toBeLessThan(small[1] - small[0]);
  });

  it('returns the full range for no data and rejects impossible counts', () => {
    expect(wilsonInterval(0, 0)).toEqual([0, 1]);
    expect(() => wilsonInterval(5, 3)).toThrow();
    expect(() => wilsonInterval(-1, 3)).toThrow();
  });
});

describe('tradesNeededFor', () => {
  it('reproduces roughly the ~1100 figure for a 0.13R edge', () => {
    const n = tradesNeededFor(0.13, ASSUMED_R_DISPERSION);
    expect(n).toBeGreaterThan(900);
    expect(n).toBeLessThan(1300);
  });

  it('needs fewer trades for a larger edge', () => {
    expect(tradesNeededFor(0.5)).toBeLessThan(tradesNeededFor(0.13));
  });

  it('rejects a non-positive edge', () => {
    expect(() => tradesNeededFor(0)).toThrow();
    expect(() => tradesNeededFor(-0.1)).toThrow();
  });
});

describe('scoreOutcomes', () => {
  const base = { totalPnlCostedUsd: 0, totalBenchmarkUsd: 0 };

  it('refuses a verdict below the minimum sample, however good the run looks', () => {
    // 8 wins from 8 trades. The exact situation that gets acted on in practice.
    const s = scoreOutcomes({ ...base, settled: 8, wins: 8, totalPnlCostedUsd: 900 });
    expect(s.verdict).toBe('insufficient_data');
    expect(s.reason).toContain('no verdict below');
  });

  it('still refuses at one trade short of the threshold', () => {
    const s = scoreOutcomes({ ...base, settled: MIN_SETTLED_FOR_VERDICT - 1, wins: 25 });
    expect(s.verdict).toBe('insufficient_data');
  });

  it('calls a possible edge only when it beats BOTH a coin flip and buy-and-hold', () => {
    const good = scoreOutcomes({ settled: 100, wins: 68, totalPnlCostedUsd: 5000, totalBenchmarkUsd: 1200 });
    expect(good.verdict).toBe('possible_edge');
    expect(good.hitRateCI[0]).toBeGreaterThan(0.5);
  });

  it('does NOT call an edge on a high hit rate that loses to buy-and-hold', () => {
    // 68% of trades win, but the index did better: no edge, just drift.
    const s = scoreOutcomes({ settled: 100, wins: 68, totalPnlCostedUsd: 1000, totalBenchmarkUsd: 4000 });
    expect(s.verdict).not.toBe('possible_edge');
    expect(s.pnlVsBenchmarkUsd).toBeLessThan(0);
  });

  it('does NOT call an edge on profit alone when the hit-rate interval straddles 50%', () => {
    const s = scoreOutcomes({ settled: 40, wins: 21, totalPnlCostedUsd: 800, totalBenchmarkUsd: 100 });
    expect(s.verdict).toBe('indistinguishable_from_noise');
  });

  it('flags a likely negative edge when the interval sits below a coin flip', () => {
    const s = scoreOutcomes({ settled: 100, wins: 30, totalPnlCostedUsd: -4000, totalBenchmarkUsd: 500 });
    expect(s.verdict).toBe('likely_negative');
  });

  it('words an inconclusive result as ignorance, not as a proven absence of edge', () => {
    const s = scoreOutcomes({ settled: 50, wins: 26, totalPnlCostedUsd: 50, totalBenchmarkUsd: 40 });
    expect(s.verdict).toBe('indistinguishable_from_noise');
    expect(s.reason).toContain('ignorance, not a proven absence');
  });

  it('reports how many more trades are needed, then stops once the sample is adequate', () => {
    expect(scoreOutcomes({ ...base, settled: 100, wins: 55 }).moreTradesNeeded).toBeGreaterThan(0);
    expect(scoreOutcomes({ ...base, settled: 5000, wins: 2600 }).moreTradesNeeded).toBeNull();
  });

  it('handles zero trades without dividing by zero', () => {
    const s = scoreOutcomes({ ...base, settled: 0, wins: 0 });
    expect(s.verdict).toBe('insufficient_data');
    expect(s.hitRate).toBe(0);
  });

  it('rejects incoherent input rather than reporting nonsense', () => {
    expect(() => scoreOutcomes({ ...base, settled: 10, wins: 11 })).toThrow();
    expect(() => scoreOutcomes({ ...base, settled: -1, wins: 0 })).toThrow();
  });
});
