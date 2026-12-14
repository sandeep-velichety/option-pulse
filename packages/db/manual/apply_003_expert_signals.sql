-- Migration 003 (expert_signals) as plain SQL, for the Supabase SQL editor. Safe to re-run.
-- Run as the postgres super-user. (This database has no pgmigrations table, so do not use `npm run migrate`.)
    CREATE TABLE IF NOT EXISTS expert_signals (
      signal_id         UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      source            TEXT          NOT NULL,
      raw_hash          TEXT          NOT NULL UNIQUE,
      author            TEXT,
      posted_at         TIMESTAMPTZ,
      ingested_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
      underlying        TEXT          NOT NULL,
      view              TEXT          NOT NULL CHECK (view IN ('bullish', 'bearish', 'neutral')),
      instrument        TEXT          NOT NULL CHECK (instrument IN ('stock', 'call', 'put', 'spread', 'other')),
      strike            NUMERIC(18,4),
      expiry            DATE,
      entry_price       NUMERIC(18,4),
      price_target      NUMERIC(18,4),
      stop_price        NUMERIC(18,4),
      horizon_days      INTEGER,
      expert_conviction TEXT          CHECK (expert_conviction IN ('low', 'medium', 'high')),
      rationale         TEXT,
      source_excerpt    TEXT          NOT NULL,
      expires_at        TIMESTAMPTZ   NOT NULL,
      extractor_model   TEXT
    );
    CREATE INDEX IF NOT EXISTS expert_signals_active ON expert_signals (underlying, expires_at DESC);
    GRANT INSERT, SELECT ON expert_signals TO cp_role;
    GRANT SELECT         ON expert_signals TO ops_role;
  

-- Verify: both should be true.
SELECT has_table_privilege('cp_role',  'public.expert_signals', 'INSERT') AS cp_can_insert,
       has_table_privilege('ops_role', 'public.expert_signals', 'SELECT') AS ops_can_read;
