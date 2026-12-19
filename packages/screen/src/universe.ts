import type { Candidate } from './setups.js';

/**
 * Default screening universe: liquid US large caps, roughly the S&P 100. A starting list, not an
 * index feed; membership drifts, so SCREEN_UNIVERSE (comma-separated) overrides it.
 */
export const DEFAULT_UNIVERSE: readonly string[] = [
  'AAPL', 'ABBV', 'ABT', 'ACN', 'ADBE', 'AIG', 'AMD', 'AMGN', 'AMT', 'AMZN', 'AVGO', 'AXP', 'BA',
  'BAC', 'BK', 'BKNG', 'BLK', 'BMY', 'BRK.B', 'C', 'CAT', 'CHTR', 'CL', 'CMCSA', 'COF', 'COP',
  'COST', 'CRM', 'CSCO', 'CVS', 'CVX', 'DE', 'DHR', 'DIS', 'DUK', 'EMR', 'F', 'FDX', 'GD', 'GE',
  'GILD', 'GM', 'GOOGL', 'GS', 'HD', 'HON', 'IBM', 'INTC', 'INTU', 'ISRG', 'JNJ', 'JPM', 'KO',
  'LIN', 'LLY', 'LMT', 'LOW', 'MA', 'MCD', 'MDLZ', 'MDT', 'MET', 'META', 'MMM', 'MO', 'MRK', 'MS',
  'MSFT', 'NEE', 'NFLX', 'NKE', 'NOW', 'NVDA', 'ORCL', 'PEP', 'PFE', 'PG', 'PLTR', 'PM', 'PYPL',
  'QCOM', 'RTX', 'SBUX', 'SCHW', 'SO', 'SPG', 'T', 'TGT', 'TMO', 'TMUS', 'TSLA', 'TXN', 'UBER',
  'UNH', 'UNP', 'UPS', 'USB', 'V', 'VZ', 'WFC', 'WMT', 'XOM',
];

export interface PickedCandidate { symbol: string; setups: string[]; trigger: Record<string, Record<string, number>> }

/**
 * Collapse per-setup hits into one entry per symbol and keep the top `max`. Names firing more
 * setups rank first, then the more liquid (`advUsd`, daily dollar volume), then by name so the pick
 * is reproducible. Without the liquidity step most names tie on one setup and the list fills
 * alphabetically, which is how the first production run picked only A-C tickers. `exclude` drops
 * names that cannot be traded anyway (held) or are already watched.
 */
export function pickCandidates(
  hits: ReadonlyArray<Candidate>, exclude: ReadonlySet<string>, max: number,
  advUsd: ReadonlyMap<string, number> = new Map(),
): PickedCandidate[] {
  const by = new Map<string, PickedCandidate>();
  for (const h of hits) {
    if (exclude.has(h.symbol)) continue;
    const e = by.get(h.symbol) ?? { symbol: h.symbol, setups: [], trigger: {} };
    e.setups.push(h.setup);
    e.trigger[h.setup] = h.trigger;
    by.set(h.symbol, e);
  }
  return [...by.values()]
    .sort((a, b) => b.setups.length - a.setups.length
      || (advUsd.get(b.symbol) ?? 0) - (advUsd.get(a.symbol) ?? 0)
      || a.symbol.localeCompare(b.symbol))
    .slice(0, Math.max(0, max));
}
