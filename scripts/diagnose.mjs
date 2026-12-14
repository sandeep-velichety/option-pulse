#!/usr/bin/env node
/**
 * Read-only production diagnosis. Answers "is it trading, and if not, why".
 *
 *   node scripts/diagnose.mjs
 *
 * Reads DATABASE_URL (cp_user) from .env or the environment. Every statement is a SELECT —
 * there is no INSERT, UPDATE, DELETE or DDL in this file, deliberately. The 2026-11-12 entry in
 * docs/DECISION_LOG.md records a "read-only" dry run that wrote two junk rows to production
 * because node-pg ignores PGOPTIONS; a script that only ever SELECTs cannot repeat that.
 *
 * What it checks, in the order that usually matters:
 *   1. which migrations have landed  (the most common cause of "the new feature does nothing")
 *   2. recent decisions by day and verdict
 *   3. trade_intents by status  (the 11-20 lesson: monitor OUTCOMES, not decision counts)
 *   4. open positions and NAV
 *   5. snapshot freshness per asset class
 *   6. the crypto deadlock check
 */

import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';

function loadEnv() {
  for (const p of [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '../.env')]) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    break;
  }
}
loadEnv();

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required (cp_user is enough — this script only reads).');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 10_000 });

async function q(label, sql, params = []) {
  try {
    const r = await pool.query(sql, params);
    console.log(`\n### ${label}`);
    if (r.rows.length === 0) { console.log('(no rows)'); return r.rows; }
    console.table(r.rows);
    return r.rows;
  } catch (e) {
    console.log(`\n### ${label}\nERROR: ${e.message}`);
    return [];
  }
}

console.log('Read-only diagnosis. No statement in this script writes.');

await q('who am I', `SELECT current_user, now() AT TIME ZONE 'America/New_York' AS et_now`);

const EXPECTED = ['post_mortems', 'expert_signals', 'signal_inbox', 'expert_roster',
                  'signal_outcomes', 'morning_briefs', 'news_items', 'daily_bars'];
const present = await q('migrations landed? (expected tables from 002-006)',
  `SELECT t.name AS table_name,
          EXISTS (SELECT 1 FROM pg_tables p WHERE p.schemaname='public' AND p.tablename=t.name) AS exists
     FROM unnest($1::text[]) AS t(name) ORDER BY 1`, [EXPECTED]);
const missing = present.filter((r) => !r.exists).map((r) => r.table_name);

await q('decisions, last 10 days',
  `SELECT date_trunc('day', created_at)::date AS day, strategy_id, verdict, count(*)
     FROM decisions WHERE created_at > now() - interval '10 days'
    GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC LIMIT 25`);

await q('most recent decisions',
  `SELECT created_at, strategy_id, verdict, ticker, left(coalesce(verdict_reason,''), 60) AS reason
     FROM decisions ORDER BY created_at DESC LIMIT 10`);

// The 2026-11-20 lesson: the council "worked" for days while 100% of its stock output failed
// downstream. Decision counts look healthy in exactly that situation; intent status does not.
await q('trade_intents by status  <- the number that actually matters',
  `SELECT status, count(*), max(created_at) AS newest,
          count(*) FILTER (WHERE expires_at > now()) AS still_live
     FROM trade_intents GROUP BY 1 ORDER BY 2 DESC`);

await q('recent intents',
  `SELECT created_at, ticker, side, status, expires_at > now() AS live
     FROM trade_intents ORDER BY created_at DESC LIMIT 10`);

const pos = await q('open positions (latest snapshot)',
  `SELECT as_of, positions FROM positions_snapshot ORDER BY as_of DESC LIMIT 1`);

await q('NAV', `SELECT as_of, nav_usd, peak_nav_usd, drawdown_fraction, halt_level
                  FROM nav_history ORDER BY as_of DESC LIMIT 3`);

// No asset_class column exists: a stock snapshot is one whose symbol keys contain no '/'.
await q('snapshot freshness by kind',
  `SELECT CASE WHEN EXISTS (
            SELECT 1 FROM jsonb_object_keys(snapshot->'symbols') AS k WHERE k LIKE '%/%'
          ) THEN 'crypto' ELSE 'stock' END AS kind,
          count(*) AS n,
          max(as_of) AS newest,
          round(extract(epoch from (now() - max(as_of)))/60) AS minutes_old
     FROM market_snapshots GROUP BY 1`);

// --- is each moving part actually producing anything? ----------------------------------------
// A green migration list says the plumbing EXISTS. These say it RUNS. The 2026-11-20 entry is the
// reason for the distinction: the council looked healthy for days while every stock intent failed
// downstream, because nobody was checking the thing at the end of the pipe.
await q('pipeline: is each part producing?', `
  SELECT 'strategies (control-plane boot)' AS part,
         count(*)::text AS n,
         CASE WHEN count(*) >= 1 THEN 'ok' ELSE 'EMPTY -> decisions cannot be journalled (FK)' END AS status
    FROM strategies
  UNION ALL
  SELECT 'daily_bars (execution, 16:30 ET + boot)', count(*)::text,
         CASE WHEN count(*) > 0 THEN 'ok' ELSE 'EMPTY -> snapshots will throw "no cached bars"' END
    FROM daily_bars
  UNION ALL
  SELECT 'market_snapshots (execution, every 5m)', count(*)::text,
         CASE WHEN max(created_at) > now() - interval '30 minutes' THEN 'ok'
              WHEN count(*) = 0 THEN 'EMPTY -> execution is not running'
              ELSE 'STALE -> newest is ' || max(created_at)::text END
    FROM market_snapshots
  UNION ALL
  SELECT 'news_items (execution, 07:40 ET)', count(*)::text,
         CASE WHEN count(*) > 0 THEN 'ok' ELSE 'empty -> brief will warn; check the news tier' END
    FROM news_items
  UNION ALL
  SELECT 'morning_briefs (control-plane-brief, 12:00 UTC)', count(*)::text,
         CASE WHEN count(*) > 0 THEN 'ok' ELSE 'empty -> service created and secrets set?' END
    FROM morning_briefs
  UNION ALL
  SELECT 'signal_outcomes (control-plane, every cycle)', count(*)::text,
         CASE WHEN count(*) > 0 THEN 'ok' ELSE 'empty -> expected until a position CLOSES' END
    FROM signal_outcomes
`);

// --- which build is actually deployed? ---------------------------------------------------------
// Inferred from observable behaviour rather than a deploy timestamp, which is both unavailable
// here and less trustworthy: a deploy can succeed and still be running an image built from an
// older commit. These fingerprints come from what the running code WRITES.
await q('deployed build, inferred from data', `
  SELECT 'execution: daily bar cache (migration 008)' AS signal,
         CASE WHEN (SELECT count(*) FROM daily_bars) > 0
              THEN 'POST-008 -- cache is populated'
              ELSE 'PRE-008 -- daily_bars empty while snapshots exist means the old fetch path' END AS build
  UNION ALL
  -- The clearest fingerprint: the post-008 writer trims bars_1d to SNAPSHOT_BAR_TAIL (30). An
  -- older build embeds up to 210. Reading the length of the newest snapshot's first symbol says
  -- which writer produced it, with no reference to any deploy record.
  SELECT 'execution: snapshot bar tail',
         COALESCE((
           SELECT CASE WHEN n <= 30 THEN 'POST-008 -- ' || n || ' bars embedded (trimmed)'
                       ELSE 'PRE-008 -- ' || n || ' bars embedded (untrimmed)' END
             FROM (
               SELECT jsonb_array_length(
                        (snapshot->'symbols'->(
                           SELECT k FROM jsonb_object_keys(snapshot->'symbols') AS k LIMIT 1
                        )->'bars_1d')) AS n
                 FROM market_snapshots ORDER BY as_of DESC LIMIT 1
             ) x
         ), 'unknown -- no snapshot with bars')
  UNION ALL
  SELECT 'control-plane: outcome writer (migration 009)',
         CASE WHEN has_table_privilege('cp_role','public.fills','SELECT')
              THEN 'migration applied -- writer can read fills'
              ELSE 'migration 009 MISSING -- writer cannot read fills' END
  UNION ALL
  SELECT 'control-plane-brief: service exists',
         CASE WHEN (SELECT count(*) FROM morning_briefs) > 0
              THEN 'yes -- briefs are being written'
              ELSE 'no brief yet -- service created, secrets set, and 12:00 UTC passed?' END
`);

await q('daily_bars coverage per symbol', `
  SELECT symbol, count(*) AS bars, min(bar_date) AS oldest, max(bar_date) AS newest
    FROM daily_bars GROUP BY symbol ORDER BY symbol`);

await q('scored outcomes, most recent', `
  SELECT underlying, direction, qty, entry_price, exit_price,
         pnl_paper_usd, pnl_costed_usd, benchmark_buyhold_pnl_usd, failure_class
    FROM signal_outcomes WHERE exit_at IS NOT NULL
   ORDER BY exit_at DESC LIMIT 10`);

await q('spend, last 5 days',
  `SELECT date_trunc('day', created_at)::date AS day, count(*) AS llm_calls,
          round(sum(cost_usd)::numeric, 3) AS usd
     FROM agent_runs WHERE created_at > now() - interval '5 days' GROUP BY 1 ORDER BY 1 DESC`);

// ---- interpretation -------------------------------------------------------------------------

console.log('\n=== Interpretation ===');

if (missing.length > 0) {
  console.log(`MIGRATIONS MISSING: ${missing.join(', ')}`);
  console.log('  -> apply packages/db/manual/apply_00*.sql as the postgres super-user, in order.');
  console.log('     Until then the brief, signals, news and outcome ledger are all dormant.');
} else {
  console.log('All expected tables from migrations 002-006 are present.');
}

// The deadlock: a held crypto position can never be sold while CRYPTO_EXIT_DRY_RUN is true, and
// `no_open_position` then rejects every new decision for that ticker, forever.
try {
  const raw = pos[0]?.positions;
  const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const crypto = Array.isArray(arr) ? arr.filter((p) => String(p.ticker ?? '').includes('/')) : [];
  if (crypto.length > 0) {
    console.log(`\nCRYPTO DEADLOCK CHECK: holding ${crypto.map((p) => p.ticker).join(', ')}.`);
    console.log('  If CRYPTO_EXIT_DRY_RUN is not literally "false" on control-plane-crypto, these');
    console.log('  can never be sold, and no_open_position will reject every new crypto decision');
    console.log('  indefinitely. That is the freeze described in the 2026-12-05 log entry.');
  } else {
    console.log('\nCRYPTO DEADLOCK CHECK: no crypto positions held — the sleeve is not blocked.');
  }
} catch {
  console.log('\nCRYPTO DEADLOCK CHECK: could not parse the positions snapshot.');
}

console.log('\nReminder: judge the pipeline on trade_intents status, not on decision counts.');
console.log('A healthy decision count with every intent `failed` is the 2026-11-20 failure mode.');

await pool.end();
