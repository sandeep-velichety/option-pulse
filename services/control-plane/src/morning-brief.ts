import { pool } from './db.js';
import { scoreMacroRegime, fetchMacroSeries } from '@trading-council/regime';
import { composeBrief, narrativeInstruction } from '@trading-council/brief';
import type { Headline, MorningBrief, PositionLine } from '@trading-council/brief';
import { anthropic, ANTHROPIC_MODEL, computeAnthropicCost } from './anthropic-client.js';
import { clog, cerr, easternNow } from './log.js';

/**
 * Build the 08:00 ET morning brief and store it.
 *
 * Reads only: the latest market snapshot and positions written by execution, plus `news_items`,
 * also written by execution (control-plane cannot call Alpaca — the credential guard forbids it).
 * Writes one row to `morning_briefs`, which ops-web renders.
 *
 * Every fact in the brief is computed by `packages/brief`. The model, if it runs at all, only
 * phrases facts it did not select and is forbidden from forecasting. If the model call fails the
 * brief is still stored and still complete — `narrative` is nullable precisely so a model outage
 * cannot cost you the morning's numbers.
 */

/** ET calendar date as YYYY-MM-DD, which is the brief's primary key. */
function easternDate(now: Date): string {
  // en-CA gives ISO-shaped output, so this is YYYY-MM-DD without manual assembly.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

interface SnapshotRow { snapshot: { symbols?: Record<string, { last?: number; prev_close?: number }> } }

async function loadMarket(): Promise<Array<{ symbol: string; last: number; prevClose: number }>> {
  const r = await pool.query<SnapshotRow>(
    // `market_snapshots` has no asset_class column: stock and crypto rows are distinguished by
    // whether any symbol key contains '/', which is the idiom scheduler.ts already uses. Writing
    // `WHERE asset_class = 'stock'` here was a column invented from memory and would have failed
    // every brief with 42703.
    `SELECT snapshot FROM market_snapshots
      WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_object_keys(snapshot->'symbols') AS k WHERE k LIKE '%/%'
      )
      ORDER BY as_of DESC LIMIT 1`,
  );
  const symbols = r.rows[0]?.snapshot?.symbols ?? {};
  return Object.entries(symbols)
    .map(([symbol, s]) => ({ symbol, last: Number(s?.last), prevClose: Number(s?.prev_close) }))
    .filter((s) => Number.isFinite(s.last) && Number.isFinite(s.prevClose));
}

async function loadPositions(): Promise<PositionLine[]> {
  const r = await pool.query<{ positions: unknown }>(
    `SELECT positions FROM positions_snapshot ORDER BY as_of DESC LIMIT 1`,
  );
  const raw = r.rows[0]?.positions;
  const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((p: Record<string, unknown>): PositionLine => {
      const marketValue = Number(p['market_value'] ?? p['marketValue'] ?? 0);
      const unrealisedPl = Number(p['unrealized_pl'] ?? p['unrealisedPl'] ?? 0);
      const cost = marketValue - unrealisedPl;
      return {
        ticker: String(p['ticker'] ?? p['symbol'] ?? '?'),
        qty: Number(p['qty'] ?? 0),
        marketValue,
        unrealisedPl,
        // Against cost basis, not market value: a 50% loser is -50%, not -100%.
        unrealisedPct: cost > 0 ? unrealisedPl / cost : 0,
      };
    })
    .filter((p) => p.ticker !== '?');
}

async function loadNews(): Promise<Headline[]> {
  try {
    const r = await pool.query<{
      headline: string; summary: string | null; source: string; url: string | null;
      symbols: string[]; created_at: Date;
    }>(
      `SELECT headline, summary, source, url, symbols, created_at
         FROM news_items WHERE created_at > now() - interval '24 hours'
        ORDER BY created_at DESC LIMIT 60`,
    );
    return r.rows.map((n) => ({
      headline: n.headline,
      summary: n.summary,
      source: n.source,
      url: n.url,
      symbols: n.symbols ?? [],
      createdAt: n.created_at,
    }));
  } catch {
    // Table absent (migration 006 unapplied) — composeBrief will warn about the empty feed.
    return [];
  }
}

/** Ask the model to phrase the facts. Never throws; a failure leaves `narrative` null. */
async function writeNarrative(brief: MorningBrief): Promise<{ text: string | null; model: string; costUsd: number }> {
  try {
    const resp = await anthropic.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: 1000,
      system: narrativeInstruction,
      messages: [{
        role: 'user',
        content: `Write the brief for ${brief.briefDate} from these facts:\n\n${JSON.stringify(
          {
            regime: {
              macro: brief.macro ? { label: brief.macro.label, score: brief.macro.score, reason: brief.macro.reason } : null,
              geopolitical: brief.geo ? { label: brief.geo.label, score: brief.geo.score, reason: brief.geo.reason } : null,
              size_multiplier: brief.sizeMultiplier,
            },
            market: brief.market,
            headlines: brief.headlines.map((h) => ({ headline: h.headline, source: h.source, relevance: h.relevance, symbols: h.matchedSymbols })),
            positions: brief.positions,
            exposures: brief.exposures,
            position_audit: brief.audit.notes,
            warnings: brief.warnings,
          },
          null, 2,
        )}`,
      }],
    });
    const text = resp.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n').trim();
    return { text: text || null, model: ANTHROPIC_MODEL, costUsd: computeAnthropicCost({
      input_tokens: resp.usage.input_tokens,
      output_tokens: resp.usage.output_tokens,
      // The SDK types these as `number | null`; the helper wants `number | undefined`.
      cache_read_input_tokens: resp.usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: resp.usage.cache_creation_input_tokens ?? 0,
    }) };
  } catch (err) {
    console.warn(`[brief] narrative generation failed, storing facts without prose: ${err instanceof Error ? err.message : String(err)}`);
    return { text: null, model: ANTHROPIC_MODEL, costUsd: 0 };
  }
}

export async function runMorningBrief(): Promise<void> {
  const now = new Date();
  const briefDate = easternDate(now);
  clog('brief', briefDate, 'start', { et: easternNow() });

  try {
    const [market, positions, news] = await Promise.all([loadMarket(), loadPositions(), loadNews()]);
    const watchlist = (process.env['WATCH_SYMBOLS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);

    // NAV for the position audit. Falls back to the summed position values when nav_history is
    // empty, which is better than auditing against 0 and reporting "cannot audit".
    const navRow = await pool.query<{ nav_usd: string }>(
      `SELECT nav_usd::text FROM nav_history ORDER BY as_of DESC LIMIT 1`,
    );
    const navUsd = Number(navRow.rows[0]?.nav_usd)
      || positions.reduce((sum, p) => sum + Math.abs(p.marketValue), 0);

    // MACRO REGIME. Fetched here rather than in `execution` because FRED is a public data source
    // needing no broker credential, so the hard invariant does not apply — and the brief is the
    // only consumer. The GEOPOLITICAL regime stays null: the GPR index publishes as .xls, which
    // needs a spreadsheet parser this repo does not have. Left explicitly unwired rather than
    // half-built, and the brief names it as a gap.
    let macro: ReturnType<typeof scoreMacroRegime> | null = null;
    const fredKey = process.env['FRED_API_KEY'];
    if (!fredKey) {
      console.warn('[brief] FRED_API_KEY is not set on this service — macro regime will be unavailable');
    } else {
      try {
        const fetched = await fetchMacroSeries(fredKey);
        if (fetched.failures.length > 0) {
          console.warn(`[brief] some FRED series failed: ${fetched.failures.join('; ')}`);
        }
        if (Object.keys(fetched.series).length > 0) {
          macro = scoreMacroRegime(fetched.series);
          clog('brief', briefDate, 'macro', {
            label: macro.label, score: macro.score, as_of: fetched.asOf,
            legs: Object.keys(fetched.series).length, failures: fetched.failures.length,
          });
        }
      } catch (err) {
        // A FRED outage must not take the whole brief down — the market table, news and position
        // audit are all still worth publishing without it.
        console.error(`[brief] macro regime fetch failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const brief = composeBrief({
      briefDate, generatedAt: now, macro, geo: null,
      symbols: market, news, positions, watchlist, navUsd,
    });

    const narrative = await writeNarrative(brief);

    await pool.query(
      `INSERT INTO morning_briefs
         (brief_date, generated_at, macro_regime, geo_regime, size_multiplier,
          market, headlines, positions, exposures, warnings, narrative, narrative_model, cost_usd)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (brief_date) DO UPDATE SET
         generated_at = EXCLUDED.generated_at, macro_regime = EXCLUDED.macro_regime,
         geo_regime = EXCLUDED.geo_regime, size_multiplier = EXCLUDED.size_multiplier,
         market = EXCLUDED.market, headlines = EXCLUDED.headlines,
         positions = EXCLUDED.positions, exposures = EXCLUDED.exposures,
         warnings = EXCLUDED.warnings, narrative = EXCLUDED.narrative,
         narrative_model = EXCLUDED.narrative_model, cost_usd = EXCLUDED.cost_usd`,
      [
        briefDate, now,
        brief.macro ? JSON.stringify(brief.macro) : null,
        brief.geo ? JSON.stringify(brief.geo) : null,
        brief.sizeMultiplier,
        JSON.stringify(brief.market), JSON.stringify(brief.headlines),
        JSON.stringify(brief.positions), JSON.stringify(brief.exposures),
        JSON.stringify(brief.warnings),
        narrative.text, narrative.text ? narrative.model : null, narrative.costUsd,
      ],
    );

    clog('brief', briefDate, 'done', {
      headlines: brief.headlines.length, movers: brief.market.length,
      positions: brief.positions.length, warnings: brief.warnings.length,
      cap_violations: brief.audit.violations.length,
      size_multiplier: brief.sizeMultiplier, narrative: narrative.text !== null,
      cost_usd: +narrative.costUsd.toFixed(4),
    });
  } catch (err) {
    // The brief is informational. It must never take down the cycles running alongside it.
    cerr('brief', briefDate, 'error', err);
  }
}
