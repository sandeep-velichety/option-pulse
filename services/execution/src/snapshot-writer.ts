import crypto from 'node:crypto';
import { TimeFrame } from '@alpacahq/alpaca-trade-api';
import { MarketSnapshot } from '@trading-council/contracts';
import type { MacroContext } from '@trading-council/contracts';
import { alpaca } from './alpaca.js';
import { reportIfAlpacaAuth } from './alpaca-auth.js';
import { pool } from './db.js';
import { loadBars, syncSymbolBars, KEEP_BARS } from './bars-cache.js';
import { todaysCandidates } from './screen-runner.js';
import {
  ma,
  atr14,
  realizedVol20d,
  volumeZ20d,
  adv20d,
  type Bar,
} from './compute-technicals.js';

let vixWarned = false;

async function fetchVix(): Promise<{
  vix: number;
  vix_as_of: string;
  vix_stale_days: number;
}> {
  const fredKey = process.env['FRED_API_KEY'];
  if (!fredKey) {
    if (!vixWarned) {
      vixWarned = true;
      console.warn(
        '[execution] FRED_API_KEY is not set — snapshots carry vix=0/stale_days=999. ' +
          'The council treats this as "VIX unavailable", but set the key for real regime data.',
      );
    }
    return { vix: 0, vix_as_of: new Date().toISOString(), vix_stale_days: 999 };
  }
  try {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=VIXCLS&api_key=${fredKey}&sort_order=desc&limit=2&file_type=json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`FRED response ${res.status}`);
    const json = (await res.json()) as {
      observations: Array<{ date: string; value: string }>;
    };
    const obs = json.observations[0];
    if (!obs) throw new Error('No FRED observations');
    const vixValue = parseFloat(obs.value);
    const obsDate = new Date(obs.date);
    const now = new Date();
    const staleDays = Math.floor(
      (now.getTime() - obsDate.getTime()) / (1000 * 60 * 60 * 24),
    );
    return {
      vix: isNaN(vixValue) ? 0 : vixValue,
      vix_as_of: obsDate.toISOString(),
      vix_stale_days: staleDays,
    };
  } catch (err) {
    console.error('[execution] fetchVix error', err);
    return { vix: 0, vix_as_of: new Date().toISOString(), vix_stale_days: 999 };
  }
}

async function fetchMacroContext(includeCryptoHeadlines: boolean): Promise<MacroContext> {
  let fearGreedIndex: number | null = null;
  let fearGreedLabel: string | null = null;
  let fearGreedAsOf: string | null = null;

  try {
    const res = await fetch('https://api.alternative.me/fng/?limit=1');
    if (res.ok) {
      const json = await res.json() as { data?: Array<{ value: string; value_classification: string; timestamp: string }> };
      const item = json.data?.[0];
      if (item) {
        fearGreedIndex = parseInt(item.value, 10);
        fearGreedLabel = item.value_classification;
        fearGreedAsOf = new Date(parseInt(item.timestamp, 10) * 1000).toISOString();
      }
    }
  } catch (err) {
    console.warn('[execution] fetchMacroContext: fear/greed fetch failed', err);
  }

  const headlines: Array<{ title: string; source: string; published_at: string; sentiment: 'positive' | 'negative' | 'neutral' | null }> = [];
  if (includeCryptoHeadlines) {
    const cryptoPanicKey = process.env['CRYPTOPANIC_API_KEY'];
    if (cryptoPanicKey) {
      try {
        const url = `https://cryptopanic.com/api/free/v1/posts/?auth_token=${cryptoPanicKey}&currencies=BTC,ETH&filter=hot&public=true`;
        const res = await fetch(url);
        if (res.ok) {
          const json = await res.json() as { results?: Array<{ title: string; source: { title: string }; published_at: string; votes?: { positive: number; negative: number } }> };
          for (const item of (json.results ?? []).slice(0, 8)) {
            const pos = item.votes?.positive ?? 0;
            const neg = item.votes?.negative ?? 0;
            const sentiment = pos > neg * 1.5 ? 'positive' : neg > pos * 1.5 ? 'negative' : 'neutral';
            headlines.push({
              title: item.title,
              source: item.source.title,
              published_at: item.published_at,
              sentiment,
            });
          }
        }
      } catch (err) {
        console.warn('[execution] fetchMacroContext: CryptoPanic fetch failed', err);
      }
    }
  }

  return {
    fear_greed_index: fearGreedIndex,
    fear_greed_label: fearGreedLabel,
    fear_greed_as_of: fearGreedAsOf,
    ...(includeCryptoHeadlines ? { crypto_headlines: headlines } : {}),
  };
}

const FORECASTER_URL = process.env['FORECASTER_URL'] ?? ''; // unset = forecaster disabled (fm_forecast: null)

async function callForecaster(
  symbol: string,
  closes: number[],
  horizonDays = 7,
): Promise<{ point: number; q10: number; q90: number; horizon_days: number } | null> {
  if (!FORECASTER_URL || closes.length < 64) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${FORECASTER_URL}/forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, prices: closes, horizon_days: horizonDays }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[execution] forecaster: non-2xx response ${res.status} for ${symbol}`);
      return null;
    }
    const json = await res.json() as { point: number; q10: number; q90: number; horizon_days: number };
    return json;
  } catch (err) {
    if ((err as Error)?.name !== 'AbortError') {
      console.warn(`[execution] forecaster: call failed for ${symbol}`, err);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function writeCryptoSnapshot(): Promise<void> {
  const watchRaw = process.env['WATCH_CRYPTO_SYMBOLS'];
  if (!watchRaw) return; // crypto is optional
  const symbols = watchRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (symbols.length === 0) return;

  // Crypto is always open (24/7)
  const session = 'open';
  const { vix, vix_as_of, vix_stale_days } = await fetchVix();
  const macroCtx = await fetchMacroContext(true);
  const missing: string[] = [];
  const symbolSnapshots: Record<string, unknown> = {};
  const startDate = new Date(Date.now() - 210 * 24 * 60 * 60 * 1000);

  for (const symbol of symbols) {
    try {
      const rawBars = await alpaca.data.getCryptoBarsFor(symbol, {
        timeframe: TimeFrame.Day,
        loc: 'us',
        start: startDate,
      });
      rawBars.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

      const bars: Bar[] = rawBars.map((b) => ({
        t: b.timestamp.toISOString(),
        o: b.open,
        h: b.high,
        l: b.low,
        c: b.close,
        v: b.volume,
      }));

      const closes = bars.map((b) => b.c);
      const volumes = bars.map((b) => b.v);
      const last = closes[closes.length - 1] ?? 0;
      const prevClose = closes[closes.length - 2] ?? last;

      const fmForecast = await callForecaster(symbol, closes);

      symbolSnapshots[symbol] = {
        last,
        prev_close: prevClose,
        bars_1d: bars.slice(-SNAPSHOT_BAR_TAIL),
        ma20: ma(closes, 20),
        ma50: ma(closes, 50),
        ma200: ma(closes, 200),
        atr_14: atr14(bars),
        realized_vol_20d: realizedVol20d(closes),
        iv_rank: null,
        volume_z_20d: volumeZ20d(volumes),
        adv_20d: adv20d(volumes),
        tradable: true,
        shortable: false, // crypto shorting not supported on Alpaca paper
        halted: false,
        fm_forecast: fmForecast ?? null,
      };
    } catch (err) {
      console.error(`[execution] crypto snapshot error for ${symbol}`, err);
      reportIfAlpacaAuth('market data', err);
      missing.push(symbol);
    }
  }

  const snapshot = MarketSnapshot.parse({
    schema_version: 1,
    as_of: new Date().toISOString(),
    session,
    regime: { vix, vix_source: 'FRED:VIXCLS', vix_as_of, vix_stale_days },
    symbols: symbolSnapshots,
    data_quality: { feed: 'sip', missing, stale: [] },
    macro_context: macroCtx,
  });

  const inputHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex');

  await pool.query(
    `INSERT INTO market_snapshots (as_of, session, input_hash, snapshot)
     VALUES ($1, $2, $3, $4)`,
    [snapshot.as_of, snapshot.session, inputHash, JSON.stringify(snapshot)],
  );

  console.log(
    `[execution] crypto snapshot written: ${symbols.length - missing.length}/${symbols.length} symbols`,
  );

  await pruneOldSnapshots();
}

/**
 * Days of full 5-minute snapshot history to keep. Beyond this, only snapshots a decision
 * actually referenced survive — which is what turns ~370 rows/day into ~2.
 */
/**
 * Raw bars embedded in a snapshot, per symbol.
 *
 * Technicals are computed from the FULL history; this is only what still has a reader. The
 * allocator prompt never included bars at all, and the only consumers of `bars_1d` are the two
 * exit managers, whose deepest lookback is 7 closes (`stabiliseLookback`). Storing 210 made each
 * snapshot ~20 KB per symbol — at 100 symbols that refills a 500 MB database in three days.
 * 30 leaves generous margin and cuts the stored size roughly sevenfold.
 */
export const SNAPSHOT_BAR_TAIL = 30;

export const SNAPSHOT_RETENTION_DAYS = Number(process.env['SNAPSHOT_RETENTION_DAYS'] ?? 3);

/**
 * Delete old, unreferenced snapshots. Called after every write, so retention is maintained by
 * construction rather than by a cron nobody remembers to schedule.
 *
 * The NOT EXISTS clause is belt-and-braces: `decisions.snapshot_id` has a foreign key to this
 * table, so a referenced row cannot be deleted in any case. Checking explicitly turns what would
 * be a hard constraint error into a clean skip, which matters because this runs inside the same
 * process as the claim loop and must never raise.
 *
 * Never throws: failing to prune is a disk problem, failing to write a snapshot stops trading.
 */
export async function pruneOldSnapshots(): Promise<void> {
  try {
    const res = await pool.query(
      `DELETE FROM market_snapshots m
        WHERE m.created_at < now() - ($1 || ' days')::interval
          AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.snapshot_id = m.snapshot_id)`,
      [String(SNAPSHOT_RETENTION_DAYS)],
    );
    if ((res.rowCount ?? 0) > 0) {
      console.log(`[execution] pruned ${res.rowCount} unreferenced snapshot(s) older than ${SNAPSHOT_RETENTION_DAYS}d`);
    }
  } catch (err) {
    // Most likely: migration 007 not applied, so exec_role has no DELETE here. Say which.
    console.warn(
      `[execution] snapshot prune skipped (migration 007 applied?): ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function writeSnapshot(): Promise<void> {
  const watchRaw = process.env['WATCH_SYMBOLS'];
  if (!watchRaw) throw new Error('[execution] WATCH_SYMBOLS is required');
  const watched = watchRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  // Watchlist + held stocks + today's screen picks. Held names stay in so exit management always
  // has their price, even after they drop off the screen or were never on the watchlist.
  const held = await alpaca.trading.positions.getAllOpenPositions()
    .then((ps) => ps.filter((p) => String(p.assetClass) !== 'crypto').map((p) => p.symbol))
    .catch((err) => { console.warn('[execution] snapshot: positions unavailable', err instanceof Error ? err.message : err); return [] as string[]; });
  const picks = await todaysCandidates();
  const setupsBySymbol = new Map(picks.map((p) => [p.symbol, p.setups]));
  const symbols = [...new Set([...watched, ...held, ...picks.map((p) => p.symbol)])];

  const clockResp = await alpaca.trading.clock.legacyClock();
  const session = clockResp.isOpen ? 'open' : 'closed';

  // LIVE prices while the market is open. The daily-bar cache is refreshed after the close, so
  // without this `last` is yesterday's close all day and an hourly council would see identical
  // numbers every run. One request for every symbol; IEX is the free feed.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const live = new Map<string, number>();
  if (clockResp.isOpen) {
    try {
      const snaps = await alpaca.marketData.stocks.stockSnapshots({
        symbols: symbols.join(','), feed: 'iex' as never,
      });
      for (const [sym, sn] of Object.entries(snaps)) {
        const p = Number(sn.latestTrade?.p);
        if (p > 0) live.set(sym, p);
      }
    } catch (err) {
      console.warn(`[execution] live prices unavailable, using last close: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const { vix, vix_as_of, vix_stale_days } = await fetchVix();
  const macroCtx = await fetchMacroContext(false);

  const missing: string[] = [];
  const symbolSnapshots: Record<string, unknown> = {};

  for (const symbol of symbols) {
    try {
      // Daily bars come from the cache, not a fresh fetch. A daily bar is final once the session
      // closes, so re-downloading 209 settled bars every 5 minutes cost one request per symbol
      // per cycle and ~20 KB of stored JSONB — the two things that kept the watchlist at five
      // names. syncDailyBars refreshes the cache once a day; this only reads it.
      let bars: Bar[] = await loadBars(symbol, KEEP_BARS);
      if (bars.length === 0) {
        // Cache miss. Two ways this happens and both are normal: a fresh deploy whose boot sync
        // has not finished (the boot snapshot and the boot sync start concurrently and race), or
        // a symbol newly added to WATCH_SYMBOLS between daily syncs. Fill it on demand and retry
        // once, so the writer is self-healing rather than dependent on start-up ordering.
        console.log(`[execution] bars-cache miss for ${symbol}, syncing on demand`);
        await syncSymbolBars(symbol);
        bars = await loadBars(symbol, KEEP_BARS);
      }
      if (bars.length === 0) {
        throw new Error(`no bars for ${symbol} after an on-demand sync — is migration 008 applied?`);
      }

      const closes = bars.map((b) => b.c);
      const volumes = bars.map((b) => b.v);

      // prev_close is the last SETTLED session; a provisional bar for today (from a mid-day sync)
      // is not a close. last is the live price when there is one.
      const settled = bars.filter((b) => b.t.slice(0, 10) < today).map((b) => b.c);
      const livePrice = live.get(symbol);
      const last = livePrice ?? closes[closes.length - 1] ?? 0;
      const prevClose = livePrice !== undefined
        ? (settled[settled.length - 1] ?? last)
        : (closes[closes.length - 2] ?? last);
      if (!(last > 0)) throw new Error(`non-positive last price for ${symbol}`); // never write a zero price

      const asset = await alpaca.trading.assets.getV2AssetsSymbolOrAssetId({
        symbolOrAssetId: symbol,
      });

      const fmForecast = await callForecaster(symbol, closes);

      symbolSnapshots[symbol] = {
        last,
        prev_close: prevClose,
        bars_1d: bars.slice(-SNAPSHOT_BAR_TAIL),
        ma20: ma(closes, 20),
        ma50: ma(closes, 50),
        ma200: ma(closes, 200),
        atr_14: atr14(bars),
        realized_vol_20d: realizedVol20d(closes),
        iv_rank: null,
        volume_z_20d: volumeZ20d(volumes),
        adv_20d: adv20d(volumes),
        tradable: asset.tradable,
        shortable: asset.shortable,
        halted: asset.status !== 'active',
        fm_forecast: fmForecast ?? null,
        ...(setupsBySymbol.has(symbol) ? { screen_setups: setupsBySymbol.get(symbol) } : {}),
      };
    } catch (err) {
      console.error(`[execution] snapshot error for ${symbol}`, err);
      reportIfAlpacaAuth('market data', err);
      missing.push(symbol);
    }
  }

  const snapshot = MarketSnapshot.parse({
    schema_version: 1,
    as_of: new Date().toISOString(),
    session,
    regime: {
      vix,
      vix_source: 'FRED:VIXCLS',
      vix_as_of,
      vix_stale_days,
    },
    symbols: symbolSnapshots,
    data_quality: {
      feed: 'sip',
      missing,
      stale: [],
    },
    macro_context: macroCtx,
  });

  const inputHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex');

  await pool.query(
    `INSERT INTO market_snapshots (as_of, session, input_hash, snapshot)
     VALUES ($1, $2, $3, $4)`,
    [snapshot.as_of, snapshot.session, inputHash, JSON.stringify(snapshot)],
  );

  console.log(
    `[execution] snapshot written: ${symbols.length - missing.length}/${symbols.length} symbols, ` +
      `${live.size} live price(s), session=${session}`,
  );

  await pruneOldSnapshots();
}
