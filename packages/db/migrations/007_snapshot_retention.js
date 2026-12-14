/**
 * Migration 007 — snapshot retention. Stop market data from filling the database.
 *
 * THE PROBLEM
 *
 * `market_snapshots` is written every 5 minutes: crypto 24/7 (288/day) plus stocks on weekdays
 * (~84/day), each row holding 210 daily bars per symbol as JSONB. That filled 500 MB in roughly
 * three months. Meanwhile the audit trail — decisions, intents, orders, fills, NAV — is a few
 * thousand small rows.
 *
 * THE RULE: delete unreferenced snapshots older than the retention window.
 *
 * What makes this safe is a foreign key that already exists: `decisions.snapshot_id` references
 * `market_snapshots(snapshot_id)`. Any snapshot a decision was made from therefore CANNOT be
 * deleted — the database refuses. So the rule needs no judgement about which snapshots matter:
 * the ones that matter are the ones a decision cites, and they are protected automatically.
 *
 * The consequence is the "daily snapshot" model asked for. In steady state the table holds the
 * last few days at full 5-minute resolution, plus — going further back — only the one or two
 * snapshots per day that a decision actually used. Roughly 370 rows/day becomes roughly 2.
 *
 * Why not simply write one row per day instead: `decisions.snapshot_id` is how you reconstruct
 * what the council saw at the moment it decided. Upserting a single daily row would leave every
 * decision pointing at a row whose contents had since changed, which destroys exactly the
 * auditability the column exists for. Pruning the unreferenced rows keeps the evidence and drops
 * the noise.
 *
 * Grants `DELETE ON market_snapshots` to `exec_role` only. That widens the role, so: it already
 * holds INSERT on this table and is the only writer, the foreign key stops it touching anything a
 * decision cites, and no other table's grants change. `decisions` and `fills` keep their explicit
 * REVOKE of UPDATE and DELETE from every role — the append-only audit trail is untouched.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    -- Makes the prune's "old and unreferenced" scan cheap instead of a sequential read of a
    -- table that may hold tens of thousands of bulky JSONB rows.
    CREATE INDEX IF NOT EXISTS market_snapshots_created_at ON market_snapshots (created_at);

    -- The execution service prunes after each write (see snapshot-writer.ts). DELETE only, and
    -- only on this table: the foreign key from decisions protects every snapshot that matters.
    GRANT DELETE ON market_snapshots TO exec_role;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    REVOKE DELETE ON market_snapshots FROM exec_role;
    DROP INDEX IF EXISTS market_snapshots_created_at;
  `);
};
