-- Migration 009 (outcome ledger generalised + cp_role can read fills) as plain SQL.
-- Run as the postgres super-user. Safe to re-run.
--
-- Prerequisite: migration 005 (signal_outcomes). The DO block below reports and returns if it
-- is missing, so running this first is harmless -- just re-run after 005.

    -- 1. The outcome writer runs in control-plane and must read what it scores.
    GRANT SELECT ON fills  TO cp_role;
    GRANT SELECT ON orders TO cp_role;
  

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
  
