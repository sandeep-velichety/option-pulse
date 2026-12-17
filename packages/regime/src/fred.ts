/**
 * Fetches the macro series `scoreMacroRegime` needs from FRED.
 *
 * WHY THIS FILE EXISTS: `packages/regime` was written, tested (44 tests) and then never called.
 * `morning-brief.ts` passed `macro: null`, so every brief since the feature shipped has carried
 * "Macro regime unavailable". The warning text said "Check FRED_API_KEY", which blamed
 * configuration for what was actually a missing fetch — and sent the operator to re-check a key
 * that was already set on `execution`. Wiring this up is the fix; the warning wording is fixed too.
 *
 * All three series are free and need only a FRED key:
 *   T10Y2Y        10y-2y term spread, daily, inverted curve = recession signal
 *   BAMLH0A0HYM2  ICE BofA US high-yield option-adjusted spread, daily, the credit-stress leg
 *   VIXCLS        CBOE VIX close, daily
 *
 * NOT fetched: TLT closes. TLT is an ETF, not a FRED series, and the only price source in this
 * system is Alpaca — whose credential control-plane must never hold (see the hard invariant in
 * CLAUDE.md). The momentum leg is therefore absent and `scoreMacroRegime` runs on three of four
 * legs, weight 7 of 8. That is well past MIN_INPUTS, so the regime scores normally. To restore the
 * leg, add TLT to WATCH_SYMBOLS so `execution` caches its bars, then read them from `daily_bars`
 * here — a DB read, not a broker call.
 */

const FRED_BASE = 'https://api.stlouisfed.org/fred/series/observations';

/** Enough history for the percentile windows in macro.ts (MACRO_LOOKBACK) with room to spare. */
export const FRED_OBSERVATION_DAYS = 400;

export interface FredSeriesResult {
  /** Oldest → newest, with FRED's "." missing marker mapped to null rather than 0. */
  values: Array<number | null>;
  /** The newest observation date, for staleness reporting. */
  asOf: string | null;
}

/**
 * One series, oldest → newest. Throws on transport or HTTP failure so the caller can decide
 * whether a partial regime is still worth scoring — swallowing it here would turn a fetch outage
 * into a silently neutral regime, which is the failure mode score.ts exists to avoid.
 */
export async function fetchFredSeries(
  seriesId: string,
  apiKey: string,
  days: number = FRED_OBSERVATION_DAYS,
  fetchImpl: typeof fetch = fetch,
): Promise<FredSeriesResult> {
  const start = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const url =
    `${FRED_BASE}?series_id=${encodeURIComponent(seriesId)}&api_key=${encodeURIComponent(apiKey)}` +
    `&file_type=json&observation_start=${start}&sort_order=asc`;

  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`FRED ${seriesId}: HTTP ${res.status}`);
  const json = (await res.json()) as { observations?: Array<{ date: string; value: string }> };
  const obs = json.observations ?? [];
  if (obs.length === 0) throw new Error(`FRED ${seriesId}: no observations`);

  const values: Array<number | null> = [];
  let asOf: string | null = null;
  for (const o of obs) {
    // FRED marks a missing observation with "." — a holiday, not a zero. Mapping it to 0 would
    // drag every percentile and make a market holiday look like a VIX collapse.
    const n = o.value === '.' ? null : Number(o.value);
    values.push(Number.isFinite(n as number) ? (n as number) : null);
    if (o.value !== '.') asOf = o.date;
  }
  return { values, asOf };
}

export interface MacroFetchResult {
  series: { termSpread?: Array<number | null>; creditSpread?: Array<number | null>; vix?: Array<number | null> };
  /** Series that could not be fetched, with the reason. The caller surfaces these as warnings. */
  failures: string[];
  asOf: string | null;
}

/**
 * All three series, fetched concurrently. A single failure does NOT abort: `scoreMacroRegime`
 * needs only MIN_INPUTS legs, so two of three still yields a real reading, and reporting the gap
 * is better than reporting nothing. Returns the failures so the brief can name them.
 */
export async function fetchMacroSeries(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MacroFetchResult> {
  const ids = [
    ['termSpread', 'T10Y2Y'],
    ['creditSpread', 'BAMLH0A0HYM2'],
    ['vix', 'VIXCLS'],
  ] as const;

  const settled = await Promise.allSettled(
    ids.map(([, id]) => fetchFredSeries(id, apiKey, FRED_OBSERVATION_DAYS, fetchImpl)),
  );

  const series: MacroFetchResult['series'] = {};
  const failures: string[] = [];
  let asOf: string | null = null;

  settled.forEach((r, idx) => {
    const entry = ids[idx];
    if (!entry) return;
    const [key, id] = entry;
    if (r.status === 'fulfilled') {
      series[key] = r.value.values;
      if (r.value.asOf && (asOf === null || r.value.asOf > asOf)) asOf = r.value.asOf;
    } else {
      failures.push(`${id}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
    }
  });

  return { series, failures, asOf };
}
