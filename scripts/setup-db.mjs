#!/usr/bin/env node
/**
 * One-shot Supabase provisioning script.
 *
 * Usage:
 *   DATABASE_URL="postgresql://postgres.[ref]:[pass]@..." \
 *   CP_PASSWORD="..." \
 *   EXEC_PASSWORD="..." \
 *   OPS_PASSWORD="..." \
 *   node scripts/setup-db.mjs
 *
 * What it does:
 *   1. Runs migration 001 (all tables, indexes, views, roles, grants)
 *   2. Creates login users cp_user, exec_user, ops_user
 *   3. Grants the corresponding roles to each user
 *   4. Prints the three service DATABASE_URLs
 */

import { execSync } from 'child_process';
import pg from 'pg';

const { DATABASE_URL, CP_PASSWORD, EXEC_PASSWORD, OPS_PASSWORD } = process.env;

if (!DATABASE_URL)    throw new Error('DATABASE_URL is required');
if (!CP_PASSWORD)     throw new Error('CP_PASSWORD is required');
if (!EXEC_PASSWORD)   throw new Error('EXEC_PASSWORD is required');
if (!OPS_PASSWORD)    throw new Error('OPS_PASSWORD is required');

// ── 1. Run migration ──────────────────────────────────────────────────────────
console.log('\n[1/3] Running migration 001...');
execSync(
  'npm run migrate --workspace packages/db',
  { env: { ...process.env, DATABASE_URL }, stdio: 'inherit' }
);
console.log('Migration complete.');

// ── 2 & 3. Create login users + grant roles ───────────────────────────────────
console.log('\n[2/3] Creating login users and granting roles...');

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();

// Helper: create user only if it doesn't exist
async function createUser(name, password) {
  const exists = await client.query(
    `SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1`, [name]
  );
  if (exists.rowCount > 0) {
    console.log(`  ${name}: already exists, skipping CREATE`);
    // Still reset password in case it changed
    await client.query(`ALTER USER ${name} WITH PASSWORD $1`, [password]);
  } else {
    await client.query(
      `CREATE USER ${name} WITH LOGIN PASSWORD $1`, [password]
    );
    console.log(`  ${name}: created`);
  }
  await client.query(`GRANT ${name.replace('_user', '_role')} TO ${name}`);
  console.log(`  ${name}: role granted`);
}

await createUser('cp_user',   CP_PASSWORD);
await createUser('exec_user', EXEC_PASSWORD);
await createUser('ops_user',  OPS_PASSWORD);

await client.end();

// ── 4. Print service connection strings ───────────────────────────────────────
console.log('\n[3/3] Done. Add these to your .env / Render service env vars:\n');

// Parse the superuser URL to build per-user URLs
const url = new URL(DATABASE_URL);
const host = url.host;
const dbname = url.pathname;

console.log(`# control-plane`);
console.log(`DATABASE_URL=postgresql://cp_user:${CP_PASSWORD}@${host}${dbname}`);
console.log();
console.log(`# execution`);
console.log(`EXEC_DATABASE_URL=postgresql://exec_user:${EXEC_PASSWORD}@${host}${dbname}`);
console.log();
console.log(`# ops-web`);
console.log(`OPS_DATABASE_URL=postgresql://ops_user:${OPS_PASSWORD}@${host}${dbname}`);
console.log();
console.log('Rotate the superuser password once you have saved the above.');
