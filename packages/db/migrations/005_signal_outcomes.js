/**
 * Migration 005 — signal_outcomes: the evaluation ledger.
 *
 * One row per expert signal, whether or not we traded it. This is the table that answers
 * "does this trader have an edge" and "why did that trade lose" — the two questions the
 * system has never been able to answer about itself.
 *
 * Three design decisions worth knowing before you query it:
 *
 * 1. EVERY signal gets a row, including ones we never traded. A table of only our trades is
 *    survivorship-biased: if the risk gate rejects every signal from a trader whose calls are
 *    too large for our NAV cap, their hit rate silently never gets measured. `no_trade_reason`
 *    records why we sat out.
 *
 * 2. TWO P&L columns. `pnl_paper_usd` is what Alpaca's paper account reported; paper fills sit
 *    near the quote with no slippage and no queue position, so it is optimistic by construction.
 *    `pnl_costed_usd` applies a slippage model (see packages/eval). Judge on the costed figure.
 *    The gap between them is itself a finding — it is the difference that turned published LLM
 *    trading results from "beats the market" into "loses to buy-and-hold".
 *
 * 3. TWO BENCHMARKS per row. A trade that made 1.5% while the stock rose 2% has negative edge.
 *    Without `benchmark_buyhold_pnl_usd` you cannot separate signal skill from market drift, and
 *    `benchmark_placebo_pnl_usd` (same entries, random direction) catches the case where the
 *    entries, not the direction calls, are doing the work.
 *
 *   cp_role — INSERT + SELECT + UPDATE     ops_role — SELECT     exec_role, inbox_role — no access
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS signal_outcomes (
      outcome_id       UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
      signal_id        UUID         NOT NULL UNIQUE,

      -- Denormalised from expert_signals so per-trader rollups need no join and survive
      -- a roster change. Provenance comes from the captured message, not the model.
      channel_id       TEXT,
      channel_name     TEXT,
      author           TEXT,
      underlying       TEXT         NOT NULL,
      signal_kind      TEXT,
      signal_view      TEXT,
      -- Kept so translation failures can be sliced out: the experts trade options, we trade
      -- shares, and a put spread or a straddle is not a directional call.
      signal_instrument TEXT,
      signal_strike    NUMERIC(18,4),
      signal_expiry    DATE,
      signal_posted_at TIMESTAMPTZ,
      horizon_days     INTEGER,

      -- Our side. intent_id is NULL when we did not trade; then no_trade_reason says why.
      intent_id        UUID,
      no_trade_reason  TEXT,
      side             TEXT         CHECK (side IN ('buy', 'sell')),
      qty              NUMERIC(18,8),
      entry_price      NUMERIC(18,4),
      our_fill_at      TIMESTAMPTZ,
      exit_price       NUMERIC(18,4),
      exit_at          TIMESTAMPTZ,
      exit_reason      TEXT,

      -- Signal -> fill latency. Gives a decay curve: how much of the move is already gone by
      -- the time we are in. Directly actionable, unlike most of what gets logged.
      latency_seconds  INTEGER,

      pnl_paper_usd         NUMERIC(18,4),
      pnl_costed_usd        NUMERIC(18,4),
      slippage_bps_assumed  NUMERIC(10,4),
      benchmark_buyhold_pnl_usd NUMERIC(18,4),
      benchmark_placebo_pnl_usd NUMERIC(18,4),

      -- Diagnosis. Each class implies a DIFFERENT fix, which is the whole point of having more
      -- than win/lose: de-weight the trader, stop translating their vol plays, cut latency,
      -- widen stops, match their horizon, or fix a bug.
      failure_class    TEXT CHECK (failure_class IN (
                         'win',
                         'signal_wrong',
                         'translation_failure',
                         'late_entry',
                         'noise_stopout',
                         'horizon_mismatch',
                         'execution_bug',
                         'unknown'
                       )),
      diagnosis_note   TEXT,

      created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
      settled_at       TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS signal_outcomes_by_author
      ON signal_outcomes (author, settled_at DESC) WHERE settled_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS signal_outcomes_open
      ON signal_outcomes (created_at) WHERE settled_at IS NULL;
    CREATE INDEX IF NOT EXISTS signal_outcomes_by_channel
      ON signal_outcomes (channel_id, settled_at DESC);

    GRANT INSERT, SELECT, UPDATE ON signal_outcomes TO cp_role;
    GRANT SELECT                 ON signal_outcomes TO ops_role;
  `);

  // Per-trader scoreboard. Deliberately returns raw counts and sums, NOT a verdict: the
  // "is this an edge or is it noise" judgement needs a confidence interval and a minimum
  // sample size, and that lives in packages/eval where it is unit-tested. A SQL view that
  // printed a bare hit rate would get acted on after eight lucky trades.
  pgm.sql(`
    CREATE OR REPLACE VIEW trader_scoreboard AS
    SELECT
      author,
      channel_name,
      count(*)                                            AS settled_signals,
      count(*) FILTER (WHERE intent_id IS NOT NULL)       AS traded,
      count(*) FILTER (WHERE pnl_costed_usd > 0)          AS wins_costed,
      round(sum(pnl_costed_usd)::numeric, 2)              AS total_pnl_costed,
      round(sum(pnl_paper_usd)::numeric, 2)               AS total_pnl_paper,
      round(sum(benchmark_buyhold_pnl_usd)::numeric, 2)   AS total_benchmark_buyhold,
      round(avg(latency_seconds)::numeric, 0)             AS avg_latency_seconds,
      count(*) FILTER (WHERE failure_class = 'translation_failure') AS translation_failures,
      count(*) FILTER (WHERE failure_class = 'late_entry')          AS late_entries,
      min(settled_at)                                     AS first_settled,
      max(settled_at)                                     AS last_settled
    FROM signal_outcomes
    WHERE settled_at IS NOT NULL
    GROUP BY author, channel_name;

    GRANT SELECT ON trader_scoreboard TO cp_role;
    GRANT SELECT ON trader_scoreboard TO ops_role;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP VIEW  IF EXISTS trader_scoreboard;
    DROP TABLE IF EXISTS signal_outcomes;
  `);
};
