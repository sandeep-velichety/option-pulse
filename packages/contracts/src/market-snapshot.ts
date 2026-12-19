import { z } from "zod";

const Bar = z.object({
  t: z.string(),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
  v: z.number(),
});

const FmForecast = z.object({
  point: z.number(),
  q10: z.number(),
  q90: z.number(),
  horizon_days: z.number().int().positive(),
});

const CryptoHeadline = z.object({
  title: z.string(),
  source: z.string(),
  published_at: z.string(),
  sentiment: z.enum(['positive', 'negative', 'neutral']).nullable(),
});

const MacroContext = z.object({
  fear_greed_index: z.number().int().min(0).max(100).nullable(),
  fear_greed_label: z.string().nullable(),
  fear_greed_as_of: z.string().datetime().nullable(),
  crypto_headlines: z.array(CryptoHeadline).optional(),
});

const SymbolSnapshot = z.object({
  last: z.number(),
  prev_close: z.number(),
  bars_1d: z.array(Bar),
  ma20: z.number().nullable(),
  ma50: z.number().nullable(),
  ma200: z.number().nullable(),
  atr_14: z.number().nullable(),
  realized_vol_20d: z.number().nullable(),
  iv_rank: z.number().nullable(),
  volume_z_20d: z.number().nullable(),
  adv_20d: z.number().nullable(),
  tradable: z.boolean(),
  shortable: z.boolean(),
  halted: z.boolean(),
  // Populated by services/forecaster (TimesFM sidecar) when running.
  // Null when the forecaster is not available; specialists must handle both cases.
  fm_forecast: FmForecast.nullable().optional(),
  // Day-trader setups that put this name on today's candidate list (execution's morning screen).
  // Absent for watchlist and held names that did not come from the screen.
  screen_setups: z.array(z.string()).optional(),
});

export const MarketSnapshot = z.object({
  schema_version: z.literal(1),
  as_of: z.string().datetime(),
  session: z.enum(["pre", "open", "post", "closed"]),
  regime: z.object({
    vix: z.number(),
    vix_source: z.literal("FRED:VIXCLS"),
    vix_as_of: z.string().datetime(),
    vix_stale_days: z.number().int().nonnegative(),
  }),
  symbols: z.record(z.string(), SymbolSnapshot),
  data_quality: z.object({
    feed: z.enum(["sip", "iex"]),
    missing: z.array(z.string()),
    stale: z.array(z.string()),
  }),
  macro_context: MacroContext.optional(),
});

export type MarketSnapshot = z.infer<typeof MarketSnapshot>;
export type MacroContext = z.infer<typeof MacroContext>;
