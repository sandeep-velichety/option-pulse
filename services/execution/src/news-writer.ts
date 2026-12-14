import { alpaca } from './alpaca.js';
import { pool } from './db.js';

/**
 * Fetch recent news from Alpaca and write it to `news_items`.
 *
 * This lives in EXECUTION, not control-plane, and that placement is forced rather than chosen:
 * control-plane throws on startup if `ALPACA_KEY` is present, so it cannot call this API at all.
 * News therefore travels the same route as market snapshots — execution writes rows, control-plane
 * reads them, and the two never speak over HTTP. Moving this file into control-plane would trip
 * the credential guard, which is the guard working as intended.
 *
 * Never throws: the morning brief is a nice-to-have and must never be able to take down the
 * claim loop or the snapshot writer running in the same process.
 */

/**
 * How far back to look. The fetch runs at 06:00 ET, so 20 hours reaches back to 10:00 ET the
 * previous day — covering the whole prior session, the after-hours tape and the overnight move,
 * which is what "what happened in the world" means for a pre-market brief.
 */
export const NEWS_LOOKBACK_HOURS = 20;

/** Alpaca caps page size; this is plenty for one brief and keeps the call cheap. */
export const NEWS_LIMIT = 50;

export async function writeNews(): Promise<void> {
  const start = new Date(Date.now() - NEWS_LOOKBACK_HOURS * 3600_000);

  let items: Array<Record<string, unknown>> = [];
  try {
    const resp = await alpaca.marketData.news.news({
      start,
      sort: 'desc',
      limit: NEWS_LIMIT,
      excludeContentless: true,
    });
    items = ((resp as { news?: unknown[] }).news ?? []) as Array<Record<string, unknown>>;
  } catch (err) {
    // A news tier the account does not have, or a transient failure, must not break the process.
    console.warn(
      `[execution] news fetch failed (brief will warn about the gap): ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }

  if (items.length === 0) {
    console.log('[execution] news: 0 items returned');
    return;
  }

  const rows = items
    .map((n) => ({
      id: Number(n['id']),
      headline: typeof n['headline'] === 'string' ? n['headline'] : '',
      summary: typeof n['summary'] === 'string' ? n['summary'] : null,
      source: typeof n['source'] === 'string' ? n['source'] : 'unknown',
      author: typeof n['author'] === 'string' ? n['author'] : null,
      url: typeof n['url'] === 'string' ? n['url'] : null,
      symbols: Array.isArray(n['symbols']) ? (n['symbols'] as unknown[]).filter((s): s is string => typeof s === 'string') : [],
      createdAt: n['createdAt'] instanceof Date ? (n['createdAt'] as Date) : new Date(String(n['createdAt'])),
    }))
    .filter((r) => Number.isFinite(r.id) && r.headline !== '' && !Number.isNaN(r.createdAt.getTime()));

  if (rows.length === 0) {
    console.log(`[execution] news: ${items.length} item(s) returned, none usable`);
    return;
  }

  try {
    // ON CONFLICT on Alpaca's own id makes re-fetching the same window idempotent.
    const res = await pool.query(
      `INSERT INTO news_items (news_id, headline, summary, source, author, url, symbols, created_at)
       SELECT * FROM UNNEST(
         $1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[][], $8::timestamptz[]
       )
       ON CONFLICT (news_id) DO NOTHING`,
      [
        rows.map((r) => r.id),
        rows.map((r) => r.headline),
        rows.map((r) => r.summary),
        rows.map((r) => r.source),
        rows.map((r) => r.author),
        rows.map((r) => r.url),
        rows.map((r) => r.symbols),
        rows.map((r) => r.createdAt),
      ],
    );
    console.log(`[execution] news: ${rows.length} fetched, ${res.rowCount ?? 0} new`);
  } catch (err) {
    console.warn(
      `[execution] news insert failed (migration 006 applied?): ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
