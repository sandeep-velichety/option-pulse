/**
 * Migration 011 — record WHAT a decision predicted, so a refusal can be scored.
 *
 * `decisions` stores the verdict (`approve`/`reject`/`abstain`/`gate_rejected`), a reason, and the
 * gate's own output. For an approval the thesis survives in `trade_intents` — side, quantity,
 * bracket. **For a reject or an abstain nothing survives at all**: no direction, no horizon, no
 * reference price. So the larger half of the council's behaviour has never been measurable. There
 * is no way to ask "was refusing that trade right?", because nothing records what was refused.
 *
 * That is the question `packages/eval/counterfactual.ts` answers, and it needs four facts stored
 * at decision time for EVERY verdict:
 *
 *   thesis_side        buy or sell — without a direction there is nothing to validate
 *   thesis_ref_price   the price when the call was made
 *   thesis_horizon_days  how long the thesis was given to play out
 *   thesis_target / thesis_stop  the proposed levels, when the council got that far
 *
 * `thesis_ref_price` is DENORMALISED rather than read back through `snapshot_id`, deliberately:
 * `market_snapshots` is pruned on a retention schedule (migration 007), so the reference price
 * would vanish exactly for the older decisions whose outcomes are finally knowable. A review
 * system that loses its oldest evidence first is worse than useless — it would silently bias every
 * aggregate toward recent, unresolved calls.
 *
 * All columns are NULLABLE. Decisions already in the table predate this and cannot be
 * reconstructed; the counterfactual scorer reports them as `unresolvable` and excludes them from
 * every rate rather than guessing a direction and scoring it.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE decisions
      ADD COLUMN IF NOT EXISTS thesis_side          TEXT,
      ADD COLUMN IF NOT EXISTS thesis_ref_price     NUMERIC(20, 8),
      ADD COLUMN IF NOT EXISTS thesis_horizon_days  INTEGER,
      ADD COLUMN IF NOT EXISTS thesis_target        NUMERIC(20, 8),
      ADD COLUMN IF NOT EXISTS thesis_stop          NUMERIC(20, 8);

    ALTER TABLE decisions
      ADD CONSTRAINT decisions_thesis_side_check
      CHECK (thesis_side IS NULL OR thesis_side IN ('buy', 'sell'));
  `);

  pgm.sql(`
    -- The resolved counterfactual. One row per decision, written once its horizon has elapsed.
    CREATE TABLE IF NOT EXISTS decision_reviews (
      decision_id     UUID        PRIMARY KEY REFERENCES decisions(decision_id) ON DELETE CASCADE,
      resolved_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      -- The last bar date included in the path, so a review can be reproduced exactly.
      horizon_end     DATE        NOT NULL,
      bars_used       INTEGER     NOT NULL,
      -- 'target_first' | 'stop_first' | 'horizon_close' | 'no_path' | 'no_side'
      resolution      TEXT        NOT NULL,
      thesis_correct  BOOLEAN,
      net_return      NUMERIC(12, 6),
      max_favourable  NUMERIC(12, 6),
      max_adverse     NUMERIC(12, 6),
      -- The 2x2: true_positive | false_positive | true_negative | false_negative | unresolvable
      gate_call       TEXT        NOT NULL,
      verdict         TEXT        NOT NULL
    );

    CREATE INDEX IF NOT EXISTS decision_reviews_call ON decision_reviews (gate_call, resolved_at DESC);
    CREATE INDEX IF NOT EXISTS decision_reviews_resolved ON decision_reviews (resolved_at DESC);
  `);

  pgm.sql(`
    -- control-plane writes reviews and reads decisions; ops-web only reads.
    GRANT SELECT, INSERT, UPDATE ON decision_reviews TO cp_role;
    GRANT SELECT ON decision_reviews TO ops_role;
  `);

  pgm.sql(`
    -- Migration 010's lesson: a GRANT is necessary but NOT sufficient on Supabase. RLS is enabled
    -- by default on tables created in public, and with RLS on and no policy every row is denied
    -- however many privileges the role holds. Every table added after 001 needs this line, and
    -- forgetting it is a silent insert failure, not an error at migration time.
    ALTER TABLE decision_reviews DISABLE ROW LEVEL SECURITY;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS decision_reviews;
    ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_thesis_side_check;
    ALTER TABLE decisions
      DROP COLUMN IF EXISTS thesis_side,
      DROP COLUMN IF EXISTS thesis_ref_price,
      DROP COLUMN IF EXISTS thesis_horizon_days,
      DROP COLUMN IF EXISTS thesis_target,
      DROP COLUMN IF EXISTS thesis_stop;
  `);
};
