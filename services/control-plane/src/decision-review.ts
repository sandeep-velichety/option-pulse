import {
  evaluateThesis, classifyGateCall, summariseGateCalls,
  type PathBar, type GateCall, type ThesisOutcome,
} from '@trading-council/eval';
import { pool } from './db.js';

/**
 * Scores the council against what the market subsequently did — INCLUDING the trades it refused.
 *
 * Runs after a decision's horizon has elapsed, loads the price path from `daily_bars`, and writes
 * one `decision_reviews` row classifying the call:
 *
 *   approved + thesis right  -> true_positive
 *   approved + thesis wrong  -> false_positive   (should have been blocked)
 *   blocked  + thesis wrong  -> true_negative    (refusing was right)
 *   blocked  + thesis right  -> false_negative   (a good trade refused — invisible in the P&L)
 *
 * The last row is the point of the whole exercise. A false negative costs real money and leaves no
 * trace anywhere else in the system: no fill, no position, no loss. Only a counterfactual finds it.
 *
 * IDEMPOTENT by primary key — a decision is reviewed once and never re-scored, so re-running this
 * cannot drift the aggregates. `ON CONFLICT DO NOTHING` rather than an upsert, deliberately: a
 * review is a measurement of a fixed past, and if the same decision ever produced two different
 * verdicts the second one is a bug to investigate, not a value to overwrite with.
 */

/** Trading days are ~5/7 of calendar days; pad so a horizon's worth of bars actually exists. */
const CALENDAR_PAD = 1.6;

interface PendingDecision {
  decision_id: string;
  ticker: string;
  verdict: string;
  thesis_side: 'buy' | 'sell' | null;
  thesis_ref_price: string | null;
  thesis_horizon_days: number | null;
  thesis_target: string | null;
  thesis_stop: string | null;
  created_at: Date;
}

const num = (v: string | null): number | null => {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export async function runDecisionReview(limit = 200): Promise<void> {
  // Decisions whose horizon has elapsed and that have not been reviewed. The horizon defaults to
  // 14 days when none was recorded — matching computeExpiry's default rather than inventing a
  // second convention.
  const { rows } = await pool.query<PendingDecision>(
    `SELECT d.decision_id, d.ticker, d.verdict, d.thesis_side,
            d.thesis_ref_price::text, d.thesis_horizon_days,
            d.thesis_target::text, d.thesis_stop::text, d.created_at
       FROM decisions d
       LEFT JOIN decision_reviews r ON r.decision_id = d.decision_id
      WHERE r.decision_id IS NULL
        AND d.created_at + make_interval(days => COALESCE(d.thesis_horizon_days, 14)) < now()
      ORDER BY d.created_at ASC
      LIMIT $1`,
    [limit],
  );

  if (rows.length === 0) {
    console.log('[decision-review] nothing to resolve');
    return;
  }

  const scored: Array<{ call: GateCall; outcome: ThesisOutcome; verdict: string }> = [];

  for (const d of rows) {
    const horizon = d.thesis_horizon_days ?? 14;
    const end = new Date(d.created_at.getTime() + horizon * 86_400_000);
    const refPrice = num(d.thesis_ref_price);

    // The price path AFTER the decision, up to the horizon. Strictly after: a bar from the
    // decision day itself includes price action that preceded the call, and crediting the thesis
    // with a move it was made after would be lookahead in the one direction that flatters it.
    const bars = await pool.query<{ bar_date: string; high: string; low: string; close: string }>(
      `SELECT bar_date::text, high::text, low::text, close::text
         FROM daily_bars
        WHERE symbol = $1 AND bar_date > $2::date AND bar_date <= $3::date
        ORDER BY bar_date ASC`,
      [d.ticker, d.created_at.toISOString().slice(0, 10), end.toISOString().slice(0, 10)],
    );

    const path: PathBar[] = bars.rows
      .map((b) => ({ high: Number(b.high), low: Number(b.low), close: Number(b.close) }))
      .filter((b) => Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close));

    const outcome = evaluateThesis(
      {
        side: d.thesis_side,
        refPrice: refPrice ?? 0,
        target: num(d.thesis_target),
        stop: num(d.thesis_stop),
      },
      path,
    );
    const call = classifyGateCall(d.verdict, outcome);
    scored.push({ call, outcome, verdict: d.verdict });

    await pool.query(
      `INSERT INTO decision_reviews (
         decision_id, horizon_end, bars_used, resolution, thesis_correct,
         net_return, max_favourable, max_adverse, gate_call, verdict
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (decision_id) DO NOTHING`,
      [
        d.decision_id,
        end.toISOString().slice(0, 10),
        path.length,
        outcome.resolution,
        outcome.correct,
        outcome.netReturn,
        // Infinity is not representable in NUMERIC; an empty path leaves these at ±Infinity.
        Number.isFinite(outcome.maxFavourable ?? NaN) ? outcome.maxFavourable : null,
        Number.isFinite(outcome.maxAdverse ?? NaN) ? outcome.maxAdverse : null,
        call,
        d.verdict,
      ],
    );
  }

  const summary = summariseGateCalls(scored);
  console.log(
    `[decision-review] resolved ${summary.resolved}/${rows.length} — ` +
      `TP=${summary.counts.true_positive} FP=${summary.counts.false_positive} ` +
      `TN=${summary.counts.true_negative} FN=${summary.counts.false_negative} ` +
      `unresolvable=${summary.counts.unresolvable}`,
  );
  console.log(
    `[decision-review] precision=${fmt(summary.precision)} recall=${fmt(summary.recall)} ` +
      `blocked_correctly=${fmt(summary.blockedCorrectly)} ` +
      `approved_mean_return=${fmt(summary.approvedMeanReturn)} ` +
      `blocked_mean_return=${fmt(summary.blockedMeanReturn)}`,
  );
  for (const n of summary.notes) console.warn(`[decision-review] ${n}`);

  // The number that catches a gate which has simply stopped approving things. A positive mean
  // return on REFUSED theses means the refusals were costing money, however good the
  // true-negative count looks.
  if ((summary.blockedMeanReturn ?? 0) > 0 && summary.counts.false_negative > 0) {
    console.warn(
      `[decision-review] the theses this gate REFUSED were profitable on average ` +
        `(${fmt(summary.blockedMeanReturn)}) across ${summary.counts.false_negative} missed ` +
        `winner(s) — the gate may be too strict, not merely cautious`,
    );
  }
}

const fmt = (v: number | null): string => (v === null ? 'n/a' : v.toFixed(4));
