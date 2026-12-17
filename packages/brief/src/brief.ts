/**
 * Morning brief — assembly of what was known at 08:00 ET, as structured data.
 *
 * THE RULE THIS MODULE ENFORCES: the brief describes CONDITIONS AND EXPOSURES. It does not
 * forecast. "How the market might behave" as a prediction is precisely what language models are
 * measurably worst at — verbalised confidence is systematically overconfident, cross-model rank
 * correlation on identical financial text is about 0.52, and same-model different-seed runs end
 * 5.2 points apart in terminal return. A brief that says "stocks should rise today" is inventing
 * information; a brief that says "credit spreads sit in their 85th percentile, the regime reads
 * risk-off, and three of our four positions are in cyclicals" is reporting it.
 *
 * So every number in a brief is computed by code here. A model may later phrase these facts in
 * prose, but it chooses none of them, and it is given no room to add a forecast — see
 * `narrativeInstruction`.
 *
 * The brief is also a STORED SNAPSHOT, not a live view. It records what was knowable at 08:00, so
 * a decision made that morning can be audited later against the information that actually existed.
 * ops-web renders it; ops-web cannot build it, holding SELECT-only credentials and no model key.
 */

import type { RegimeScore } from '@trading-council/regime';
import { auditPositions } from '@trading-council/sizer';
import type { AuditResult } from '@trading-council/sizer';

export interface MarketLine {
  symbol: string;
  last: number;
  prevClose: number;
  /** Fractional change since the prior close. */
  change: number;
  /** True when we hold this name — held positions lead the brief. */
  held: boolean;
}

export interface Headline {
  headline: string;
  summary?: string | null;
  source: string;
  url?: string | null;
  symbols: readonly string[];
  createdAt: Date | string;
}

export interface RankedHeadline extends Headline {
  /** Why this made the brief, for audit: a held name, a watched name, or broad market. */
  relevance: 'held_position' | 'watchlist' | 'broad_market';
  matchedSymbols: readonly string[];
}

export interface PositionLine {
  ticker: string;
  qty: number;
  marketValue: number;
  unrealisedPl: number;
  /** Fractional P&L against average cost. */
  unrealisedPct: number;
}

export interface MorningBrief {
  /** ET calendar date, YYYY-MM-DD. One brief per day. */
  briefDate: string;
  generatedAt: string;
  macro: RegimeScore | null;
  geo: RegimeScore | null;
  /** What the regimes jointly permit: the MINIMUM of the two. See `combinedMultiplier`. */
  sizeMultiplier: number;
  market: MarketLine[];
  headlines: RankedHeadline[];
  positions: PositionLine[];
  /** Plain statements of what open positions are exposed to. Derived, never predicted. */
  exposures: string[];
  /** Data gaps and stale feeds. A brief that is missing inputs must SAY so, not quietly shrink. */
  warnings: string[];
  /**
   * Daily audit of open positions against the gate's limits.
   *
   * The gate checks an intent when it is created and never looks at a position again, so a
   * position can sit at a size it would never have approved — which is how a 13.7%-of-NAV short
   * went unremarked against a 10% cap. Auditing here means an oversized position is reported
   * every morning instead of being found by accident.
   */
  audit: AuditResult;
}

/** Headlines kept per brief. Enough to be useful, few enough to read before the open. */
export const MAX_HEADLINES = 12;
/** Market movers shown. */
export const MAX_MARKET_LINES = 10;
/** A move of this size or more is called out as notable. */
export const NOTABLE_MOVE = 0.02;

/**
 * Combine two regime multipliers by taking the MINIMUM, not the average.
 *
 * These are two independent risk signals. If either says stand down, standing down is the correct
 * response — averaging would let a calm bond market talk over an escalating conflict, which is
 * exactly backwards for a risk control. The asymmetry is deliberate: a risk filter should be easy
 * to trip and hard to satisfy.
 */
export function combinedMultiplier(macro: RegimeScore | null, geo: RegimeScore | null): number {
  const ms = [macro?.sizeMultiplier, geo?.sizeMultiplier].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  if (ms.length === 0) return 0.5; // nothing known — same stance as an 'unavailable' regime
  return Math.min(...ms);
}

/** Overnight movers, held names first, then by absolute move. */
export function summariseMarket(
  symbols: ReadonlyArray<{ symbol: string; last: number; prevClose: number }>,
  heldTickers: ReadonlyArray<string>,
  limit = MAX_MARKET_LINES,
): MarketLine[] {
  const held = new Set(heldTickers.map((t) => t.toUpperCase()));
  return symbols
    .filter((s) => Number.isFinite(s.last) && Number.isFinite(s.prevClose) && s.prevClose > 0)
    .map((s) => ({
      symbol: s.symbol,
      last: s.last,
      prevClose: s.prevClose,
      change: s.last / s.prevClose - 1,
      held: held.has(s.symbol.toUpperCase()),
    }))
    .sort((a, b) => {
      if (a.held !== b.held) return a.held ? -1 : 1;
      return Math.abs(b.change) - Math.abs(a.change);
    })
    .slice(0, limit);
}

/**
 * Rank headlines by what they can actually affect.
 *
 * Held positions first, because news about something we own is the only news that can cost money
 * today. Watchlist second. Everything else is broad market and ranked last — a brief that leads
 * with world news we have no exposure to is a newspaper, not an operational document.
 */
export function rankHeadlines(
  news: ReadonlyArray<Headline>,
  heldTickers: ReadonlyArray<string>,
  watchlist: ReadonlyArray<string>,
  limit = MAX_HEADLINES,
): RankedHeadline[] {
  const held = new Set(heldTickers.map((t) => t.toUpperCase()));
  const watched = new Set(watchlist.map((t) => t.toUpperCase()));

  const ranked = news.map((n): RankedHeadline => {
    const syms = (n.symbols ?? []).map((s) => s.toUpperCase());
    const heldHits = syms.filter((s) => held.has(s));
    const watchHits = syms.filter((s) => watched.has(s));
    if (heldHits.length > 0) return { ...n, relevance: 'held_position', matchedSymbols: heldHits };
    if (watchHits.length > 0) return { ...n, relevance: 'watchlist', matchedSymbols: watchHits };
    return { ...n, relevance: 'broad_market', matchedSymbols: [] };
  });

  const rank = { held_position: 0, watchlist: 1, broad_market: 2 } as const;
  const time = (h: RankedHeadline): number => new Date(h.createdAt).getTime() || 0;
  return ranked
    .sort((a, b) => rank[a.relevance] - rank[b.relevance] || time(b) - time(a))
    .slice(0, limit);
}

/**
 * State what open positions are exposed to — derived from the data, never forecast.
 *
 * Every line here is a fact about the portfolio as it stands: concentration, direction, how close
 * a position sits to a decision point. None of it says what will happen.
 */
export function describeExposures(
  positions: ReadonlyArray<PositionLine>,
  headlines: ReadonlyArray<RankedHeadline>,
): string[] {
  const out: string[] = [];
  if (positions.length === 0) {
    out.push('No open positions — nothing is exposed to today\'s session.');
    return out;
  }

  const gross = positions.reduce((s, p) => s + Math.abs(p.marketValue), 0);
  const biggest = [...positions].sort((a, b) => Math.abs(b.marketValue) - Math.abs(a.marketValue))[0]!;
  if (gross > 0) {
    const share = Math.abs(biggest.marketValue) / gross;
    out.push(
      `${positions.length} open position(s), $${gross.toFixed(0)} gross. Largest is ${biggest.ticker} ` +
        `at ${(share * 100).toFixed(0)}% of gross exposure.`,
    );
  }

  const losers = positions.filter((p) => p.unrealisedPct <= -0.15);
  for (const p of losers) {
    out.push(
      `${p.ticker} is ${(p.unrealisedPct * 100).toFixed(1)}% below average cost — approaching the ` +
        `-20% decision point, where the position manager either averages down or takes the loss.`,
    );
  }

  const winners = positions.filter((p) => p.unrealisedPct >= 0.25);
  for (const p of winners) {
    out.push(`${p.ticker} is +${(p.unrealisedPct * 100).toFixed(1)}%, near the +30% take-profit.`);
  }

  const newsOnHeldNames = headlines.filter((h) => h.relevance === 'held_position');
  if (newsOnHeldNames.length > 0) {
    const names = [...new Set(newsOnHeldNames.flatMap((h) => h.matchedSymbols))];
    out.push(`Overnight news touches held name(s): ${names.join(', ')}.`);
  }
  return out;
}

/**
 * Assemble the brief. Pure: every field is computed from the inputs given.
 *
 * `warnings` is not decoration. A brief assembled without a macro regime, or with no news feed, is
 * a materially weaker brief, and saying so is the difference between an honest document and one
 * that looks complete because the missing parts left no hole.
 */
export function composeBrief(input: {
  briefDate: string;
  generatedAt: Date;
  macro: RegimeScore | null;
  geo: RegimeScore | null;
  symbols: ReadonlyArray<{ symbol: string; last: number; prevClose: number }>;
  news: ReadonlyArray<Headline>;
  positions: ReadonlyArray<PositionLine>;
  watchlist: ReadonlyArray<string>;
  /** Account NAV, for the position-size audit. */
  navUsd: number;
}): MorningBrief {
  const heldTickers = input.positions.map((p) => p.ticker);
  // Audited against NAV, which the caller passes as the sum of position values plus cash; a
  // position compliant yesterday can breach today purely because NAV fell.
  const audit = auditPositions(
    input.positions.map((p) => ({
      ticker: p.ticker, qty: p.qty, marketValue: p.marketValue, unrealisedPl: p.unrealisedPl,
    })),
    input.navUsd,
  );
  const market = summariseMarket(input.symbols, heldTickers);
  const headlines = rankHeadlines(input.news, heldTickers, input.watchlist);

  const warnings: string[] = [];
  if (!input.macro || input.macro.label === 'unavailable') {
    // Wording matters here. This said "Check FRED_API_KEY" while the real cause was that
    // `packages/regime` was never called at all — which sent the operator to re-check a key that
    // was already set, for weeks. A warning must not name a likely cause it cannot actually
    // distinguish: say what is missing, and let the service log say why.
    warnings.push(
      'Macro regime unavailable — the bond/credit/VIX series were not scored. ' +
        'See the control-plane brief log for whether the key is missing or the FRED fetch failed.',
    );
  }
  if (!input.geo || input.geo.label === 'unavailable') {
    warnings.push(
      'Geopolitical regime unavailable — the GPR index is not wired (it publishes as .xls, which ' +
        'needs a spreadsheet parser this repo does not have). Not a misconfiguration.',
    );
  }
  if (input.news.length === 0) {
    warnings.push('No news returned — "what happened in the world" is empty for this brief.');
  }
  if (market.length === 0) {
    warnings.push('No priced symbols in the snapshot.');
  }
  for (const v of audit.violations) {
    warnings.push(
      `${v.ticker} is ${(v.navFraction * 100).toFixed(1)}% of NAV — over the position cap. ` +
        `The gate does not resize an open position.`,
    );
  }

  return {
    briefDate: input.briefDate,
    generatedAt: input.generatedAt.toISOString(),
    macro: input.macro,
    geo: input.geo,
    sizeMultiplier: combinedMultiplier(input.macro, input.geo),
    market,
    headlines,
    positions: [...input.positions],
    exposures: describeExposures(input.positions, headlines),
    warnings,
    audit,
  };
}

/**
 * The instruction given to a model asked to phrase a brief in prose.
 *
 * Deliberately restrictive. The model receives facts it did not select and is forbidden from
 * adding a forecast, because a confident sentence about today's direction is the single most
 * likely thing to be acted on and the single least supported thing it can say.
 */
export const narrativeInstruction = `You are writing the prose summary of a pre-market brief for the operator of an automated trading system.

You are given structured facts that were computed by code. Your job is to phrase them clearly. It is NOT to analyse, forecast, or add information.

Rules:
- NEVER predict direction. Do not write that the market "should", "is likely to", "looks set to" or "may" rise or fall. Describe conditions and exposures as they are.
- Use only the numbers provided. Do not estimate, round into a different figure, or introduce any value not in the input.
- Lead with anything touching an open position: that is the only thing that can cost money today.
- State the regime reading and the size multiplier plainly, including when a regime is unavailable. An unavailable regime is a data gap, not a calm market, and must be reported as such.
- Reproduce every warning given to you. Do not soften or omit one.
- If the inputs are thin, say the brief is thin. Do not pad it.
- Plain prose, no more than 200 words, no bullet lists, no headings.`;
