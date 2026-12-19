import { describe, it, expect } from 'vitest';
import { pickCandidates, DEFAULT_UNIVERSE } from './universe.js';
import type { Candidate } from './setups.js';

const h = (symbol: string, setup: Candidate['setup']): Candidate => ({ symbol, setup, trigger: { last: 1 } });

describe('pickCandidates', () => {
  it('merges setups per symbol, ranks by count then name, and caps', () => {
    const out = pickCandidates([h('ZZZ', 'breakout_20d'), h('AAA', 'oversold'), h('ZZZ', 'reclaim_ma20'), h('BBB', 'bull_flag')], new Set(), 2);
    expect(out.map((c) => c.symbol)).toEqual(['ZZZ', 'AAA']);
    expect(out[0]!.setups).toEqual(['breakout_20d', 'reclaim_ma20']);
    expect(out[0]!.trigger['reclaim_ma20']).toEqual({ last: 1 });
  });
  it('breaks ties by liquidity, not by name', () => {
    const out = pickCandidates([h('AAA', 'oversold'), h('ZZZ', 'oversold')], new Set(), 1, new Map([['AAA', 1e6], ['ZZZ', 9e9]]));
    expect(out.map((c) => c.symbol)).toEqual(['ZZZ']);
  });
  it('drops excluded names', () => {
    expect(pickCandidates([h('MSFT', 'oversold'), h('AMD', 'oversold')], new Set(['MSFT']), 5).map((c) => c.symbol)).toEqual(['AMD']);
  });
  it('has a sane default universe', () => {
    expect(new Set(DEFAULT_UNIVERSE).size).toBe(DEFAULT_UNIVERSE.length);
    expect(DEFAULT_UNIVERSE.length).toBeGreaterThan(90);
  });
});
