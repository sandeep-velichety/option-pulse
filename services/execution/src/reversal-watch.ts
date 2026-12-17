import { timeFrame, TimeFrame, TimeFrameUnit } from '@alpacahq/alpaca-trade-api';
import { sendAlert } from '@trading-council/alerts';
import { reversalSetups } from '@trading-council/screen';
import { alpaca } from './alpaca.js';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import { loadBars, syncSymbolBars } from './bars-cache.js';
import { pool } from './db.js';
import { fetchAndStoreNews } from './news-writer.js';
import { assessReversal, easternParts, isRegularSession, newsSymbol, type HeldNews } from './reversal-plan.js';

/**
 * Every 10 minutes, look for signs that a HELD position is turning against us. Held names only:
 * no watchlist, no market scan. It records and alerts; it never places, changes or closes an order.
 *
 * Stocks are charted only while the market is open, crypto always. News is checked at all hours.
 * REVERSAL_WATCH_ENABLED=false turns it off.
 */
const MIN_POSITION_USD = 25; // below this it is leftover dust
const NEWS_LOOKBACK_MS = 24 * 3600_000;

let running = false;
const barsSyncedOn = new Map<string, string>();
const seen = new Set<string>(); // dedupe fallback while reversal_signals is missing

type Pos = { symbol: string; qty: number; price: number; value: number; plPct: number; crypto: boolean };

async function dailyCloses(p: Pos, today: string): Promise<number[]> {
  if (p.crypto) {
    const bars = await alpaca.data.getCryptoBarsFor(cryptoPair(p.symbol), {
      timeframe: TimeFrame.Day, loc: 'us', start: new Date(Date.now() - 120 * 86_400_000),
    });
    const utcToday = new Date().toISOString().slice(0, 10);
    return bars.filter((b) => b.timestamp.toISOString().slice(0, 10) < utcToday)
      .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()).map((b) => b.close);
  }
  // A held name need not be on the watchlist, so refresh its bars here, once a day.
  if (barsSyncedOn.get(p.symbol) !== today && (await syncSymbolBars(p.symbol)) > 0) {
    barsSyncedOn.set(p.symbol, today);
  }
  // Drop any partial bar for today; the live price stands in for it.
  return (await loadBars(p.symbol)).filter((b) => b.t.slice(0, 10) < today).map((b) => b.c);
}

async function intradayCloses(p: Pos): Promise<number[]> {
  const req = { timeframe: timeFrame(30, TimeFrameUnit.Minute), start: new Date(Date.now() - 10 * 86_400_000) };
  const bars = p.crypto
    ? await alpaca.data.getCryptoBarsFor(cryptoPair(p.symbol), { ...req, loc: 'us' })
    : (await alpaca.data.getStockBarsFor(p.symbol, { ...req, feed: 'iex' })).filter((b) => isRegularSession(b.timestamp));
  // Finished bars only; the live price stands in for the one in progress.
  return bars.filter((b) => b.timestamp.getTime() + 30 * 60_000 <= Date.now())
    .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()).map((b) => b.close);
}

const cryptoPair = (s: string): string => (s.includes('/') ? s : s.replace(/USD$/, '/USD'));

/** True the first time this exact set of signals is seen today. */
async function recordNew(key: string, row: unknown[]): Promise<boolean> {
  if (seen.has(key)) return false;
  try {
    const r = await pool.query(
      `INSERT INTO reversal_signals
         (signal_key, symbol, held_side, level, signals, headlines, price, unrealised_pct)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (signal_key) DO NOTHING`,
      [key, ...row],
    );
    seen.add(key);
    return (r.rowCount ?? 0) > 0;
  } catch (err) {
    console.warn(`[reversal] not stored (migration 012 applied?): ${err instanceof Error ? err.message : String(err)}`);
    seen.add(key);
    return true;
  }
}

export async function watchReversals(): Promise<void> {
  if (process.env['REVERSAL_WATCH_ENABLED'] === 'false' || running) return;
  running = true;
  try {
    const [raw, clock] = await Promise.all([
      alpaca.trading.positions.getAllOpenPositions(), alpaca.trading.clock.legacyClock(),
    ]);
    const positions: Pos[] = raw.map((p) => ({
      symbol: p.symbol, qty: Number(p.qty), price: Number(p.currentPrice),
      value: Math.abs(Number(p.marketValue)), plPct: Number(p.unrealizedPlpc),
      crypto: String(p.assetClass) === 'crypto',
    })).filter((p) => p.qty !== 0 && p.price > 0 && p.value >= MIN_POSITION_USD);
    if (positions.length === 0) { console.log('[reversal] no held positions to check'); return; }

    const news: HeldNews[] | null = await fetchAndStoreNews({
      start: new Date(Date.now() - NEWS_LOOKBACK_MS),
      symbols: positions.map((p) => newsSymbol(p.symbol)).join(','),
    });

    const today = easternParts(new Date()).date;
    const summary: string[] = [];
    for (const p of positions) {
      try {
        const held = p.qty > 0 ? 'long' : 'short';
        let daily: string[] = [];
        let intraday: string[] = [];
        let barCounts = 'market closed';
        if (p.crypto || clock.isOpen) {
          const [d, i] = [await dailyCloses(p, today), await intradayCloses(p)];
          barCounts = `${d.length}d/${i.length}x30m bars`;
          daily = reversalSetups(held, [...d, p.price]);
          intraday = reversalSetups(held, [...i, p.price]);
        }
        const r = assessReversal({ symbol: p.symbol, held, daily, intraday, news: news ?? [] });
        summary.push(`${p.symbol} ${held}: ${r ? `${r.level} [${r.signals.join(', ')}]` : 'clear'} (${barCounts})`);
        if (!r) continue;

        const key = [today, p.symbol, held, r.level, ...r.signals].join('|');
        const isNew = await recordNew(key, [
          p.symbol, held, r.level, r.signals,
          JSON.stringify(r.against.slice(0, 5).map((n) => ({ headline: n.headline, url: n.url }))),
          p.price, Number.isFinite(p.plPct) ? p.plPct : null,
        ]);
        if (isNew && r.level === 'alert') {
          await sendAlert(
            `Possible reversal against your ${p.symbol} ${held}`,
            [`Price $${p.price.toFixed(2)}, position ${(p.plPct * 100).toFixed(1)}%.`,
              `Signals: ${r.signals.join(', ')}.`,
              ...r.against.slice(0, 3).map((n) => `News: ${n.headline}`),
              'No order was placed.'].join('\n'),
          ).catch(() => {});
        }
      } catch (err) {
        summary.push(`${p.symbol}: CHECK FAILED`);
        console.error(`[reversal] ${p.symbol} check failed:`, err instanceof Error ? err.message : err);
        reportIfAlpacaAuth('reversal-watch', err);
      }
    }
    console.log(`[reversal] news=${news === null ? 'FAILED' : news.length} | ${summary.join(' | ')}`);
  } catch (err) {
    console.error('[reversal] check failed', err instanceof Error ? err.message : err);
    reportIfAlpacaAuth('reversal-watch', err);
  } finally {
    running = false;
  }
}
