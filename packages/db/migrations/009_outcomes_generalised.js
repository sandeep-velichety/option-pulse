/**
 * Migration 009 — let the outcome ledger score every trade, and let control-plane read fills.
 *
 * TWO BLOCKERS FOUND WHILE WIRING THE OUTCOME WRITER
 *
 * 1. **`cp_role` cannot read `fills` or `orders`.** Migration 001 grants those to `exec_role`
 *    only. The outcome writer has to live in control-plane — `signal_outcomes` is granted to
 *    `cp_role`, and execution has no access to it — so without SELECT here it literally cannot
 *    see what it is meant to score. Granting SELECT only; the explicit REVOKE of UPDATE and
 *    DELETE on `fills` from every role stays, so the append-only audit trail is untouched.
 *
 * 2. **`signal_outcomes.signal_id` was NOT NULL**, which limits the table to signal-driven trades.
 *    Nothing links a signal to a trade yet — signals are prompt context only — so in practice the
 *    ledger could score nothing at all. Meanwhile what needs measuring is every closed position,
 *    whoever proposed it: the council, a screen setup, or an expert signal.
 *
 * So `signal_id` becomes optional and the row gains provenance for the other two sources. The
 * table keeps its name rather than being renamed: a rename would break `trader_scoreboard`, the
 * ops page and the eval package for no behavioural gain, and the per-trader view still works —
 * those rows simply have a `signal_id`.
 *
 * IDEMPOTENCY. Outcomes are derived by replaying fills into position episodes, so the same run
 * twice must not write the same episode twice. `(ticker, closed_at)` is the natural key: one
 * position per ticker can close at one instant. A unique index on it makes the writer safely
 * re-runnable, which matters because it runs every cycle.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    -- 1. The outcome writer runs in control-plane and must read what it scores.
    GRANT SELECT ON fills  TO cp_role;
    GRANT SELECT ON orders TO cp_role;
  `);

  pgm.sql(`
    DO $$
    BEGIN
      IF to_regclass('public.signal_outcomes') IS NULL THEN
        RAISE NOTICE 'signal_outcomes absent -- apply migration 005 first, then re-run this.';
        RETURN;
      END IF;

      -- 2. A trade no longer has to come from a signal.
      ALTER TABLE signal_outcomes ALTER COLUMN signal_id DROP NOT NULL;

      -- Where the trade came from, so performance can be sliced by origin. 'council' is the
      -- existing LLM path, 'screen' a deterministic setup, 'signal' an expert call, 'manual' a
      -- human intervention.
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS source TEXT;
      -- Which screen setup fired, when source = 'screen'. Lets the scoreboard report per-setup
      -- performance instead of lumping every deterministic trade together.
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS setup TEXT;
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS strategy_id TEXT;
      -- How stale the research behind this trade was. Lets research decay be MEASURED rather
      -- than guessed at with a TTL.
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS research_as_of TIMESTAMPTZ;
      -- Set when the position was averaged into: entry is then a volume-weighted average across
      -- several fills, not a single price.
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS entry_fills INTEGER;
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS exit_fills INTEGER;
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS held_days NUMERIC(10,4);
      ALTER TABLE signal_outcomes ADD COLUMN IF NOT EXISTS direction TEXT;

      BEGIN
        ALTER TABLE signal_outcomes
          ADD CONSTRAINT signal_outcomes_source_chk
          CHECK (source IS NULL OR source IN ('council', 'screen', 'signal', 'manual'));
      EXCEPTION WHEN duplicate_object THEN NULL;
      END;

      -- Idempotency: one position per ticker can close at one instant, so replaying fills twice
      -- cannot create a second row for the same episode.
      CREATE UNIQUE INDEX IF NOT EXISTS signal_outcomes_episode
        ON signal_outcomes (underlying, closed_at)
        WHERE closed_at IS NOT NULL;
    END $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    REVOKE SELECT ON fills  FROM cp_role;
    REVOKE SELECT ON orders FROM cp_role;
    DROP INDEX IF EXISTS signal_outcomes_episode;
  `);
};
