import { describe, it, expect } from 'vitest';
import { assessReversal, headlineTone, isRegularSession, easternParts, type HeldNews } from './reversal-plan.js';

const n = (headline: string, symbols = ['MSFT']): HeldNews =>
  ({ id: 1, headline, symbols, url: null, createdAt: new Date() });
const base = { symbol: 'MSFT', held: 'short' as const, daily: [], intraday: [], news: [] };

describe('headlineTone', () => {
  it('reads event headlines', () => {
    expect(headlineTone('Analyst upgrades Microsoft to Buy')).toBe('good');
    expect(headlineTone('Tesla cuts full-year guidance')).toBe('bad');
    expect(headlineTone('Microsoft Discloses Security Incidents Involving Azure AI Agents')).toBe('bad');
    expect(headlineTone('Nvidia beats Q3 revenue estimates')).toBe('good');
  });
  it('does not guess on price moves, mixed or plain headlines', () => {
    expect(headlineTone('Tesla shares surge')).toBe('unclear');
    expect(headlineTone('Apple beats EPS estimates but lowers guidance')).toBe('unclear');
    expect(headlineTone('Apple opens a new store')).toBe('unclear');
  });
});

describe('assessReversal', () => {
  it('returns null with no evidence', () => expect(assessReversal(base)).toBeNull());
  it('only watches on a single source', () => {
    expect(assessReversal({ ...base, intraday: ['reclaim_ma20', 'breakout_20d'] })?.level).toBe('watch');
    expect(assessReversal({ ...base, news: [n('Microsoft upgraded at Citi')] })?.level).toBe('watch');
  });
  it('alerts when chart and news agree, or both timeframes do', () => {
    expect(assessReversal({ ...base, intraday: ['reclaim_ma20'], news: [n('Microsoft upgraded at Citi')] })?.level).toBe('alert');
    expect(assessReversal({ ...base, intraday: ['reclaim_ma20'], daily: ['oversold_bounce'] })?.level).toBe('alert');
  });
  it('ignores news that helps the position, roundups, and other tickers', () => {
    expect(assessReversal({ ...base, news: [n('Microsoft downgraded')] })).toBeNull();
    expect(assessReversal({ ...base, news: [n('Upgraded today', ['MSFT', 'A', 'B', 'C'])] })).toBeNull();
    expect(assessReversal({ ...base, news: [n('Upgraded today', ['AAPL'])] })).toBeNull();
  });
  it('flips direction for a long', () => {
    expect(assessReversal({ ...base, held: 'long', news: [n('Microsoft downgraded')] })?.level).toBe('watch');
  });
  it('matches crypto with or without the slash', () => {
    expect(assessReversal({ ...base, symbol: 'BTCUSD', held: 'long', news: [n('Bitcoin exchange fraud probe', ['BTC/USD'])] })).not.toBeNull();
  });
});

describe('session filter', () => {
  it('handles winter and summer time', () => {
    expect(isRegularSession(new Date('2026-12-17T14:30:00Z'))).toBe(true);
    expect(isRegularSession(new Date('2026-12-17T14:00:00Z'))).toBe(false);
    expect(isRegularSession(new Date('2026-07-17T13:30:00Z'))).toBe(true);
    expect(isRegularSession(new Date('2026-12-17T21:00:00Z'))).toBe(false);
    expect(easternParts(new Date('2026-12-17T02:00:00Z')).date).toBe('2026-12-16');
  });
});
