/** Migration 013 — the morning screen's picks: one row per symbol per day, with the setups that fired. */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
CREATE TABLE IF NOT EXISTS screen_candidates (
  screen_date  DATE          NOT NULL,
  symbol       TEXT          NOT NULL,
  rank         INTEGER       NOT NULL,
  setups       TEXT[]        NOT NULL,
  trigger      JSONB         NOT NULL DEFAULT '{}'::jsonb,
  last_close   NUMERIC(20,8),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (screen_date, symbol)
);

GRANT SELECT, INSERT, DELETE ON screen_candidates TO exec_role;
GRANT SELECT ON screen_candidates TO cp_role, ops_role;
ALTER TABLE screen_candidates DISABLE ROW LEVEL SECURITY;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql('DROP TABLE IF EXISTS screen_candidates;');
};
