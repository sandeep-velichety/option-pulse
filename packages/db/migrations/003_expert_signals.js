/**
 * Migration 003 — expert_signals.
 *
 * Third-party predictions (mostly options trades from a Discord channel) reduced to a view on the
 * UNDERLYING stock. Written by the control-plane's ingest CLI; read by the council as unverified
 * context. source_excerpt keeps the verbatim quote for audit. Append-only for the app roles
 * (no UPDATE/DELETE granted).
 *
 *   cp_role  — INSERT + SELECT     ops_role — SELECT     exec_role — no access
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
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
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS expert_signals;`);
};
