import { describe, it, expect } from 'vitest';
import { reversalSetups } from './reversal.js';

const falling = Array.from({ length: 40 }, (_, i) => 200 - i);
const rising = Array.from({ length: 40 }, (_, i) => 100 + i);
const flat = Array<number>(40).fill(100);

describe('reversalSetups', () => {
  it('is silent on a flat tape and on too little history', () => {
    expect(reversalSetups('long', flat)).toEqual([]);
    expect(reversalSetups('short', flat)).toEqual([]);
    expect(reversalSetups('long', falling.slice(0, 10))).toEqual([]);
  });
  it('does not warn a short while the stock keeps falling', () => {
    expect(reversalSetups('short', falling)).toEqual([]);
  });
  it('warns a short on an up move out of oversold', () => {
    expect(reversalSetups('short', [...falling, 163])).toContain('oversold_bounce');
  });
  it('does not warn a long while the stock keeps rising', () => {
    expect(reversalSetups('long', rising)).toEqual([]);
  });
  it('warns a long on a down move out of overbought', () => {
    expect(reversalSetups('long', [...rising, 137])).toContain('overbought_fade');
  });
  it('mirrors the 20-bar break and the average cross', () => {
    const c = [...flat.slice(1), 101];
    expect(reversalSetups('long', [...c, 98])).toEqual(expect.arrayContaining(['breakdown_20d', 'lose_ma20']));
    expect(reversalSetups('short', [...flat.slice(1), 99, 102])).toEqual(
      expect.arrayContaining(['breakout_20d', 'reclaim_ma20']));
  });
  it('flags a drop followed by a tight pause on a long', () => {
    const c = [...Array<number>(25).fill(100), ...Array.from({ length: 10 }, (_, i) => 98 - i * 2), 80, 80.5, 80, 80.5, 80.2];
    expect(reversalSetups('long', c)).toContain('bear_flag');
  });
});
