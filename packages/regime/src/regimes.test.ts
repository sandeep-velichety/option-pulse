import { describe, it, expect } from 'vitest';
import {
  scoreMacroRegime, MACRO_LOOKBACK as LOOKBACK, TLT_MOMENTUM_DAYS,
  applyAbsoluteGuard, MACRO_ABSOLUTE_GUARDS, BENIGN_MAX_MAGNITUDE, ELEVATED_MAX_CALM,
} from './macro.js';
import { scoreGeopoliticalRegime, GEO_SECTOR_MAP } from './geopolitical.js';
import { MULTIPLIER_UNAVAILABLE } from './score.js';

/** A flat series of `v`, long enough for percentile context. */
const flat = (v: number, n = LOOKBACK): number[] => Array(n).fill(v);
/** A series sitting at its own historical HIGH: 1 year of `low`, then `high` today. */
const atHigh = (low: number, high: number): number[] => [...flat(low, LOOKBACK - 1), high];
/** A series sitting at its own historical LOW. */
const atLow = (high: number, low: number): number[] => [...flat(high, LOOKBACK - 1), low];

describe('scoreMacroRegime — sign conventions', () => {
  // Getting any of these signs backwards would invert the strategy and still look plausible,
  // so each leg is pinned independently.

  it('reads a WIDE credit spread as risk-off', () => {
    const r = scoreMacroRegime({ creditSpread: atHigh(3, 12), vix: flat(18) });
    expect(r.inputs.find((i) => i.name === 'credit_spread')!.contribution!).toBeLessThan(0);
  });

  it('reads a TIGHT credit spread as risk-on', () => {
    const r = scoreMacroRegime({ creditSpread: atLow(8, 2.5), vix: flat(18) });
    expect(r.inputs.find((i) => i.name === 'credit_spread')!.contribution!).toBeGreaterThan(0);
  });

  it('reads HIGH VIX as risk-off and LOW VIX as risk-on', () => {
    const hi = scoreMacroRegime({ vix: atHigh(15, 45), creditSpread: flat(4) });
    const lo = scoreMacroRegime({ vix: atLow(30, 11), creditSpread: flat(4) });
    expect(hi.inputs.find((i) => i.name === 'vix')!.contribution!).toBeLessThan(0);
    expect(lo.inputs.find((i) => i.name === 'vix')!.contribution!).toBeGreaterThan(0);
  });

  it('reads a NARROW/inverted term spread as risk-off', () => {
    const r = scoreMacroRegime({ termSpread: atLow(1.5, -0.8), creditSpread: flat(4) });
    expect(r.inputs.find((i) => i.name === 'term_spread')!.contribution!).toBeLessThan(0);
  });

  it('reads a sharp TLT rally as risk-off — flight to safety', () => {
    const tlt = [...flat(100, LOOKBACK - TLT_MOMENTUM_DAYS - 1), ...Array.from({ length: TLT_MOMENTUM_DAYS + 1 }, (_, i) => 100 + i)];
    const r = scoreMacroRegime({ tltClose: tlt, creditSpread: flat(4), vix: flat(18) });
    expect(r.inputs.find((i) => i.name === 'tlt_momentum')!.contribution!).toBeLessThan(0);
  });

  it('reads a TLT selloff as risk-on', () => {
    const tlt = [...flat(120, LOOKBACK - TLT_MOMENTUM_DAYS - 1), ...Array.from({ length: TLT_MOMENTUM_DAYS + 1 }, (_, i) => 120 - i)];
    const r = scoreMacroRegime({ tltClose: tlt, creditSpread: flat(4), vix: flat(18) });
    expect(r.inputs.find((i) => i.name === 'tlt_momentum')!.contribution!).toBeGreaterThan(0);
  });
});

describe('scoreMacroRegime — stress and calm', () => {
  it('calls a broad stress reading risk_off and cuts size', () => {
    const r = scoreMacroRegime({
      creditSpread: atHigh(3, 14), vix: atHigh(14, 50), termSpread: atLow(1.5, -0.9),
    });
    expect(r.label).toBe('risk_off');
    expect(r.sizeMultiplier).toBeLessThan(1);
  });

  it('calls a broad calm reading risk_on at full size', () => {
    const r = scoreMacroRegime({
      creditSpread: atLow(9, 2.8), vix: atLow(35, 11), termSpread: atHigh(0.2, 2.4),
    });
    expect(r.label).toBe('risk_on');
    expect(r.sizeMultiplier).toBe(1);
  });

  it('is unavailable with no series at all, and does not permit full size', () => {
    const r = scoreMacroRegime({});
    expect(r.label).toBe('unavailable');
    expect(r.sizeMultiplier).toBe(MULTIPLIER_UNAVAILABLE);
  });

  it('is unavailable on a single usable series — one input is not a regime', () => {
    expect(scoreMacroRegime({ vix: flat(20) }).label).toBe('unavailable');
  });

  it('explains WHICH series were missing, and why, in the right places', () => {
    const r = scoreMacroRegime({ vix: flat(20) });
    // The summary names them...
    expect(r.reason).toMatch(/credit_spread|term_spread/);
    expect(r.reason).toContain('Missing or too short');
    // ...and each input carries the specific reason it could not be used.
    expect(r.inputs.find((i) => i.name === 'credit_spread')!.note).toBe('series not supplied');
  });

  it('survives a short series without pretending it is usable', () => {
    const r = scoreMacroRegime({ vix: flat(20, 10), creditSpread: flat(4, 10) });
    expect(r.label).toBe('unavailable');
    expect(r.inputs.find((i) => i.name === 'vix')!.note).toContain('observations');
  });

  it('tolerates nulls scattered through a series', () => {
    const gappy = flat(4).map((v, i) => (i % 7 === 0 ? null : v));
    const r = scoreMacroRegime({ creditSpread: gappy, vix: flat(18) });
    expect(r.label).not.toBe('unavailable');
  });
});

describe('scoreGeopoliticalRegime', () => {
  it('reads HIGH GPR as risk-off', () => {
    const r = scoreGeopoliticalRegime({ gpr: atHigh(80, 300) });
    expect(r.inputs.find((i) => i.name === 'gpr_level')!.contribution!).toBeLessThan(0);
  });

  it('reads LOW GPR as risk-on', () => {
    const r = scoreGeopoliticalRegime({ gpr: atLow(200, 60) });
    expect(r.inputs.find((i) => i.name === 'gpr_level')!.contribution!).toBeGreaterThan(0);
  });

  it('reads a rapid escalation as risk-off even from a modest level', () => {
    const esc = [...flat(100, LOOKBACK - 6), 110, 130, 160, 200, 240, 280];
    const r = scoreGeopoliticalRegime({ gpr: esc });
    expect(r.inputs.find((i) => i.name === 'gpr_change')!.contribution!).toBeLessThan(0);
  });

  it('expresses a sector tilt ONLY when risk is elevated', () => {
    const stressed = scoreGeopoliticalRegime({ gpr: atHigh(80, 400), gprThreats: atHigh(80, 400), gprActs: atHigh(80, 400) });
    const calm = scoreGeopoliticalRegime({ gpr: atLow(300, 50), gprThreats: atLow(300, 50), gprActs: atLow(300, 50) });
    expect(stressed.label).toBe('risk_off');
    expect(stressed.tilt.up).toEqual(GEO_SECTOR_MAP.up);
    expect(stressed.tilt.down).toEqual(GEO_SECTOR_MAP.down);
    // A calm regime asserts no sector view — the claim is about behaviour under stress.
    expect(calm.tilt.up).toEqual([]);
    expect(calm.tilt.down).toEqual([]);
  });

  it('detects threats running ahead of acts — the sell-the-rumour hypothesis', () => {
    const r = scoreGeopoliticalRegime({
      gpr: flat(100), gprThreats: atHigh(50, 300), gprActs: atLow(200, 40),
    });
    expect(r.threatsExceedActs).toBe(true);
  });

  it('detects acts running ahead of threats', () => {
    const r = scoreGeopoliticalRegime({
      gpr: flat(100), gprThreats: atLow(200, 40), gprActs: atHigh(50, 300),
    });
    expect(r.threatsExceedActs).toBe(false);
  });

  it('reports threatsExceedActs as null when either sub-index is absent', () => {
    expect(scoreGeopoliticalRegime({ gpr: flat(100) }).threatsExceedActs).toBeNull();
    expect(scoreGeopoliticalRegime({ gpr: flat(100), gprThreats: flat(80) }).threatsExceedActs).toBeNull();
  });

  it('is unavailable with no GPR at all', () => {
    const r = scoreGeopoliticalRegime({});
    expect(r.label).toBe('unavailable');
    expect(r.tilt.up).toEqual([]);
  });

  it('keeps the sector map fixed — it is a pre-registered variant, not a tunable', () => {
    expect(GEO_SECTOR_MAP.up).toEqual(['ITA', 'XAR', 'XLE', 'GLD', 'XLU']);
    expect(GEO_SECTOR_MAP.down).toEqual(['XLY', 'JETS', 'XRT']);
  });
});

describe('absolute-level guards', () => {
  const flat = (v: number, n = 252): Array<number | null> => Array.from({ length: n }, () => v);
  /** A series that ends at its own maximum, so the percentile reads 1.00. */
  const risingTo = (hi: number, n = 252): Array<number | null> =>
    Array.from({ length: n }, (_, i) => (hi * (0.5 + (0.5 * i) / (n - 1))));

  it('caps a maximal STRESS reading when the absolute level is benign', () => {
    // The live case from 2026-12-17: HY OAS 3.91% topped its window and scored -1.00, which is
    // historically absurd — 2020 peaked near 10%.
    expect(applyAbsoluteGuard(-1, 3.91, MACRO_ABSOLUTE_GUARDS['credit_spread'])).toBeCloseTo(-BENIGN_MAX_MAGNITUDE, 6);
  });

  it('permits the full stress reading once the absolute level is genuinely severe', () => {
    expect(applyAbsoluteGuard(-1, 8.5, MACRO_ABSOLUTE_GUARDS['credit_spread'])).toBeCloseTo(-1, 6);
  });

  it('scales between benign and severe rather than stepping', () => {
    // Halfway from 5.0 to 8.0 permits halfway from 0.5 to 1.0.
    expect(applyAbsoluteGuard(-1, 6.5, MACRO_ABSOLUTE_GUARDS['credit_spread'])).toBeCloseTo(-0.75, 6);
  });

  it('caps a maximal CALM reading when the absolute level is elevated', () => {
    // The mirror failure, and the easier one to overlook: VIX 45 at the bottom of a 45-80 range
    // scores +1.00 calm. Without this half the guard would license full size right after a crash.
    const g = applyAbsoluteGuard(1, 45, MACRO_ABSOLUTE_GUARDS['vix']);
    expect(g).toBeCloseTo(ELEVATED_MAX_CALM, 6);
  });

  it('leaves a genuinely calm reading alone', () => {
    expect(applyAbsoluteGuard(1, 12, MACRO_ABSOLUTE_GUARDS['vix'])).toBeCloseTo(1, 6);
  });

  it('does not touch a series with no guard — the term spread keeps pure percentile', () => {
    expect(MACRO_ABSOLUTE_GUARDS['term_spread']).toBeUndefined();
    expect(applyAbsoluteGuard(-1, 0.19, MACRO_ABSOLUTE_GUARDS['term_spread'])).toBe(-1);
  });

  it('passes nulls through', () => {
    expect(applyAbsoluteGuard(null, 3.91, MACRO_ABSOLUTE_GUARDS['credit_spread'])).toBeNull();
    expect(applyAbsoluteGuard(-1, null, MACRO_ABSOLUTE_GUARDS['credit_spread'])).toBe(-1);
  });

  it('REPRODUCES the live stand-down and shows it no longer fires', () => {
    // The exact 2026-12-17 reading: T10Y2Y 0.19 (near its low), HY OAS 3.91 (at its high),
    // VIX 25.4 (high). Previously scored -0.93 -> size x0, halting all new positions.
    const r = scoreMacroRegime({
      termSpread: risingTo(0.19).reverse(),   // ends at the LOW of the window
      creditSpread: risingTo(3.91),           // ends at the HIGH
      vix: risingTo(25.4),                    // ends at the HIGH
    });
    expect(r.label).toBe('risk_off');          // still risk-off: the tape IS selling off
    expect(r.sizeMultiplier).toBeGreaterThan(0); // but no longer a total stand-down
    expect(r.score).toBeGreaterThan(-0.9);
  });

  it('still stands down when the absolute levels genuinely agree', () => {
    // HY OAS 9% and VIX 50 is a real crisis, and the guard must not blunt it.
    const r = scoreMacroRegime({
      termSpread: risingTo(0.1).reverse(),
      creditSpread: risingTo(9),
      vix: risingTo(50),
    });
    expect(r.sizeMultiplier).toBe(0);
  });

  it('notes in the contribution when a percentile was overruled', () => {
    const r = scoreMacroRegime({ creditSpread: risingTo(3.91), vix: risingTo(25.4) });
    const credit = r.inputs.find((i) => i.name === 'credit_spread');
    expect(credit?.note).toContain('capped to');
    expect(credit?.note).toContain('absolute level');
  });
});
