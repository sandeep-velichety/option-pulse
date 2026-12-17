import { describe, it, expect } from 'vitest';
import {
  combinedMultiplier, summariseMarket, rankHeadlines, describeExposures, composeBrief,
  narrativeInstruction, MAX_HEADLINES, MAX_MARKET_LINES,
} from './brief.js';
import type { Headline, PositionLine } from './brief.js';
import type { RegimeScore } from '@trading-council/regime';

const regime = (label: RegimeScore['label'], sizeMultiplier: number): RegimeScore => ({
  label, score: label === 'unavailable' ? null : 0, sizeMultiplier, inputs: [], reason: 'test',
});

const news = (over: Partial<Headline> = {}): Headline => ({
  headline: 'Something happened',
  source: 'benzinga',
  symbols: [],
  createdAt: new Date('2026-12-13T06:00:00Z'),
  ...over,
});

const pos = (over: Partial<PositionLine> & { ticker: string }): PositionLine => ({
  qty: 10, marketValue: 1000, unrealisedPl: 0, unrealisedPct: 0, ...over,
});

describe('combinedMultiplier', () => {
  it('takes the MINIMUM, so either regime can stand the system down', () => {
    // A calm bond market must not talk over an escalating conflict.
    expect(combinedMultiplier(regime('risk_on', 1.0), regime('risk_off', 0.0))).toBe(0);
    expect(combinedMultiplier(regime('risk_off', 0.25), regime('risk_on', 1.0))).toBe(0.25);
  });

  it('uses whichever regime is present when only one is', () => {
    expect(combinedMultiplier(regime('neutral', 0.6), null)).toBe(0.6);
    expect(combinedMultiplier(null, regime('neutral', 0.6))).toBe(0.6);
  });

  it('falls back to the unknown stance when neither is present', () => {
    expect(combinedMultiplier(null, null)).toBe(0.5);
  });
});

describe('summariseMarket', () => {
  const syms = [
    { symbol: 'AAPL', last: 101, prevClose: 100 },   // +1%, held
    { symbol: 'NVDA', last: 90, prevClose: 100 },    // -10%, not held
    { symbol: 'MSFT', last: 102, prevClose: 100 },   // +2%, not held
  ];

  it('puts held names first regardless of move size', () => {
    const r = summariseMarket(syms, ['AAPL']);
    expect(r[0]!.symbol).toBe('AAPL');
    expect(r[0]!.held).toBe(true);
  });

  it('orders the rest by absolute move, direction-agnostic', () => {
    const r = summariseMarket(syms, []);
    expect(r.map((l) => l.symbol)).toEqual(['NVDA', 'MSFT', 'AAPL']);
  });

  it('computes change against the prior close', () => {
    expect(summariseMarket(syms, [])[0]!.change).toBeCloseTo(-0.1, 6);
  });

  it('drops unpriced or zero-reference symbols rather than emitting Infinity', () => {
    const r = summariseMarket(
      [{ symbol: 'X', last: 10, prevClose: 0 }, { symbol: 'Y', last: NaN, prevClose: 5 }], [],
    );
    expect(r).toEqual([]);
  });

  it('respects the line limit', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ symbol: `S${i}`, last: 100 + i, prevClose: 100 }));
    expect(summariseMarket(many, [])).toHaveLength(MAX_MARKET_LINES);
  });

  it('matches held tickers case-insensitively', () => {
    expect(summariseMarket([{ symbol: 'aapl', last: 101, prevClose: 100 }], ['AAPL'])[0]!.held).toBe(true);
  });
});

describe('rankHeadlines', () => {
  it('ranks held-position news above watchlist above broad market', () => {
    const items = [
      news({ headline: 'broad', symbols: [] }),
      news({ headline: 'watched', symbols: ['MSFT'] }),
      news({ headline: 'held', symbols: ['AAPL'] }),
    ];
    const r = rankHeadlines(items, ['AAPL'], ['MSFT', 'AAPL']);
    expect(r.map((h) => h.headline)).toEqual(['held', 'watched', 'broad']);
    expect(r[0]!.relevance).toBe('held_position');
  });

  it('records which symbols matched, for audit', () => {
    const r = rankHeadlines([news({ symbols: ['AAPL', 'TSLA'] })], ['AAPL'], []);
    expect(r[0]!.matchedSymbols).toEqual(['AAPL']);
  });

  it('breaks ties by recency, newest first', () => {
    const older = news({ headline: 'older', createdAt: new Date('2026-12-13T01:00:00Z') });
    const newer = news({ headline: 'newer', createdAt: new Date('2026-12-13T07:00:00Z') });
    expect(rankHeadlines([older, newer], [], []).map((h) => h.headline)).toEqual(['newer', 'older']);
  });

  it('does not crash on an unparseable timestamp', () => {
    expect(() => rankHeadlines([news({ createdAt: 'not a date' })], [], [])).not.toThrow();
  });

  it('tolerates a missing symbols array', () => {
    const r = rankHeadlines([{ ...news(), symbols: undefined as unknown as string[] }], ['AAPL'], []);
    expect(r[0]!.relevance).toBe('broad_market');
  });

  it('respects the headline limit', () => {
    const many = Array.from({ length: 50 }, (_, i) => news({ headline: `h${i}` }));
    expect(rankHeadlines(many, [], [])).toHaveLength(MAX_HEADLINES);
  });
});

describe('describeExposures', () => {
  it('says plainly when nothing is at risk', () => {
    expect(describeExposures([], [])[0]).toContain('No open positions');
  });

  it('names the largest position and its share of gross exposure', () => {
    const r = describeExposures([pos({ ticker: 'AAPL', marketValue: 8000 }), pos({ ticker: 'MSFT', marketValue: 2000 })], []);
    expect(r[0]).toContain('AAPL');
    expect(r[0]).toContain('80%');
  });

  it('flags a position approaching the -20% decision point', () => {
    const r = describeExposures([pos({ ticker: 'NVDA', unrealisedPct: -0.18 })], []);
    expect(r.join(' ')).toContain('decision point');
    expect(r.join(' ')).toContain('NVDA');
  });

  it('flags a position near the +30% take-profit', () => {
    const r = describeExposures([pos({ ticker: 'AAPL', unrealisedPct: 0.27 })], []);
    expect(r.join(' ')).toContain('take-profit');
  });

  it('flags overnight news on a held name', () => {
    const h = rankHeadlines([news({ symbols: ['AAPL'] })], ['AAPL'], []);
    expect(describeExposures([pos({ ticker: 'AAPL' })], h).join(' ')).toContain('news touches held name');
  });

  it('states facts only — no forecast language anywhere', () => {
    const r = describeExposures(
      [pos({ ticker: 'NVDA', unrealisedPct: -0.18 }), pos({ ticker: 'AAPL', unrealisedPct: 0.27 })],
      [],
    ).join(' ').toLowerCase();
    for (const w of ['should rise', 'should fall', 'likely to', 'expect the market', 'we predict', 'will rally']) {
      expect(r).not.toContain(w);
    }
  });
});

describe('composeBrief', () => {
  const base = {
    briefDate: '2026-12-13',
    generatedAt: new Date('2026-12-13T13:00:00Z'),
    macro: regime('neutral', 0.6),
    geo: regime('risk_off', 0.25),
    symbols: [{ symbol: 'AAPL', last: 101, prevClose: 100 }],
    news: [news({ symbols: ['AAPL'] })],
    positions: [pos({ ticker: 'AAPL' })],
    watchlist: ['AAPL'],
    navUsd: 100_000,
  };

  it('assembles every section and takes the more conservative multiplier', () => {
    const b = composeBrief(base);
    expect(b.sizeMultiplier).toBe(0.25);
    expect(b.market).toHaveLength(1);
    expect(b.headlines).toHaveLength(1);
    expect(b.exposures.length).toBeGreaterThan(0);
    expect(b.warnings).toEqual([]);
  });

  it('warns when the macro regime is unavailable WITHOUT guessing at the cause', () => {
    // This test used to assert the warning named FRED_API_KEY. That wording cost weeks: the key
    // was set, and the real cause was that packages/regime was never called. A warning must not
    // name a cause it cannot distinguish — it says what is missing and points at the service log.

    const b = composeBrief({ ...base, macro: regime('unavailable', 0.5) });
    const w = b.warnings.join(' ');
    expect(w).toContain('Macro regime unavailable');
    expect(w).toContain('control-plane brief log');
    expect(w).not.toContain('FRED_API_KEY');
  });

  it('warns when the geopolitical regime is unavailable', () => {
    expect(composeBrief({ ...base, geo: null }).warnings.join(' ')).toContain('Geopolitical regime unavailable');
  });

  it('warns when there is no news, rather than presenting a brief that looks complete', () => {
    const b = composeBrief({ ...base, news: [] });
    expect(b.warnings.join(' ')).toContain('what happened in the world');
  });

  it('warns when no symbol was priced', () => {
    expect(composeBrief({ ...base, symbols: [] }).warnings.join(' ')).toContain('No priced symbols');
  });

  it('accumulates every warning when the brief is thin across the board', () => {
    const b = composeBrief({ ...base, macro: null, geo: null, news: [], symbols: [] });
    expect(b.warnings).toHaveLength(4);
    expect(b.sizeMultiplier).toBe(0.5); // unknown stance, not full size
  });
});

describe('narrativeInstruction', () => {
  it('forbids forecasting explicitly', () => {
    expect(narrativeInstruction).toContain('NEVER predict direction');
  });

  it('forbids inventing numbers', () => {
    expect(narrativeInstruction.toLowerCase()).toContain('do not estimate');
  });

  it('requires every warning to be reproduced', () => {
    expect(narrativeInstruction).toMatch(/Reproduce every warning/);
  });

  it('requires an unavailable regime to be reported as a data gap, not calm', () => {
    expect(narrativeInstruction).toContain('not a calm market');
  });
});

describe('composeBrief — the daily gate audit', () => {
  const base = {
    briefDate: '2026-12-16',
    generatedAt: new Date('2026-12-16T12:00:00Z'),
    macro: null,
    geo: null,
    symbols: [{ symbol: 'MSFT', last: 423, prevClose: 425 }],
    news: [],
    watchlist: ['MSFT'],
    navUsd: 98_325.56,
  };

  it('flags an open position over the cap as a WARNING, not a footnote', () => {
    // The real case: a 30-share MSFT short at ~13% of NAV, above the 10% cap, sitting unremarked.
    const b = composeBrief({
      ...base,
      positions: [pos({ ticker: 'MSFT', qty: -30, marketValue: -12_690.6, unrealisedPl: 1_053.4 })],
    });
    expect(b.audit.violations.map((v) => v.ticker)).toEqual(['MSFT']);
    expect(b.warnings.join(' ')).toContain('over the position cap');
    expect(b.warnings.join(' ')).toContain('does not resize an open position');
  });

  it('measures a short by absolute exposure, so it cannot hide behind a negative value', () => {
    const b = composeBrief({
      ...base,
      positions: [pos({ ticker: 'MSFT', qty: -30, marketValue: -12_690.6 })],
    });
    expect(b.audit.violations[0]!.notionalUsd).toBeCloseTo(12_690.6, 2);
    expect(b.audit.violations[0]!.direction).toBe('short');
  });

  it('raises no warning when every position is within the cap', () => {
    const b = composeBrief({
      ...base,
      positions: [pos({ ticker: 'AAPL', qty: 13, marketValue: 4_262.83, unrealisedPl: -386.53 })],
    });
    expect(b.audit.violations).toEqual([]);
    expect(b.warnings.join(' ')).not.toContain('position cap');
  });

  it('still audits when there are no positions at all', () => {
    const b = composeBrief({ ...base, positions: [] });
    expect(b.audit.violations).toEqual([]);
    expect(b.audit.grossExposureUsd).toBe(0);
  });
});
