import { pool } from './db.js';
import {
  pairAllFills, applyCosts, buyHoldBenchmark, diagnose, DEFAULT_COST_MODEL,
} from '@trading-council/eval';
import type { Fill, ClosedPosition } from '@trading-council/eval';
import { clog, cerr } from './log.js';

/**
 * Score closed positions. The missing link between "a trade happened" and "was it any good".
 *
 * Runs every cycle. Replays `fills` into position episodes (see packages/eval/positions), and for
 * each episode not already recorded writes one `signal_outcomes` row with:
 *
 *   - gross P&L, and **costed P&L** with slippage charged on both legs. Judge on the costed
 *     figure: paper fills sit near the quote with no slippage and no queue position, and
 *     frictions alone are what flipped published trading results from "beats the market" to
 *     "loses to buy-and-hold".
 *   - a **buy-and-hold benchmark** over the same ticker, notional and window. A trade that made
 *     1.5% while the stock rose 2% has negative edge, and without this column skill cannot be
 *     told from drift — a look-ahead-free benchmark of LLM trading agents found a median 78% of
 *     their return was simply factor exposure.
 *   - a **diagnosis** whose class implies a different fix, with our own defects (late entry,
 *     execution bug, a stop too tight) kept separate from the thesis being wrong.
 *
 * Idempotent: `(underlying, closed_at)` is unique, so re-running cannot double-count an episode.
 * Never throws — scoring is observation, and it must not be able to stop a trading cycle.
 */

/** How far back to replay fills. Long enough to catch a position opened weeks ago and closed today. */
export const LOOKBACK_DAYS = 120;

interface FillRow { ticker: string; side: string; qty: string; price: string; created_at: Date }

async function loadFills(): Promise<Fill[]> {
  const r = await pool.query<FillRow>(
    `SELECT ticker, side, qty::text, price::text, created_at
       FROM fills
      WHERE created_at > now() - ($1 || ' days')::interval
      ORDER BY created_at ASC`,
    [String(LOOKBACK_DAYS)],
  );
  return r.rows
    .filter((f) => f.side === 'buy' || f.side === 'sell')
    .map((f) => ({
      ticker: f.ticker,
      side: f.side as 'buy' | 'sell',
      qty: Number(f.qty),
      price: Number(f.price),
      at: f.created_at,
    }));
}

/** Episodes already scored, so the writer only does new work. */
async function loadRecorded(): Promise<Set<string>> {
  const r = await pool.query<{ underlying: string; closed_at: Date }>(
    `SELECT underlying, closed_at FROM signal_outcomes WHERE closed_at IS NOT NULL`,
  );
  return new Set(r.rows.map((x) => `${x.underlying}\u0000${x.closed_at.toISOString()}`));
}

/**
 * The price of the underlying when the position opened and closed, for the benchmark.
 *
 * Uses the position's own entry and exit prices as the reference. That is deliberate and
 * conservative: it asks "what if we had simply bought and held the same notional over the same
 * window" using prices we actually transacted at, rather than snapshot marks that may differ
 * from our fills and would flatter or punish the comparison arbitrarily.
 */
function benchmarkFor(p: ClosedPosition): number {
  return buyHoldBenchmark({
    entryPrice: p.entryPrice,
    exitPrice: p.exitPrice,
    notionalUsd: p.entryPrice * p.qty,
  });
}

export async function writeOutcomes(cycleId: string): Promise<void> {
  try {
    const fills = await loadFills();
    if (fills.length === 0) {
      clog('stock', cycleId, 'outcomes', { fills: 0, written: 0 });
      return;
    }

    const { closed } = pairAllFills(fills);
    const recorded = await loadRecorded();

    let written = 0;
    for (const p of closed) {
      const key = `${p.ticker}\u0000${p.closedAt.toISOString()}`;
      if (recorded.has(key)) continue;

      // Slippage is charged against us on both legs. No spread is available after the fact, so
      // the model's floor applies — deliberately pessimistic rather than flattering.
      const costed = applyCosts(
        {
          side: p.direction === 'long' ? 'buy' : 'sell',
          qty: p.qty,
          entryPrice: p.entryPrice,
          exitPrice: p.exitPrice,
        },
        DEFAULT_COST_MODEL,
      );

      const benchmark = benchmarkFor(p);

      const { failureClass, note } = diagnose({
        pnlCostedUsd: costed.pnlCostedUsd,
        side: p.direction === 'long' ? 'buy' : 'sell',
        entryPrice: p.entryPrice,
        exitPrice: p.exitPrice,
        // Fills do not carry the reason the position was closed; the exit path records that on
        // the intent. Left null rather than guessed, which keeps `noise_stopout` from firing on
        // an assumption.
        exitReason: null,
        signalInstrument: null,
        signalView: p.direction === 'long' ? 'bullish' : 'bearish',
        latencySeconds: null,
        heldDays: p.heldDays,
        statedHorizonDays: null,
      });

      await pool.query(
        `INSERT INTO signal_outcomes
           (underlying, direction, source, qty, entry_price, exit_price, our_fill_at, exit_at,
            held_days, entry_fills, exit_fills, pnl_paper_usd, pnl_costed_usd,
            slippage_bps_assumed, benchmark_buyhold_pnl_usd, failure_class, diagnosis_note,
            settled_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, now())
         ON CONFLICT DO NOTHING`,
        [
          p.ticker, p.direction,
          // Provenance is not yet threaded from decision to fill, so 'council' is recorded as the
          // only current producer of trades rather than inventing a source per row.
          'council',
          p.qty, p.entryPrice, p.exitPrice, p.openedAt, p.closedAt,
          p.heldDays, p.entryFills, p.exitFills,
          costed.pnlPaperUsd, costed.pnlCostedUsd, costed.slippageBpsAssumed,
          benchmark, failureClass, note,
        ],
      );
      written++;
    }

    clog('stock', cycleId, 'outcomes', {
      fills: fills.length, episodes: closed.length, written,
      already_scored: closed.length - written,
    });
  } catch (err) {
    // Most likely: migration 009 not applied, so cp_role cannot SELECT fills.
    cerr('stock', cycleId, 'outcomes', err);
  }
}
