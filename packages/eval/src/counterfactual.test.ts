import { describe, it, expect } from 'vitest';
import {
  evaluateThesis, classifyGateCall, summariseGateCalls, wasApproved,
  type PathBar, type DecisionThesis, type GateCall, type ThesisOutcome,
} from './counterfactual.js';

const bar = (high: number, low: number, close: number): PathBar => ({ high, low, close });
const longThesis = (over: Partial<DecisionThesis> = {}): DecisionThesis =>
  ({ side: 'buy', refPrice: 100, target: 110, stop: 95, ...over });

describe('evaluateThesis — path dependence', () => {
  it('scores a target reached before the stop as correct', () => {
    const r = evaluateThesis(longThesis(), [bar(104, 99, 103), bar(111, 105, 110)]);
    expect(r.resolution).toBe('target_first');
    expect(r.correct).toBe(true);
    expect(r.netReturn).toBeGreaterThan(0);
  });

  it('scores a stop reached before the target as WRONG, even if it later reaches the target', () => {
    // The critical case: a trade that stops out and then rallies was a loss. The stop would have
    // closed it. Scoring the horizon close alone would credit a thesis that never survived.
    const r = evaluateThesis(longThesis(), [bar(101, 94, 96), bar(115, 110, 112)]);
    expect(r.resolution).toBe('stop_first');
    expect(r.correct).toBe(false);
    expect(r.netReturn).toBeLessThan(0);
  });

  it('resolves a bar touching BOTH levels as the stop', () => {
    // Daily bars carry no intrabar sequence, so the order is genuinely unknown. Resolving toward
    // the winner would inflate every result in the flattering direction.
    const r = evaluateThesis(longThesis(), [bar(111, 94, 100)]);
    expect(r.resolution).toBe('stop_first');
    expect(r.correct).toBe(false);
  });

  it('falls back to the horizon close when neither level is reached', () => {
    const r = evaluateThesis(longThesis(), [bar(104, 99, 103), bar(106, 101, 105)]);
    expect(r.resolution).toBe('horizon_close');
    expect(r.correct).toBe(true);
  });

  it('counts a gross gain thinner than the round trip as WRONG', () => {
    // The real round trip under the shared cost model is ~4bp (MIN_SLIPPAGE_BPS 2 per side), so
    // the marginal case sits near +0.03%, not the +0.2% this test first assumed. Measured, not
    // guessed — the first version of this assertion was wrong, and an earlier comment in
    // averaging.ts put the figure at 80bp, which was wrong by a factor of twenty.
    const r = evaluateThesis(longThesis({ target: null, stop: null }), [bar(100.04, 99.99, 100.03)]);
    expect(r.correct).toBe(false);
    expect(r.netReturn).toBeLessThan(0);
  });

  it('counts a gain comfortably past the round trip as right', () => {
    const r = evaluateThesis(longThesis({ target: null, stop: null }), [bar(100.3, 99.9, 100.2)]);
    expect(r.correct).toBe(true);
    expect(r.netReturn).toBeCloseTo(0.0016, 4);   // +0.20% gross - 4bp
  });

  it('handles a SHORT thesis with the directions reversed', () => {
    const short: DecisionThesis = { side: 'sell', refPrice: 100, target: 90, stop: 105 };
    expect(evaluateThesis(short, [bar(101, 89, 91)]).resolution).toBe('target_first');
    expect(evaluateThesis(short, [bar(106, 99, 104)]).resolution).toBe('stop_first');
  });

  it('tracks the best and worst excursion, signed for direction', () => {
    const r = evaluateThesis(longThesis({ target: null, stop: null }), [bar(108, 92, 100)]);
    expect(r.maxFavourable).toBeCloseTo(0.08, 6);
    expect(r.maxAdverse).toBeCloseTo(-0.08, 6);
  });

  it('returns no_side when no direction was recorded — nothing to validate', () => {
    const r = evaluateThesis({ side: null, refPrice: 100 }, [bar(110, 90, 105)]);
    expect(r.resolution).toBe('no_side');
    expect(r.correct).toBeNull();
  });

  it('returns no_path when the price path is empty', () => {
    expect(evaluateThesis(longThesis(), []).resolution).toBe('no_path');
  });
});

describe('classifyGateCall — the 2x2', () => {
  const right: ThesisOutcome = { correct: true, netReturn: 0.1, resolution: 'target_first', maxFavourable: 0.1, maxAdverse: -0.01 };
  const wrong: ThesisOutcome = { correct: false, netReturn: -0.05, resolution: 'stop_first', maxFavourable: 0.01, maxAdverse: -0.05 };
  const unknown: ThesisOutcome = { correct: null, netReturn: null, resolution: 'no_side', maxFavourable: null, maxAdverse: null };

  it('approved + right is a true positive', () => {
    expect(classifyGateCall('approve', right)).toBe('true_positive');
  });
  it('approved + wrong is a FALSE POSITIVE — the gate should have blocked it', () => {
    expect(classifyGateCall('approve', wrong)).toBe('false_positive');
  });
  it('blocked + wrong is a TRUE NEGATIVE — refusing was right', () => {
    for (const v of ['reject', 'abstain', 'gate_rejected']) {
      expect(classifyGateCall(v, wrong)).toBe('true_negative');
    }
  });
  it('blocked + right is a FALSE NEGATIVE — a good trade refused', () => {
    // This never appears in the P&L, which is exactly why it needs counting.
    expect(classifyGateCall('abstain', right)).toBe('false_negative');
  });
  it('is unresolvable when no direction was recorded', () => {
    expect(classifyGateCall('abstain', unknown)).toBe('unresolvable');
  });
  it('treats only "approve" as a pass', () => {
    expect(wasApproved('approve')).toBe(true);
    for (const v of ['reject', 'abstain', 'gate_rejected', 'schema_failure', 'stale_snapshot']) {
      expect(wasApproved(v)).toBe(false);
    }
  });
});

describe('summariseGateCalls', () => {
  const mk = (call: GateCall, verdict: string, netReturn: number | null) => ({
    call, verdict,
    outcome: { correct: null, netReturn, resolution: 'horizon_close', maxFavourable: null, maxAdverse: null } as ThesisOutcome,
  });

  it('computes precision, recall and the blocked-correctly rate', () => {
    const s = summariseGateCalls([
      mk('true_positive', 'approve', 0.1),
      mk('false_positive', 'approve', -0.05),
      mk('true_negative', 'abstain', -0.08),
      mk('false_negative', 'abstain', 0.12),
    ]);
    expect(s.precision).toBeCloseTo(0.5, 6);          // 1 of 2 approvals was right
    expect(s.recall).toBeCloseTo(0.5, 6);             // 1 of 2 right theses was approved
    expect(s.blockedCorrectly).toBeCloseTo(0.5, 6);   // 1 of 2 refusals was justified
    expect(s.resolved).toBe(4);
  });

  it('flags a gate that blocked everything, and exposes it via blockedMeanReturn', () => {
    // The failure accuracy hides: refuse every trade and the true-negative rate looks perfect
    // while the system earns nothing. If the refused theses were profitable on average, the gate
    // is destroying value however good that rate looks.
    const s = summariseGateCalls([
      mk('false_negative', 'abstain', 0.2),
      mk('false_negative', 'abstain', 0.15),
      mk('true_negative', 'abstain', -0.03),
    ]);
    expect(s.precision).toBeNull();
    expect(s.notes.join(' ')).toContain('blocks everything');
    expect(s.blockedMeanReturn!).toBeGreaterThan(0);   // the tell
  });

  it('counts unresolvable decisions without scoring them as correct', () => {
    const s = summariseGateCalls([mk('unresolvable', 'abstain', null), mk('true_positive', 'approve', 0.1)]);
    expect(s.counts.unresolvable).toBe(1);
    expect(s.resolved).toBe(1);
    expect(s.precision).toBe(1);                        // the unresolvable one does not dilute it
    expect(s.notes.join(' ')).toContain('nothing to validate');
  });

  it('returns nulls rather than NaN on an empty set', () => {
    const s = summariseGateCalls([]);
    expect(s.precision).toBeNull();
    expect(s.recall).toBeNull();
    expect(s.approvedMeanReturn).toBeNull();
  });
});
