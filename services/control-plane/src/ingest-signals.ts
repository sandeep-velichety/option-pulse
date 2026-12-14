#!/usr/bin/env node
/**
 * Ingest expert predictions pasted from a Discord channel.
 *
 *   npm run signals:ingest --workspace @trading-council/control-plane -- messages.txt
 *   pbpaste | npm run signals:ingest --workspace @trading-council/control-plane -- - --save
 *
 * Default is a PREVIEW: it shows what it extracted and what it would save. Add --save to write.
 * Options: --save  --author "Name" (default author for the batch)  --source discord-manual
 *
 * Runs on YOUR machine with your .env. It loads only the variables it needs (never broker keys).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseEnvSubset } from './signals.js';

const ALLOW = ['DATABASE_URL', 'PGPASSWORD', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'SIGNAL_EXTRACT_MODEL', 'WATCH_SYMBOLS'];

function loadEnv(): void {
  for (const p of [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '../../.env')]) {
    if (!fs.existsSync(p)) continue;
    for (const [k, v] of Object.entries(parseEnvSubset(fs.readFileSync(p, 'utf8'), ALLOW))) {
      if (process.env[k] === undefined) process.env[k] = v;
    }
    break;
  }
  if (process.env['ALPACA_KEY'] || process.env['ALPACA_SECRET']) {
    throw new Error('[ingest-signals] credential isolation violated — Alpaca keys must never be present here');
  }
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function readInput(): Promise<string> {
  const file = process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--author' && all[i - 1] !== '--source');
  if (!file || file === '-') {
    if (process.stdin.isTTY) throw new Error('No input. Pass a file path, or pipe text in (e.g. `pbpaste | ... -- - `).');
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }
  return fs.readFileSync(file, 'utf8');
}

async function main(): Promise<void> {
  loadEnv();
  const save = process.argv.includes('--save');
  const source = arg('--source') ?? 'discord-manual';
  const text = await readInput();
  if (!text.trim()) throw new Error('Input is empty.');

  const { extractSignals, EXTRACTOR_MODEL } = await import('./signal-extractor.js');
  const now = new Date();
  const author = arg('--author');
  const res = await extractSignals(text, { today: now, ...(author ? { defaultAuthor: author } : {}) });

  console.log(`\nRead ${text.length} chars in ${res.chunks} chunk(s). Extracted ${res.signals.length} signal(s); dropped ${res.dropped.length}. Cost $${res.costUsd.toFixed(4)}.\n`);
  for (const s of res.signals) {
    const lv = [s.strike ? `strike ${s.strike}` : '', s.expiry ? `exp ${s.expiry}` : '', s.price_target ? `target ${s.price_target}` : '', s.stop_price ? `stop ${s.stop_price}` : ''].filter(Boolean).join(', ');
    console.log(`  ${s.underlying.padEnd(6)} ${s.view.padEnd(8)} ${s.instrument.padEnd(6)} ${lv}`);
    console.log(`         by ${s.author ?? '(unknown)'} — ${s.rationale}`);
    console.log(`         quote: "${s.source_excerpt.slice(0, 110)}"`);
  }
  for (const d of res.dropped) console.log(`  DROPPED: ${d.reason}${d.excerpt ? ` — "${d.excerpt}"` : ''}`);

  const watch = (process.env['WATCH_SYMBOLS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const off = [...new Set(res.signals.map((s) => s.underlying))].filter((t) => watch.length > 0 && !watch.includes(t));
  if (off.length) {
    console.log(`\nNOTE: ${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} not in WATCH_SYMBOLS (${watch.join(',')}). The council only analyses watched tickers, so these signals will be stored but unused until you add them to WATCH_SYMBOLS on control-plane AND execution.`);
  }

  if (!save) {
    console.log('\nPREVIEW ONLY — nothing was saved. Re-run with --save to store these signals.');
    return;
  }
  const { insertSignals } = await import('./signals-db.js');
  const out = await insertSignals(res.signals, { source, model: EXTRACTOR_MODEL, now });
  console.log(`\nSaved: ${out.inserted} new, ${out.duplicates} duplicate(s) skipped, ${out.expired} already-expired dropped.`);
  const { pool } = await import('./db.js');
  await pool.end();
}

main().catch((err) => {
  console.error(`[ingest-signals] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
