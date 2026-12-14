import { describe, it, expect } from 'vitest';
import { diagnose, countsAgainstTrader, LATE_ENTRY_SECONDS } from './diagnose.js';
import type { DiagnoseInput } from './diagnose.js';

const loss = (over: Partial<DiagnoseInput> = {}): DiagnoseInput => ({
  pnlCostedUsd: -150,
  side: 'buy',
  entryPrice: 100,
  exitPrice: 98,
  exitReason: 'stop_loss',
  signalInstrument: 'call',
  signalView: 'bullish',
  latencySeconds: 120,
  heldDays: 3,
  statedHorizonDays: 4,
  ...over,
});

describe('diagnose', () => {
  it('reports a win on costed p&l, not paper', () => {
    expect(diagnose(loss({ pnlCostedUsd: 42 })).failureClass).toBe('win');
  });

  it('blames an execution bug before anything else, so our defects are never charged to the trader', () => {
    const d = diagnose(loss({ executionError: 'fractional qty rejected' }));
    expect(d.failureClass).toBe('execution_bug');
    expect(countsAgainstTrader(d.failureClass)).toBe(false);
  });

  it('checks execution even on a trade that would otherwise look like a win', () => {
    expect(diagnose(loss({ pnlCostedUsd: 500, executionError: 'wrong side submitted' })).failureClass)
      .toBe('execution_bug');
  });

  it('calls a spread a translation failure rather than a wrong call', () => {
    const d = diagnose(loss({ signalInstrument: 'spread' }));
    expect(d.failureClass).toBe('translation_failure');
    expect(d.note).toContain('not a directional call');
    expect(countsAgainstTrader(d.failureClass)).toBe(false);
  });

  it('treats a neutral view as untranslatable into a share trade', () => {
    const d = diagnose(loss({ signalView: 'neutral', signalInstrument: 'call' }));
    expect(d.failureClass).toBe('translation_failure');
  });

  it('flags a late entry past the threshold', () => {
    const d = diagnose(loss({ latencySeconds: LATE_ENTRY_SECONDS + 60 }));
    expect(d.failureClass).toBe('late_entry');
    expect(countsAgainstTrader(d.failureClass)).toBe(false);
  });

  it('does not flag a prompt fill as late', () => {
    expect(diagnose(loss({ latencySeconds: 60 })).failureClass).not.toBe('late_entry');
  });

  it('separates a vindicated stop-out from a wrong thesis', () => {
    // Stopped at 98, but the price reached 104 in our favour afterwards.
    const d = diagnose(loss({ bestFavourablePrice: 104 }));
    expect(d.failureClass).toBe('noise_stopout');
    expect(d.note).toContain('too tight');
    expect(countsAgainstTrader(d.failureClass)).toBe(false);
  });

  it('does not excuse a stop-out that never went our way', () => {
    expect(diagnose(loss({ bestFavourablePrice: 99.5 })).failureClass).toBe('signal_wrong');
  });

  it('handles a short position when judging a favourable excursion', () => {
    const d = diagnose(loss({
      side: 'sell', signalView: 'bearish', entryPrice: 100, exitPrice: 102,
      bestFavourablePrice: 94,
    }));
    expect(d.failureClass).toBe('noise_stopout');
  });

  it('flags a horizon mismatch when we held a fraction of the stated period', () => {
    const d = diagnose(loss({
      heldDays: 1, statedHorizonDays: 30, exitReason: 'time_exit', bestFavourablePrice: null,
    }));
    expect(d.failureClass).toBe('horizon_mismatch');
    expect(countsAgainstTrader(d.failureClass)).toBe(false);
  });

  it('counts a prompt, directional, fairly-held loser against the trader — the only such class', () => {
    const d = diagnose(loss());
    expect(d.failureClass).toBe('signal_wrong');
    expect(countsAgainstTrader(d.failureClass)).toBe(true);
  });

  it('falls back to unknown rather than guessing', () => {
    const d = diagnose(loss({
      signalView: null, signalInstrument: 'stock', latencySeconds: null,
      heldDays: null, statedHorizonDays: null, exitReason: null,
    }));
    expect(d.failureClass).toBe('unknown');
    expect(d.note).toContain('review by hand');
  });

  it('tolerates missing optional fields throughout', () => {
    expect(() => diagnose({
      pnlCostedUsd: -10, side: 'buy', entryPrice: 10, exitPrice: 9, exitReason: null,
      signalInstrument: null, signalView: null, latencySeconds: null,
      heldDays: null, statedHorizonDays: null,
    })).not.toThrow();
  });
});

describe('countsAgainstTrader', () => {
  it('charges only signal_wrong to the trader', () => {
    expect(countsAgainstTrader('signal_wrong')).toBe(true);
    for (const c of ['win', 'translation_failure', 'late_entry', 'noise_stopout',
                     'horizon_mismatch', 'execution_bug', 'unknown'] as const) {
      expect(countsAgainstTrader(c)).toBe(false);
    }
  });
});
