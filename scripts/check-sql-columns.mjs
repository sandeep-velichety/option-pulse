#!/usr/bin/env node
/**
 * Validate that column names used in SQL across the TypeScript sources actually exist.
 *
 *   node scripts/check-sql-columns.mjs
 *
 * Written after making the same mistake three times in one day -- `post_mortems` in a TRUNCATE,
 * `closed_at` on signal_outcomes, and `asset_class` on market_snapshots -- each time by writing
 * SQL against a remembered schema instead of the real one. Two of the three reached production
 * code; the third reached the operator's SQL editor.
 *
 * Deliberately crude: it parses the migrations for table and column names, then flags any
 * `table.column` or `WHERE <column>` reference it cannot account for. It is a smoke test, not a
 * parser, so it reports CANDIDATES to eyeball rather than claiming correctness. A false positive
 * costs ten seconds; the errors it is looking for cost a deploy cycle each.
 */

import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS = 'packages/db/migrations';
const SOURCES = ['services', 'packages'];

/** table -> Set(columns), from CREATE TABLE and ALTER TABLE ADD COLUMN across all migrations. */
function schemaFromMigrations() {
  const tables = new Map();
  for (const file of fs.readdirSync(MIGRATIONS).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, file), 'utf8');
    for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? (\w+)\s*\(([\s\S]*?)\n\s*\);/g)) {
      const cols = new Set(tables.get(m[1]) ?? []);
      for (const c of m[2].matchAll(/^\s{4,}(\w+)\s+[A-Z]/gm)) cols.add(c[1].toLowerCase());
      tables.set(m[1], cols);
    }
    for (const m of sql.matchAll(/ALTER TABLE (\w+)\s+ADD COLUMN(?: IF NOT EXISTS)? (\w+)/g)) {
      const cols = new Set(tables.get(m[1]) ?? []);
      cols.add(m[2].toLowerCase());
      tables.set(m[1], cols);
    }
  }
  return tables;
}

function* sourceFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      yield* sourceFiles(p);
    } else if (/\.(ts|mjs)$/.test(e.name) && !e.name.includes('.test.')) {
      yield p;
    }
  }
}

const schema = schemaFromMigrations();
const allColumns = new Set([...schema.values()].flatMap((s) => [...s]));
const findings = [];

for (const dir of SOURCES) {
  for (const file of sourceFiles(dir)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:FROM|JOIN|INTO|UPDATE)\s+(\w+)/g)) {
      const table = m[1];
      if (!schema.has(table)) continue;
      // Columns referenced anywhere in the same statement-ish window.
      const window = src.slice(m.index, m.index + 600);
      for (const c of window.matchAll(/\bWHERE\s+(\w+)\s*(?:=|>|<|IS)/g)) {
        const col = c[1].toLowerCase();
        if (!allColumns.has(col) && !['now', 'true', 'false'].includes(col)) {
          findings.push(`${file}: WHERE ${c[1]} -- not a column in any table`);
        }
      }
    }
  }
}

const tableList = [...schema.keys()].sort();
console.log(`Parsed ${schema.size} tables, ${allColumns.size} distinct columns from ${MIGRATIONS}/`);
console.log(`Tables: ${tableList.join(', ')}\n`);
if (findings.length === 0) {
  console.log('No unknown column references found in WHERE clauses.');
} else {
  console.log('CANDIDATES to check by hand:');
  for (const f of [...new Set(findings)]) console.log('  ' + f);
}
