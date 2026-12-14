# Alpaca market-data tiers and options capabilities as hard constraints (verified 2026-12-05)

**Scope note on dating:** All Alpaca documentation pages below were fetched on
2026-12-05 from `docs.alpaca.markets` (the `/us/` locale, which is the current
default) and reflect the docs as published on that date. Alpaca's changelog
index was also checked on 2026-12-05. Where a figure comes from a secondary
source (forum, third-party, vendor marketing) it is labelled **SECONDARY**.
Alpaca does not date-stamp most of its doc pages, so "current as of 2026-12-05"
means "that is what the live page said", not "Alpaca asserts this is a 2026
revision."

---

## Q1. Is free-tier intraday minute/5-minute bar data SIP or IEX? (historical vs real-time, stated separately)

### Takeaway
**Real-time streaming on the free (Basic) plan is IEX-only — full stop.**
**Historical bars on the free plan are different and much better: free accounts
can query full consolidated SIP bars, including 1-minute and 5-minute bars,
provided the request's `end` timestamp is at least 15 minutes in the past.**
These are two separate constraints and conflating them is the main trap.

### Cited Findings

**Real-time (streaming / "latest" endpoints) — IEX only on free:**
- Basic plan "Real-time market coverage" for equities is listed as **"IEX"**, and the page says "for equities only the IEX exchange"; Algo Trader Plus is listed as **"All US Stock Exchanges"** — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- "Our free market data offering includes live data only from the IEX exchange" — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- The Basic plan "only includes limited real-time data"; Algo Trader Plus "includes complete market coverage for stocks and options as well" — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- The "latest"/snapshot endpoints require a subscription to use the SIP feed; without one the default feed for latest data is IEX — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- Attempting SIP on a latest endpoint without a subscription returns `{"code":42210000,"message":"subscription does not permit querying recent SIP data"}` — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- Three real-time stream feeds exist: `v2/sip` = "the SIP (Securities Information Processor) feed", `v2/iex` = "the IEX (Investors Exchange) feed", `v2/delayed_sip` = "a 15-minute delayed SIP feed". Also listed: `v1beta1/boats`, `v1beta1/overnight`. "Any attempt to access a data feed not available for your subscription will result in an error during authentication." — [Alpaca, Real-time Stock Data](https://docs.alpaca.markets/us/docs/real-time-stock-pricing-data)
- The real-time page does **not** state which subscription each stream feed requires; it only says mismatches fail at authentication — [Alpaca, Real-time Stock Data](https://docs.alpaca.markets/us/docs/real-time-stock-pricing-data)

**Historical bars — SIP available free with a 15-minute embargo:**
- Basic plan "Historical data limitation" = **"latest 15 minutes"**; Algo Trader Plus = **"no restriction"** — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- For historical queries the `end` parameter must be at least 15 minutes old to query SIP data without a subscription; querying SIP trades/quotes inside the last 15 minutes requires Algo Trader Plus — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- For historical queries the `feed` parameter switches between IEX and SIP; the default `feed` is the best one available for the user's subscription — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- Alpaca's own FAQ worked example (AAPL, 2023-09-29) shows IEX recording **far fewer trades** than the SIP total for the same window — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- Historical equity timeframe is **"Since 2016"** on both Basic and Algo Trader Plus — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- **SECONDARY** (corroborating, Alpaca community forum): free subscribers can access full-market SIP quotes, trades and bars as long as the data is less recent than 15 minutes, and that data is identical to the paid plan's — [Alpaca forum](https://forum.alpaca.markets/t/solutions-for-getting-bars-missing-due-to-15-minute-historical-delay/8913)

### Inferences
- An opening-range strategy that computes the 09:30–09:35 ET high/low does **not** need the $99 plan to get a *true consolidated* range: at ~09:50 ET the free plan can request `feed=sip` 1-min or 5-min bars with `end` = 09:35 and receive full-tape bars. The cost is latency (≥15 min), not fidelity.
- Conversely, any decision that must be made *inside* the first 15 minutes on free data is necessarily IEX-only, i.e. a ~5%-of-volume sample (see Q3).
- `delayed_sip` as a **stream** feed (documented) means a free account can also receive a continuously-streaming 15-minute-delayed consolidated tape rather than polling REST, which is architecturally cheaper for many symbols. The docs do not explicitly confirm `delayed_sip` is available on the Basic plan — that is the inference, not a documented statement.

### Gaps
- Alpaca's docs do not state in one place whether the 15-minute SIP embargo applies to the **bars** endpoint specifically, or only to trades/quotes/latest endpoints. The plan table's "Historical data limitation: latest 15 minutes" is generic; the FAQ's explicit wording is about trades/quotes. Treat "bars are also embargoed 15 min on SIP" as strongly implied but not quoted verbatim for bars.
- `delayed_sip` is not mentioned anywhere in the Market Data FAQ, and the plan comparison table does not list it as a Basic-plan entitlement. **Not documented** whether it is free.
- The historical-bars API reference page for the `feed` enum could not be retrieved (`docs.alpaca.markets/reference/stockbars-1` returned 404 on 2026-12-05), so the exact allowed `feed` values for the **historical** endpoint (in particular whether `delayed_sip` is accepted there) are **not documented** in anything I could fetch.

---

## Q2. Current market-data subscription plans, prices, and contents

### Takeaway
Two Trading-API plans: **Basic (free, default for both paper and live)** and
**Algo Trader Plus ($99/month)**. Basic = IEX real-time equities + indicative
options + SIP history delayed 15 min + 200 req/min + 30 streaming symbols.
Algo Trader Plus = all US exchanges real-time + OPRA + no history embargo +
10,000 req/min + unlimited streaming symbols.

### Cited Findings
- "The **Basic** plan serves as the default option for both Paper and Live trading accounts" — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- Equities: Basic is **free**; Algo Trader Plus is **$99 per month** — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)

**Equities (Trading API) plan table, as published:**

| Item | Basic | Algo Trader Plus |
|---|---|---|
| Price | Free | $99 / month |
| Real-time market coverage | IEX exchange only | All US Stock Exchanges |
| WebSocket symbol subscriptions | 30 symbols | Unlimited |
| Historical timeframe | Since 2016 | Since 2016 |
| Historical data limitation | latest 15 minutes | no restriction |
| Historical API calls | 200 / min | 10,000 / min |

— [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)

**Options (Trading API) plan table, as published:**

| Item | Basic | Algo Trader Plus |
|---|---|---|
| Real-time feed | Indicative Pricing Feed | OPRA Feed |
| WebSocket subscriptions | 200 quotes | 1,000 quotes |
| Historical data limitation | latest 15 minutes | no restriction |
| Historical API calls | 200 / min | 10,000 / min |

— [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)

- On the consolidated feed's completeness: "The synergy of these two sources ensures comprehensive market coverage, encompassing 100% of market volume" (referring to the CTA and UTP streams that make up the SIP) — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- Broker API standard plans are a separate ladder: "similar to the free plan all the standard plans are real time IEX or 15 mins delayed SIP", with RPM from 1,000 (Standard) to 10,000 (StandardPlus10000) — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- `alpaca.markets/data` (the marketing page) lists only Broker API vs Trading API coverage and **no prices**; Trading API includes US stocks (incl. 24/5), options, crypto and news, but not global stocks, FX or fixed income — [Alpaca, Market Data product page](https://alpaca.markets/data)
- **SECONDARY**: Alpaca Elite advertises a free Algo Trader Plus subscription for personal use with a $100k account deposit — [Alpaca Elite](https://alpaca.markets/elite)
- Changelog entries dated **December 4th, 2026** ("New \"delayed_xlon\" feed on v3 latest stock endpoints"), **December 2nd, 2026** ("Event contract orders on order and position endpoints") and **December 1st, 2026** ("Watchlists can hold US option contracts") confirm the docs are actively maintained through the first week of December 2026 — [Alpaca changelog](https://docs.alpaca.markets/us/changelog)

### Inferences
- The $99 figure is on Alpaca's own doc page, so it is primary, not inferred. I found no Alpaca-published statement of a price change in 2025–2026.
- The changelog mentions a **v3** latest-stock endpoint family (`delayed_xlon` on "v3 latest stock endpoints"), which implies a v3 data API exists alongside v2. The plan tables and FAQ I read describe v2 feeds. The relationship between v3 endpoints and the Basic/Algo Trader Plus entitlements is **not documented** in what I fetched.

### Gaps
- No Alpaca page I could fetch states an annual/discounted price, a mid-tier between Free and $99, or per-asset-class à-la-carte options data pricing. If such a tier exists it is **not documented** on the pages above.
- Changelog pagination: Alpaca's changelog index showed only page 1 of 21 (all entries from late 2026). I did not page back far enough to confirm or rule out 2025 entries about data plans, options levels or order types. **Not verified.**

---

## Q3. CRITICAL: Does IEX-only free data materially distort a 5-minute opening-range high/low?

### Takeaway
IEX is roughly **4–5% of US consolidated volume** (IEX's own Q3 2026 numbers:
4.3% overall, 5.3% intraday). An opening-range high/low built from IEX-only
real-time data is a ~5% sample of the tape taken in the single most volatile,
most fragmented five minutes of the session, so it will systematically
**understate the true consolidated range** — extreme prints that occurred only
on other venues are simply absent. **However, this is an avoidable problem on
Alpaca's free tier, not an inherent one:** the same free account can fetch the
true consolidated SIP 5-minute bars for 09:30–09:35 once 15 minutes have
elapsed (Q1). The architectural choice is therefore *fidelity vs. 15 minutes of
latency*, not *fidelity vs. $99*.

### Cited Findings
- **Overall IEX market share is 4.3% in Q3 2026 (including off-exchange trading)**, and **Overall IEX Intraday Market Share is 5.3% in Q3 2026** — both explicitly described as consolidated (on- and off-exchange). Note the page's own internal inconsistency: a footnote on those two figures reads "(As of Q2 2026.)" — [IEX, iex.io/news stats](https://iex.io/news)
- Exchange-only measures from the same IEX page, Q3 2026: **8.6%** exchange market share, **11.5%** intraday exchange market share, **13.5%** intraday S&P 500 exchange market share. These exclude off-exchange volume and are therefore ~2x the consolidated numbers and **not** the right basis for this question — [IEX, iex.io/news stats](https://iex.io/news)
- **SECONDARY** (executive statement, basis undefined): IEX's equity market share "grew from 2.75% in July 2025 to over 5% in the last half of October 2026", per Matt Weinberg of IEX; the article does not say whether this is consolidated or on-exchange — [Markets Media](https://www.marketsmedia.com/iex-is-fastest-growing-equities-exchange/)
- **SECONDARY** (IEX marketing, ETF-specific): "As of June, IEX now accounts for nearly 10% of intraday ETF volume on exchanges" — on-exchange basis, citing NYSE TAQ data for Q2 2026, article dated 2026-07-15 — [IEX](https://www.iex.io/article/etf-trading-trends)
- **SECONDARY** (IEX marketing, midpoint-specific): "IEX captured 29% of all on-exchange midpoint volume in Q2 2026" and a "35% share of on-exchange stable midpoint volume (notionally weighted) in Q2 2026" — [IEX, Dark Trading](https://www.iex.io/products/equities/dark-trading)
- Alpaca itself documents the gap qualitatively: its FAQ's AAPL example shows IEX recording far fewer trades than SIP for the same day, and it frames the SIP (CTA + UTP) as "encompassing 100% of market volume" against IEX as a single exchange — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq); [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)

### Inferences
- Mechanically, a bar's **high** is a max over trades and its **low** a min; both are order statistics of the extreme tail. Sampling ~5% of prints biases a max downward and a min upward, so an IEX-derived opening range is **narrower than truth on both sides**, not merely noisier. For a breakout rule, a too-narrow reference range produces *early and false* breakout triggers; for a stop placed at the opening-range low, it produces a stop that is too tight.
- The bias is worst exactly where an ORB strategy lives: the 09:30–09:35 window has the day's highest print rate and widest venue dispersion, and thin-liquidity names will have 5-minute windows where IEX has **few or zero** prints at all, yielding bars that are missing, stale, or built from a handful of trades.
- IEX's share has roughly doubled over 2025–2026 (2.75% → ~5%, SECONDARY), so older rules of thumb ("IEX is ~2% of volume") now understate it — but 5% is still a sample, not the tape.
- IEX's documented strength in **midpoint** volume (29–35% of on-exchange midpoint) is a further reason its print distribution is unrepresentative: it is over-weighted toward midpoint executions and under-weighted toward the aggressive, range-extending prints that set 5-minute highs and lows. This makes the understatement of range worse than a uniform-5%-sample model would suggest.
- Practical architecture consequence: for an opening-range system on a free account, use `feed=sip` historical bars with `end` ≥ 15 minutes old as the **authoritative range**, and treat the IEX real-time stream only as a low-fidelity trigger/monitor — or accept a 15-minute-delayed entry. Do not compute the authoritative opening range from IEX real-time data.

### Gaps
- **No source quantifies the error** — I found no study, Alpaca statement, or SEC/MIDAS analysis that measures how far an IEX-only 5-minute high/low deviates from the consolidated high/low. The directional argument above is my inference from IEX's volume share plus the mechanics of order statistics; the *magnitude* is **not documented**. Measuring it empirically (pull both `feed=iex` and `feed=sip` 5-minute bars for 09:30–09:35 over a few hundred symbol-days and diff the highs/lows — both are available free) would settle it cheaply and is the recommended next step.
- I could not retrieve an **independent** (SEC MIDAS or Cboe) consolidated market-share figure for IEX in 2026. `cboe.com/us/equities/market_statistics/` returned only navigation chrome with no data tables. All consolidated share figures above are **company-reported by IEX**, and the IEX page's own Q3/Q2 footnote inconsistency is unresolved.

---

## Q4. Rate limits that would constrain polling many symbols every 1–5 minutes

### Takeaway
Two separate limits: **Market Data API 200 requests/min on Basic** (10,000/min
on Algo Trader Plus), and **Trading API 200 requests/min per account**, which a
market-data subscription does **not** raise. Real-time streaming on Basic is
capped at **30 equity symbols** and **200 option quote** subscriptions.

### Cited Findings
- Historical API calls, equities and options: **"200 / min"** on Basic, **"10,000 / min"** on Algo Trader Plus — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- WebSocket subscriptions, equities: **"30 symbols"** on Basic, **"Unlimited"** on Algo Trader Plus. Options: **"200 quotes"** on Basic, **"1,000 quotes"** on Algo Trader Plus — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- **SECONDARY** (Alpaca support page + Alpaca staff forum posts, consistent with each other): the **Trading API** limit is **200 requests per minute per account**, applies to both `api.alpaca.markets` and `paper-api.alpaca.markets`, returns HTTP 429 when exceeded, and all Trading API responses carry `X-Ratelimit-Limit`, `X-Ratelimit-Remaining`, `X-Ratelimit-Reset` headers. A market-data subscription raises market-data limits, **not** Trading API limits. — [Alpaca support, usage limits](https://alpaca.markets/support/usage-limit-api-calls); corroborated by [Alpaca forum](https://forum.alpaca.markets/t/429-rate-limit-exceeded-when-creating-orders/14120)
- **SECONDARY**: Alpaca support says it will increase the rate limit to 1,000 calls/min "with the understanding that the account will be updated to a non-retail account" — [Alpaca support, increase API rate limit](https://alpaca.markets/support/increase-api-rate-limit)

### Inferences
- 200 data requests/min is **not** the binding constraint for multi-symbol polling, because Alpaca's bars endpoint is **multi-symbol in one request** (`/v2/stocks/bars?symbols=A,B,C,...`). A universe of hundreds of symbols is one or a few paginated calls per cycle, so a 1-minute polling loop over a large watchlist fits comfortably inside 200/min.
- The real binding free-tier constraint for *real-time* work is the **30-symbol WebSocket cap**, not the REST rate limit. A free account cannot stream a 200-name universe in real time at all.
- The Trading API's 200/min per account shares no budget with data, but it does cap order-submission + order-status + position polling combined; a system that polls order status per open order every few seconds can exhaust it independently of data load.

### Gaps
- I could not fetch an official Trading-API rate-limit **documentation** page: `docs.alpaca.markets/us/docs/rate-limit`, `/docs/rate-limit` and `/us/docs/api-rate-limit.md` all returned 404 on 2026-12-05. The live doc path is likely `docs.alpaca.markets/docs/rate-limits` (seen in search results) but I did not successfully retrieve it. The 200/min Trading API figure is therefore **SECONDARY only** in this note — verify against the live page before relying on it.
- Whether the 200/min data limit is enforced per API key, per account, or per IP is **not documented** in anything I fetched.

---

## Q5. Any delay/embargo on free-tier historical data

### Takeaway
Yes: a **15-minute embargo on recent SIP data**, and that is the only documented
embargo. There is no end-of-day embargo and no reduced historical depth — free
and paid both go back to 2016 for equities.

### Cited Findings
- Basic "Historical data limitation": **"latest 15 minutes"**; Algo Trader Plus: **"no restriction"** — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- Historical equity timeframe is **"Since 2016"** on *both* plans — i.e. no depth penalty for the free tier — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- The `end` parameter must be at least 15 minutes old to query SIP without a subscription; otherwise error `42210000` "subscription does not permit querying recent SIP data" — [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- Options historical data is available only **from February 2024**: "Currently we only offer historical option data since February 2024" — [Alpaca, Historical Option Data](https://docs.alpaca.markets/us/docs/historical-option-data)
- Free options **trades** are additionally delayed 15 minutes under the indicative feed (see Q7) — [Alpaca, Historical Option Data](https://docs.alpaca.markets/us/docs/historical-option-data)

### Inferences
- There is **no end-of-day or T+1 embargo** documented anywhere. Prior-session and prior-day minute bars are fully available free at full SIP fidelity, which means backtesting and overnight model fitting need no paid subscription at all. Only the live/intraday path is constrained.

### Gaps
- Whether the 15-minute window is measured from the request time or from the last SIP tick, and whether it is exactly 15:00 minutes or has slack, is **not documented**.

---

## Q6. Options trading: approval levels, what each permits, multi-leg, and paper availability

### Takeaway
Four levels (0–3). **Level 3 — including call spreads and put spreads /
multi-leg — is enabled by default on PAPER accounts with no application.**
Live accounts require an application and Alpaca approval. There is no
documented Level 4 (no naked short calls/puts).

### Cited Findings
- Levels, as published:
  - **Level 0:** options trading is disabled.
  - **Level 1:** selling covered calls and cash-secured puts; requires sufficient underlying shares and options buying power.
  - **Level 2:** Level 1 strategies plus buying calls and puts; requires sufficient options buying power.
  - **Level 3:** Level 1 and 2 strategies plus **buying call spreads and put spreads**; requires sufficient options buying power.
  — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **"In the Paper environment, options trading capability will be enabled by default."** Users who do not want it can disable it in the Trading Dashboard under **Account > Configure** — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **Level 4 is not mentioned** on the Options Trading page — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **SECONDARY**: Alpaca's blog announcing Level 3 states that all paper trading accounts automatically have access to Level 3 strategies, and that applications are needed only for live trading — [Alpaca blog, Multi-Leg (Level 3) Options Trading](https://alpaca.markets/blog/level-3-options-trading-now-available-with-alpacas-trading-api/)
- **SECONDARY**: Alpaca's own tutorial references multi-leg spreads, straddles and strangles through the Trading API — [Alpaca Learn, How to trade options with Alpaca](https://alpaca.markets/learn/how-to-trade-options-with-alpaca)
- **Stale-docs warning:** older doc versions (`/v1.1/` and earlier) describe only Levels 1 and 2 and a manual approval process, and older support pages list Level 3 as "coming soon". Those pages are still live and will mislead anyone who hits them via search — compare [v1.1 Options Trading](https://docs.alpaca.markets/v1.1/docs/options-trading) against the current [Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- Changelog, **December 1st, 2026**: "Watchlists can hold US option contracts" — [Alpaca changelog](https://docs.alpaca.markets/us/changelog)

### Inferences
- Level 3's documented ceiling is *debit* spreads ("buying call spreads and put spreads"). The absence of any level permitting naked short calls or uncovered puts means **short-premium strategies beyond covered calls / cash-secured puts are not available at any documented level**, which is a hard design constraint, not a paper-account artifact.
- Because paper gets Level 3 by default while live requires approval, a strategy developed and validated on paper can be **un-deployable** on the same credentials until an application clears. Any build plan should treat live options level as an external dependency with lead time.

### Gaps
- The exact multi-leg request shape (the `legs` array, order-class name for multi-leg, max leg count, ratio spread support) is **not documented** on the Options Trading page I fetched; it says only that Level 3 covers spreads. Whether straddles/strangles are submittable as a single multi-leg order or must be legged in separately is **not documented** there (the Learn article implies single-order multi-leg but is secondary).
- Whether paper Level 3 can be *raised* beyond 3, or whether paper enforces buying-power rules identically to live, is **not documented**.

---

## Q7. Options market data: chains, quotes, Greeks, open interest — which tier, what price

### Takeaway
Options data exists free, but the free feed is **"indicative pricing"** — quotes
are *derived from* OPRA rather than being real OPRA quotes, and free trades are
15 minutes delayed. Real OPRA consolidated BBO requires Algo Trader Plus
($99/mo). History only goes back to **February 2024**. Greeks are documented;
**open interest is not documented**.

### Cited Findings
- Available data: "historical US option contract bars, trades, quotes, **Greeks**, and chain snapshots"; the page defers endpoint detail to the API Reference — [Alpaca, Historical Option Data](https://docs.alpaca.markets/us/docs/historical-option-data)
- **Indicative feed (free):** quotes are "derivatives of OPRA data", **not** actual OPRA quotes; **trades are delayed 15 minutes** — [Alpaca, Historical Option Data](https://docs.alpaca.markets/us/docs/historical-option-data)
- **OPRA feed:** the consolidated best bid and offer (BBO) feed, **available only to subscribed users** — [Alpaca, Historical Option Data](https://docs.alpaca.markets/us/docs/historical-option-data)
- Plan table confirms: Basic options real-time feed = "Indicative Pricing Feed", Algo Trader Plus = "OPRA Feed"; Basic 200 WebSocket quote subscriptions vs 1,000; Basic 200 historical calls/min vs 10,000; Basic historical limitation "latest 15 minutes" — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)
- **"Currently we only offer historical option data since February 2024."** — [Alpaca, Historical Option Data](https://docs.alpaca.markets/us/docs/historical-option-data)
- Price: there is no separate options-data SKU; options data is bundled into the same Basic (free) / Algo Trader Plus ($99/mo) plans — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api)

### Inferences
- "Quotes are derivatives of OPRA data, not actual OPRA quotes" is doing a lot of work: a free-tier options bid/ask is a *modelled or indicative* price, so any free-tier sizing, spread-width or slippage estimate for options is built on a synthetic quote. For an automated system that must price a spread before submitting it, this is a materially harder constraint than the equity IEX/SIP split, where at least the free historical data is the real tape.
- February 2024 history start means **less than three years** of options history as of late 2026 — too short for regime-aware backtesting of options strategies across a full cycle.

### Gaps
- **Open interest is not documented** on the Historical Option Data page. Whether Alpaca exposes OI at all, and on which tier, is **not documented** in what I fetched — do not assume it exists.
- Implied volatility is **not mentioned** on that page either (Greeks are). Whether IV is returned alongside Greeks on snapshots, and whether Greeks are available on the **free** indicative feed or only with OPRA, is **not documented** — the page lists Greeks as queryable data without assigning them to a tier. This is load-bearing if the design needs delta-based strike selection on a free account.
- The option-chain snapshot endpoint's filtering capability (by expiry, strike range, delta) is **not documented** on the page I fetched.

---

## Q8. Documented restrictions on options order types — brackets, stops, OCO/OTO, trailing stops

### Takeaway
**Options support only `market`, `limit`, `stop`, `stop_limit`, and `stop` /
`stop_limit` are restricted to single-leg orders.** Alpaca's options docs and
its order-types page **do not list bracket, OCO, OTO or trailing-stop as
supported for options** — those sections are written for equities. Trailing
stop is explicitly single-order-only. Treat "bracket orders work for options"
as **unsupported-by-documentation**, and the same caution that already applied
to crypto applies here.

### Cited Findings
- Options order validations, verbatim: **"`type` must be `market`,`limit`,`stop` or ,`stop_limit`"** (typo is Alpaca's), with stop types limited to single-leg orders; **"`time_in_force` must be `day` or `gtc`"**; **"`extended_hours` must be `false` or not populated"**; `qty` must be a whole number; `notional` must not be populated — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- The Options Trading page **does not mention** bracket, OCO, OTO, trailing stop, or any advanced order class — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- On the Orders page's asset-class support table, **Options** shows market / limit / stop / stop-limit = Yes, TIFs GTC and DAY, with IOC, FOK, OPG, CLS **not supported**. The order-class columns (bracket, OCO, OTO, trailing stop) are documented generically and the table **does not state options support for them**; single-leg vs multi-leg is not distinguished — [Alpaca, Orders at Alpaca](https://docs.alpaca.markets/us/docs/orders-at-alpaca)
- Order-class restrictions as documented (written in equities terms):
  - **Bracket:** "Extended hours are not supported. `extended_hours` must be "false" or omitted"; TIF must be `day` or `gtc`.
  - **OCO:** only exit orders are supported, and the type "must always be "limit"".
  - **OTO:** "Like bracket orders, order replacement is not supported yet."
  - **Trailing stop:** **"Trailing stop orders are currently supported only with single orders."** TIF `day` or `gtc` only, and "Trailing stop will not trigger outside of the regular market hours."
  — [Alpaca, Orders at Alpaca](https://docs.alpaca.markets/us/docs/orders-at-alpaca)
- Crypto, for contrast (confirms the existing system's finding): "For Crypto Trading, Alpaca only supports `gtc`, and `ioc`", and crypto **stop orders are not supported** under either TIF — [Alpaca, Orders at Alpaca](https://docs.alpaca.markets/us/docs/orders-at-alpaca)

### Inferences
- The project's equity bracket-order pattern **does not transfer to options as documented**. The documented substitute is a single-leg `stop` or `stop_limit` exit submitted separately, which means the system must own the exit lifecycle (submit-on-fill, cancel-on-exit, reconcile) in application code rather than delegating it to Alpaca — exactly the work the equity bracket currently saves.
- Because stop and stop_limit are explicitly single-leg-only, a **multi-leg spread position has no documented native protective stop at all**. Risk management for spreads must be synthetic (monitor + market/limit close), which also means it is subject to the Trading API's 200/min budget and to the free tier's indicative-quote problem from Q7.
- `extended_hours` must be false and IOC/FOK/OPG/CLS are unsupported for options, so there is no documented way to participate in opening or closing auctions with options, and no immediate-or-cancel semantics for aggressive fills.

### Gaps
- Alpaca does **not publish an explicit negative statement** such as "bracket orders are not supported for options". The finding above is "absent from the supported list on both the options page and the orders page", which is strong but is an argument from silence. **Recommended:** empirically submit a bracket-class option order against `paper-api.alpaca.markets` and record the rejection message — one API call settles it definitively, the way the crypto bracket limitation was discovered.
- Whether the multi-leg order class accepts a `stop`/`stop_limit` leg at all, or only `market`/`limit`, is **not documented** beyond "stop types limited to single-leg".

---

## Q9. 0DTE / short-dated restrictions, and assignment/exercise handling in paper

### Takeaway
**No 0DTE or short-dated restriction is documented anywhere** I looked. Exercise
and assignment are handled, with specific paper-account quirks: non-trade
activities (exercise, assignment, expiry) only appear in the Activities endpoint
**the next day** on paper, and **assignments never arrive over WebSocket** on
any account — they must be polled via REST.

### Cited Findings
- The Options Trading page **sets no 0DTE or short-dated restriction**; its only date default is for contract lookups, where `expiration_date_lte` defaults to next weekend — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **Auto-exercise:** absent an instruction, Alpaca exercises a contract that is in the money "by at least $0.01 USD" at expiry — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **Forced liquidation:** if the account lacks buying power to exercise, Alpaca sells out the position **within one hour before expiry** — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **Exercise endpoint:** `POST /v2/positions/{symbol_or_contract_id}/exercise`, processed immediately, and it exercises **all** available held shares of the contract (no partial). **"Exercise requests submitted between market close and midnight will be rejected."** Do-not-exercise instructions require contacting support — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **Assignment:** **"Options assignments are not delivered through websocket events."** Assignment activity must be found by polling the REST API, because WebSocket support for these non-trade activities is not available — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- **Paper specifics:** **"On PAPER NTAs are synced at the start of the following day."** Balances and positions update instantly on paper, but non-trade activities surface in the Activities endpoint only the next day — [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)

### Inferences
- The combination of "assignments are not pushed over WebSocket" + "paper NTAs sync next day" means an automated system **cannot learn about an assignment in paper on the day it happens** via activities. It must reconcile from positions/balances (which do update instantly) and treat the Activities endpoint as a next-day audit trail. A paper-validated assignment handler that relies on activities will behave differently in live than in paper.
- "Exercise requests between market close and midnight are rejected" plus "auto-exercise at ≥$0.01 ITM" plus "forced sell-out within one hour before expiry if buying power is short" together mean a 0DTE strategy's terminal state is largely **decided by Alpaca, not by the system**, unless the system closes positions well before the final hour. That is the practical 0DTE constraint even though no explicit 0DTE rule is documented.
- Exercise being all-or-nothing per contract removes partial-exercise as a risk-management tool.

### Gaps
- No documented position limit, contract-count cap, or day-trade restriction specific to 0DTE or weekly options. **Not documented** — not "none exists".
- Whether paper simulates **early assignment** on short legs at all (and with what probability model) is **not documented**. This matters because a paper-validated covered-call or spread strategy may never experience early assignment, so its handling path stays untested.
- Whether paper simulates options fills against the indicative feed or the OPRA feed, and therefore how realistic paper options fills are, is **not documented**.

---

## Cross-cutting notes for the architect

### Cited Findings
- The hard free-tier boundary is **real-time**, not historical: free = IEX-only live, 30 streaming symbols, indicative options quotes; free = full SIP history to 2016 with a 15-minute embargo — [Alpaca, About Market Data API](https://docs.alpaca.markets/us/docs/about-market-data-api); [Alpaca, Market Data FAQ](https://docs.alpaca.markets/us/docs/market-data-faq)
- Options and equities have **different order-type surfaces**: equities get brackets/OCO/OTO/trailing stops documented; options get only market/limit/stop/stop_limit with stops single-leg-only; crypto gets no stops and only gtc/ioc — [Alpaca, Orders at Alpaca](https://docs.alpaca.markets/us/docs/orders-at-alpaca); [Alpaca, Options Trading](https://docs.alpaca.markets/us/docs/options-trading)
- Doc-version hazard: Alpaca keeps old doc versions live at `/v1.1/` and `/v1.4.2/` paths and old support pages that contradict current behaviour (e.g. Level 3 "coming soon"). Always cite `docs.alpaca.markets/us/docs/...` without a version segment — [Alpaca, Options Trading (v1.1)](https://docs.alpaca.markets/v1.1/docs/options-trading)

### Inferences
- A free-tier intraday system is buildable if it is designed around a **15-minute-delayed consolidated view** plus a **≤30-symbol IEX real-time trigger layer**. It is not buildable as "real-time consolidated intraday across a large universe" at $0.
- The $99/month Algo Trader Plus upgrade buys exactly three things that matter here: real-time consolidated equities, unlimited streaming symbols, and real OPRA option quotes. If the strategy is options-based, the OPRA upgrade is closer to mandatory than optional, because the free options quote is explicitly indicative rather than actual.

### Gaps
- Three Alpaca doc URLs returned 404 during this research on 2026-12-05 (`/reference/stockbars-1`, `/us/docs/api-rate-limit.md`, `/us/docs/rate-limit`, `/docs/rate-limit`), so the historical `feed` enum and the official Trading-API rate-limit page remain unverified from primary sources. These should be re-checked directly before any of those details become load-bearing.
- The Alpaca changelog was only read to page 1 of 21; 2025 and earlier-2026 entries on data plans, options levels and order classes are unreviewed.
