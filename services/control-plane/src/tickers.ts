/**
 * Alpaca reports crypto positions without a slash ("BTCUSD") while orders, intents and
 * snapshots use "BTC/USD". Normalise to the intent format so position/intent/snapshot
 * lookups agree. Stock tickers pass through unchanged.
 */
export function toIntentTicker(symbol: string): string {
  if (!symbol.includes('/') && /^[A-Z]{2,6}USD$/.test(symbol) && symbol.length >= 6) {
    return `${symbol.slice(0, -3)}/USD`;
  }
  return symbol;
}

export const isCryptoTicker = (ticker: string): boolean => ticker.includes('/');

/**
 * Absolute market value below which a position is DUST, not a holding.
 *
 * Closing a crypto position leaves a remainder: after selling BTC and ETH on 2026-12-15 Alpaca
 * reported 0.000000001 BTC and 0.000000004 ETH still open. Any `qty > 0` test then reads those as
 * held, and the gate's `no_open_position` check rejects every new decision for that ticker —
 * recreating the deadlock that froze the crypto sleeve for a month, over a billionth of a coin.
 *
 * $1 rather than a quantity epsilon because quantities are not comparable across instruments:
 * 0.0001 BTC is a few dollars, 0.0001 shares is nothing. It is also below any order size the
 * broker would accept, so a sub-$1 remainder is not closeable anyway.
 */
export const DUST_MARKET_VALUE_USD = 1;

/** positions_snapshot.positions is JSONB: [{ticker, qty, avg_entry_price, ...}] (ticker like "BTCUSD"). */
export function parsePositionTickers(raw: unknown): string[] {
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((p) => {
        if (!p) return false;
        const rec = p as Record<string, unknown>;
        // ABSOLUTE quantity: a short is a held position too. The previous `qty > 0` excluded
        // negative quantities entirely, so the gate would have allowed re-shorting a name
        // already short — `no_open_position` silently did not apply to shorts.
        const qty = Math.abs(parseFloat(String(rec['qty'] ?? '0')));
        if (!(qty > 0)) return false;
        const mv = Math.abs(parseFloat(String(rec['market_value'] ?? 'NaN')));
        // Prefer market value; fall back to a tiny quantity epsilon when it is absent.
        return Number.isFinite(mv) ? mv >= DUST_MARKET_VALUE_USD : qty > 1e-6;
      })
      .map((p) => toIntentTicker(String((p as Record<string, unknown>)['ticker'])));
  } catch {
    return [];
  }
}
