#!/usr/bin/env node
/**
 * Export the trading audit trail before a destructive reset.
 *
 *   node scripts/export-history.mjs            # writes to ./db-exports/
 *   node scripts/export-history.mjs --out DIR
 *
 * RUN THIS BEFORE `reset_all.sql`. Once the tables are truncated the history is gone, and the
 * evaluation layer has nothing to measure. This turns the rows into something durable: a JSON
 * dump small enough to commit, plus a Markdown summary a human can read in a year.
 *
 * Deliberately EXCLUDES `market_snapshots.snapshot` and `agent_runs.raw_output` — the two bulk
 * columns that caused the size problem in the first place. Snapshot JSONB is a copy of market
 * data that Alpaca will serve again for free; the decisions made FROM it are what cannot be
 * recovered.
 *
 * Read-only: every statement here is a SELECT. Needs DATABASE_URL (cp_user is enough).
 */

import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';

function loadEnv() {
  const p = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv();

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is required (cp_user is enough — this only reads).'); process.exit(1); }

const outArg = process.argv.indexOf('--out');
const outDir = outArg >= 0 ? process.argv[outArg + 1] : 'db-exports';
fs.mkdirSync(outDir, { recursive: true });

const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 15_000 });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

/** Tables worth preserving, with the bulk columns left out on purpose. */
const EXPORTS = [
  ['decisions', `SELECT decision_id, created_at, strategy_id, sleeve_id, asset_class, ticker,
                        verdict, verdict_reason, snapshot_id
                   FROM decisions ORDER BY created_at`],
  ['trade_intents', `SELECT intent_id, decision_id, created_at, ticker, side, qty, notional_usd,
                            order_type, limit_price, status, expires_at, bracket
                       FROM trade_intents ORDER BY created_at`],
  ['orders', `SELECT order_id, intent_id, created_at, ticker, side, qty, order_type, alpaca_status
                FROM orders ORDER BY created_at`],
  ['fills', `SELECT fill_id, order_id, created_at, ticker, side, qty, price
               FROM fills ORDER BY created_at`],
  ['nav_history', `SELECT * FROM nav_history ORDER BY as_of`],
  ['positions_snapshot', `SELECT * FROM positions_snapshot ORDER BY as_of`],
  // raw_output excluded: it is bulk text, and the cost/latency columns are what matter later.
  ['agent_runs', `SELECT run_id, created_at, agent_role, model, input_tokens, output_tokens,
                         cost_usd, latency_ms, decision_id
                    FROM agent_runs ORDER BY created_at`],
  ['strategies', `SELECT * FROM strategies`],
  // Best-effort: these only exist if migrations 002-006 landed.
  ['post_mortems', `SELECT * FROM post_mortems ORDER BY created_at`],
  ['expert_signals', `SELECT * FROM expert_signals ORDER BY ingested_at`],
  ['expert_roster', `SELECT * FROM expert_roster`],
  ['signal_outcomes', `SELECT * FROM signal_outcomes ORDER BY created_at`],
];

const data = {};
const counts = {};
for (const [name, sql] of EXPORTS) {
  try {
    const r = await pool.query(sql);
    data[name] = r.rows;
    counts[name] = r.rows.length;
    console.log(`  ${name}: ${r.rows.length} row(s)`);
  } catch (e) {
    counts[name] = `absent (${e.message.split('\n')[0]})`;
    console.log(`  ${name}: skipped — ${e.message.split('\n')[0]}`);
  }
}

const jsonPath = path.join(outDir, `history-${stamp}.json`);
fs.writeFileSync(jsonPath, JSON.stringify({ exported_at: new Date().toISOString(), counts, data }, null, 2));

// ---- Markdown summary: the part that still makes sense in a year ----------------------------

const n = (v) => (typeof v === 'number' ? v : 0);
const dec = data.decisions ?? [];
const intents = data.trade_intents ?? [];
const fills = data.fills ?? [];
const nav = data.nav_history ?? [];

const byVerdict = {};
for (const d of dec) byVerdict[d.verdict] = (byVerdict[d.verdict] ?? 0) + 1;
const byStatus = {};
for (const i of intents) byStatus[i.status] = (byStatus[i.status] ?? 0) + 1;
const totalSpend = (data.agent_runs ?? []).reduce((s, r) => s + parseFloat(r.cost_usd ?? 0), 0);

const first = dec[0]?.created_at ?? null;
const last = dec[dec.length - 1]?.created_at ?? null;
const navFirst = nav[0];
const navLast = nav[nav.length - 1];

const md = `# Trading history — exported ${new Date().toISOString()}

Snapshot taken immediately before a destructive database reset. The full row-level dump is in
\`${path.basename(jsonPath)}\`; this file is the part meant to still be readable later.

## Period

- First decision: ${first ?? '(none)'}
- Last decision:  ${last ?? '(none)'}

## Decisions by verdict

${Object.entries(byVerdict).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '- (none)'}

Total: **${dec.length}**

## Trade intents by status

${Object.entries(byStatus).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '- (none)'}

Total: **${intents.length}** · orders recorded: **${(data.orders ?? []).length}** · fills: **${fills.length}**

> The ratio that matters is intents *submitted* versus *failed*. A healthy decision count with
> every intent failed is the 2026-11-20 failure mode, where the council looked fine for days while
> 100% of its stock output was rejected at the broker.

## NAV

- First recorded: ${navFirst ? `${navFirst.as_of} — $${navFirst.nav_usd}` : '(none)'}
- Last recorded:  ${navLast ? `${navLast.as_of} — $${navLast.nav_usd}` : '(none)'}
- Observations: ${nav.length}

## LLM spend

- Total across all recorded runs: **$${totalSpend.toFixed(2)}** over ${(data.agent_runs ?? []).length} calls

## Row counts at export

${Object.entries(counts).map(([k, v]) => `- ${k}: ${v}`).join('\n')}

## What is NOT in this export, and why

- \`market_snapshots.snapshot\` — bulk JSONB, 210 daily bars per symbol written every 5 minutes.
  This is what filled the database. It is a copy of market data Alpaca will serve again for free;
  the decisions made from it are the part that cannot be recovered, and those are above.
- \`agent_runs.raw_output\` — bulk prompt/response text, useful only while debugging a recent cycle.
  Token counts, cost and latency are retained.
`;

const mdPath = path.join(outDir, `history-${stamp}.md`);
fs.writeFileSync(mdPath, md);

console.log(`\nWrote:\n  ${jsonPath}\n  ${mdPath}`);
console.log('\nCommit these before running reset_all.sql. Once truncated, the rows are gone.');

await pool.end();
