/**
 * Migration 014 — record fills from orders without a trade intent, and keep order status current.
 *
 * Broker-side bracket legs and short stops fill without ever passing through trade_intents, and
 * orders.intent_id was NOT NULL, so their fills were dropped: no outcome scoring for any bracket
 * exit or stop. Nullable columns keep the foreign keys for council orders.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
-- Fills from orders the council did not place (short stops, bracket stop/target legs, manual)
-- get an orders row with no trade intent, so the fill can be stored and scored.
ALTER TABLE orders ALTER COLUMN intent_id DROP NOT NULL;
ALTER TABLE orders ALTER COLUMN client_order_id DROP NOT NULL;

-- execution keeps the broker status current (it stayed 'pending_new' forever).
GRANT UPDATE (alpaca_status) ON orders TO exec_role;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    REVOKE UPDATE (alpaca_status) ON orders FROM exec_role;
    DELETE FROM fills WHERE order_id IN (SELECT order_id FROM orders WHERE intent_id IS NULL);
    DELETE FROM orders WHERE intent_id IS NULL;
    ALTER TABLE orders ALTER COLUMN intent_id SET NOT NULL;
    ALTER TABLE orders ALTER COLUMN client_order_id SET NOT NULL;
  `);
};
