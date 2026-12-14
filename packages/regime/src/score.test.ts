import { describe, it, expect } from 'vitest';
import {
  cleanTail, percentileRank, percentileToContribution, changeOver, combine,
  MIN_INPUTS, MIN_HISTORY, MULTIPLIER_UNAVAILABLE, MULTIPLIER_STAND_DOWN,
  MULTIPLIER_RISK_ON, MULTIPLIER_NEUTRAL, MULTIPLIER_RISK_OFF, STAND_DOWN_SCORE,
} from './score.js';

/** `n` values rising from 0 to n-1 — a known distribution for percentile assertions. */
const ramp = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

describe('cleanTail', () => {
  it('drops nulls and gaps rather than filling them', () => {
    // Filling a holiday gap with the previous value would invent an observation.
    expect(cleanTail([1, null, 2, undefined, 3], 10)).toEqual([1, 2, 3]);
  });
  it('keeps the most recent n, in oldest-to-newest order', () => {
    expect(cleanTail([1, 2, 3, 4, 5], 3)).toEqual([3, 4, 5]);
  });
  it('rejects NaN and Infinity as values', () => {
    expect(cleanTail([1, NaN, Infinity, 2], 10)).toEqual([1, 2]);
  });
  it('returns empty for an empty series', () => {
    expect(cleanTail([], 10)).toEqual([]);
  });
});

describe('percentileRank', () => {
  it('returns null below the minimum history, rather than a confident-looking number', () => {
    expect(percentileRank(ramp(MIN_HISTORY - 1), 10)).toBeNull();
    expect(percentileRank(ramp(MIN_HISTORY), 10)).not.toBeNull();
  });
  it('places a value correctly within a known distribution', () => {
    const s = ramp(100);
    expect(percentileRank(s, 49)!).toBeCloseTo(0.5, 2);
    expect(percentileRank(s, 0)!).toBeCloseTo(0.01, 2);
    expect(percentileRank(s, 99)!).toBe(1);
  });
  it('handles values outside the observed range', () => {
    expect(percentileRank(ramp(100), 1000)).toBe(1);
    expect(percentileRank(ramp(100), -1000)).toBe(0);
  });
});

describe('percentileToContribution', () => {
  it('maps [0,1] onto [-1,+1]', () => {
    expect(percentileToContribution(0)).toBe(-1);
    expect(percentileToContribution(0.5)).toBe(0);
    expect(percentileToContribution(1)).toBe(1);
  });
  it('inverts when asked, so a high reading can mean risk-off', () => {
    expect(percentileToContribution(1, true)).toBe(-1);
    expect(percentileToContribution(0, true)).toBe(1);
  });
  it('propagates null', () => {
    expect(percentileToContribution(null)).toBeNull();
  });
});

describe('changeOver', () => {
  it('computes fractional change over the requested span', () => {
    expect(changeOver([100, 101, 102, 110], 3)!).toBeCloseTo(0.1, 6);
  });
  it('returns null with insufficient observations', () => {
    expect(changeOver([100, 110], 5)).toBeNull();
  });
  it('returns null rather than dividing by zero', () => {
    expect(changeOver([0, 5], 1)).toBeNull();
  });
});

describe('combine — the missing-data rule', () => {
  const c = (name: string, contribution: number | null, weight = 1) =>
    ({ name, value: 1, contribution, weight });

  it('returns unavailable below MIN_INPUTS usable inputs', () => {
    const r = combine([c('a', 0.5), c('b', null), c('c', null)], 'test');
    expect(r.label).toBe('unavailable');
    expect(r.score).toBeNull();
  });

  it('says UNKNOWN rather than calm, and does not permit full size', () => {
    // The vix=0 lesson: an absent feed must never read as a benign signal.
    const r = combine([c('a', null), c('b', null)], 'test');
    expect(r.sizeMultiplier).toBe(MULTIPLIER_UNAVAILABLE);
    expect(r.sizeMultiplier).toBeLessThan(MULTIPLIER_RISK_ON);
    expect(r.reason).toContain('UNKNOWN');
  });

  it('a missing input neither drags the score toward zero nor counts as neutral', () => {
    const withMissing = combine([c('a', 1), c('b', 1), c('c', null)], 'test');
    const withoutMissing = combine([c('a', 1), c('b', 1)], 'test');
    expect(withMissing.score).toBe(withoutMissing.score);
  });

  it('weights inputs as given', () => {
    // +1 at weight 3 against -1 at weight 1 → +0.5
    const r = combine([c('heavy', 1, 3), c('light', -1, 1)], 'test');
    expect(r.score!).toBeCloseTo(0.5, 6);
  });

  it('labels and sizes across the whole range', () => {
    expect(combine([c('a', 1), c('b', 1)], 't')).toMatchObject({ label: 'risk_on', sizeMultiplier: MULTIPLIER_RISK_ON });
    expect(combine([c('a', 0), c('b', 0)], 't')).toMatchObject({ label: 'neutral', sizeMultiplier: MULTIPLIER_NEUTRAL });
    expect(combine([c('a', -0.5), c('b', -0.5)], 't')).toMatchObject({ label: 'risk_off', sizeMultiplier: MULTIPLIER_RISK_OFF });
  });

  it('stands down entirely at the extreme', () => {
    const r = combine([c('a', -1), c('b', -1)], 'test');
    expect(r.score!).toBeLessThanOrEqual(STAND_DOWN_SCORE);
    expect(r.sizeMultiplier).toBe(MULTIPLIER_STAND_DOWN);
  });

  it('reports every input, used or not, for the audit trail', () => {
    const r = combine([c('a', 1), c('b', 1), c('c', null)], 'test');
    expect(r.inputs).toHaveLength(3);
    expect(r.inputs.find((i) => i.name === 'c')?.contribution).toBeNull();
  });

  it('never returns a score outside [-1, 1]', () => {
    const r = combine([c('a', 5), c('b', 5)], 'test');
    expect(r.score!).toBeLessThanOrEqual(1);
  });

  it('MIN_INPUTS is 2 — a single input is not a regime', () => {
    expect(MIN_INPUTS).toBe(2);
  });
});
