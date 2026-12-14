-- Migration 006 (morning_briefs) as plain SQL, for the Supabase SQL editor. Safe to re-run.
-- Run as the postgres super-user. (This database has no pgmigrations table, so do not use `npm run migrate`.)

    CREATE TABLE IF NOT EXISTS morning_briefs (
      brief_date       DATE          PRIMARY KEY,
      generated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),

      -- Regime readings, full objects: label, score, multiplier, and every input's contribution
      -- and note. Kept whole so a reading is explainable without recomputation.
      macro_regime     JSONB,
      geo_regime       JSONB,
      -- The MINIMUM of the two multipliers, not the average: either regime may stand the system
      -- down, because a risk filter should be easy to trip and hard to satisfy.
      size_multiplier  NUMERIC(4,3)  NOT NULL,

      market           JSONB         NOT NULL DEFAULT '[]'::jsonb,
      headlines        JSONB         NOT NULL DEFAULT '[]'::jsonb,
      positions        JSONB         NOT NULL DEFAULT '[]'::jsonb,
      exposures        JSONB         NOT NULL DEFAULT '[]'::jsonb,

      -- Data gaps present when the brief was written. Never empty just because nobody looked:
      -- a thin brief must declare itself thin rather than appear complete.
      warnings         JSONB         NOT NULL DEFAULT '[]'::jsonb,

      -- Prose written over the facts above. NULL when generation was skipped or failed — the
      -- brief is still valid and renderable without it, since every fact is in the columns.
      narrative        TEXT,
      narrative_model  TEXT,
      cost_usd         NUMERIC(10,6)
    );

    CREATE INDEX IF NOT EXISTS morning_briefs_recent ON morning_briefs (generated_at DESC);

    -- News, fetched by EXECUTION and read by control-plane.
    --
    -- This split is forced by the hard invariant, not by preference: control-plane throws on
    -- startup if ALPACA_KEY is present, so it cannot call Alpaca's news API itself. News
    -- therefore travels the same route as market snapshots -- execution writes, control-plane
    -- reads, and the two never talk over HTTP.
    CREATE TABLE IF NOT EXISTS news_items (
      news_id      BIGINT        PRIMARY KEY,   -- Alpaca's own id; dedupes re-fetches
      headline     TEXT          NOT NULL,
      summary      TEXT,
      source       TEXT          NOT NULL,
      author       TEXT,
      url          TEXT,
      symbols      TEXT[]        NOT NULL DEFAULT '{}',
      created_at   TIMESTAMPTZ   NOT NULL,
      fetched_at   TIMESTAMPTZ   NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS news_items_recent ON news_items (created_at DESC);
    CREATE INDEX IF NOT EXISTS news_items_symbols ON news_items USING GIN (symbols);

    GRANT INSERT, SELECT ON news_items TO exec_role;
    GRANT SELECT          ON news_items TO cp_role;
    GRANT SELECT          ON news_items TO ops_role;

    GRANT INSERT, SELECT, UPDATE ON morning_briefs TO cp_role;
    GRANT SELECT                 ON morning_briefs TO ops_role;
  
