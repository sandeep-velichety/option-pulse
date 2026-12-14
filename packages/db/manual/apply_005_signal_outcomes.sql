-- Migration 005 (signal_outcomes) as plain SQL, for the Supabase SQL editor. Safe to re-run.
-- Run as the postgres super-user. (This database has no pgmigrations table, so do not use `npm run migrate`.)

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
  
