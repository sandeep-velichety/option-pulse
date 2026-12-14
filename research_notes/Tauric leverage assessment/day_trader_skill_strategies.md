# day-trader-skill — strategy content inventory

Source: `github.com/Jakeschincariol/day-trader-skill`, cloned 2026-12-12 (single commit, 2026-10-20,
plugin version 2.0.0). Every quote below is transcribed from the repo files, path-cited.
Prose = the rule lives only in `SKILL.md` (LLM applies it judgementally). Code = the rule is in the
Python and is deterministic.

## 0. License

`LICENSE` is a verbatim MIT License, `Copyright (c) 2026 Jake Schincariol`. No NOTICE file, no
patent clause, no attribution requirement beyond "The above copyright notice and this permission
notice shall be included in all copies or substantial portions of the Software."
`.claude-plugin/plugin.json` also declares `"license": "MIT"`. Rules/thresholds themselves are facts
and not copyrightable; copying code verbatim requires the MIT notice. No constraint on reimplementing
the logic.

## 1. Repo shape

11 skill folders, each `SKILL.md` + one standard-library Python script (no deps, no pip). Total
~8,000 lines of Python, ~1,700 lines of SKILL.md. Offline unittest suite (`tests/`, 12 files) runs on
fixtures cut from real Yahoo/SEC/House Clerk data and asserts the exact numbers in the README's
worked example.

Artifact chain (files in a `trader/` folder, each skill reads the last one's output):
`scanner -> news -> entry -> exit -> timemachine -> budget -> risk -> broker`.

Key insight on prose-vs-code: **almost every numeric threshold is in Python.** The SKILL.md files are
operational wrappers (when to run which command, what to say, what never to say). The notable
judgement-only items are listed in §10.

---

## 2. trader-scanner (`scan.py`, 1,083 lines)

### 2.1 Universe builder (`scan.py universe`) — CODE
Downloads `nasdaqlisted.txt` + `otherlisted.txt` from `https://www.nasdaqtrader.com/dynamic/SymDir/`.
Ticker regex (code, line 400): `TICKER = re.compile(r"^[A-Z]{1,5}$|^[A-Z]{1,4}\.[A-Z]$")`.
Then name-based include/exclude lists (`ALWAYS_OUT`, `COMMON`, `SOFT_OUT`). SKILL.md states the
result: "On the Oct 19 2026 files this keeps 5,943." (README's reel said 5,259 from a looser ad hoc
filter.)

### 2.2 Pre-market daily scan (`scan.py daily`) — ALL FIVE SETUPS IN CODE

Liquidity filters are argparse defaults: `common(p, 5.0, 1000000)` → `--min-price 5.0`,
`--min-volume 1000000` (daily). Minimum history `MIN_DAILY_BARS = 30` daily closes. Data is Yahoo's
*spark* endpoint: **closes only, no highs/lows**, 20 symbols per request, `PAUSE = 0.3` s between
requests. Today's daily bar is excluded until the session has closed.

`find_setups(closes)` verbatim (scan.py:516-540):

```python
    c = closes
    last = c[-1]
    hi20 = max(c[-21:-1])
    ma20 = sum(c[-20:]) / 20.0
    ma20_prev = sum(c[-21:-1]) / 20.0
    run = c[-6] / c[-16] - 1
    rng5 = (max(c[-5:]) - min(c[-5:])) / last
    r = rsi(c)
    r_prev = rsi(c[:-1])
    tags = []
    if last > hi20:
        tags.append("breakout_20d")
    if run > 0.10 and rng5 < 0.05:
        tags.append("bull_flag")
    if c[-2] < ma20_prev and last > ma20:
        tags.append("reclaim_ma20")
    if r is not None and r < 30:
        tags.append("oversold")
    if r_prev is not None and r_prev < 30 and last > c[-2]:
        tags.append("oversold_bounce")
```

| setup key | exact rule (all on daily CLOSES) |
| --- | --- |
| `breakout_20d` | `last > max(c[-21:-1])` — last close strictly above every one of the 20 prior closes. A *closing*-high breakout, not an intraday-high one. |
| `bull_flag` | `(c[-6]/c[-16] - 1) > 0.10` AND `(max(c[-5:]) - min(c[-5:]))/c[-1] < 0.05`. I.e. +10% over the 10 sessions ending 5 sessions ago, then the last 5 closes inside a 5% band (denominator = the last close). |
| `reclaim_ma20` | `c[-2] < mean(c[-21:-1])` AND `c[-1] > mean(c[-20:])` — crossed back above a 20-day SMA (each close compared to its own trailing SMA). |
| `oversold` | Wilder RSI(14) `< 30`. |
| `oversold_bounce` | RSI(14) computed on `c[:-1]` was `< 30` AND `c[-1] > c[-2]`. |

RSI is Wilder's, seeded with a simple average of the first 14 gains/losses, then smoothed
`ag = (ag*(n-1) + g[i]) / n`; returns `100.0` when average loss is 0 (scan.py:485-496).

Ranking: `hits.sort(key=lambda h: (-(h["price"] * (h["volume"] or 0)), h["symbol"]))` — most dollars
traded first. No scoring, no ranking by setup quality, no combination logic: a symbol simply carries
a list of tags.

### 2.3 Intraday opening-range breakout scan (`scan.py orb`) — CODE

- Opening range = `--or-minutes` default 15, i.e. `n_range = or_minutes // BAR_MIN` with `BAR_MIN = 5`
  → **the 9:30, 9:35 and 9:40 five-minute bars** (bars whose starts are 9:30/9:35/9:40; the range is
  "set" at 9:45). `--or-minutes` validated to "a multiple of 5 from 5 to 120 (15 is the classic)".
- Stage 1 (closes only, spark, 20/request), `orb_candidate`: `top = max(b["c"] for b in bars[:n_range])`,
  hit if `any(b["c"] >= top for b in bars[n_range:])`. Docstring: "Necessary for a breakout (range
  high >= any range close)."
- Stage 2 (v8 chart with real highs/lows, 1 request per candidate), `orb_hit`:
  `oh = max(b["h"] for b in rng)`, `ol = min(b["l"] for b in rng)`, then the first `k >= n_range`
  with `b["c"] > oh` (strictly above; a wick above does not count, equal does not count). Reported
  time is `b["start"] + 5 min` (the bar's CLOSE time), plus `pct_over = (close/oh - 1) * 100`.
- `MAX_CONFIRM = 200`: at most 200 stage-2 charts per scan, "the most traded first (price times
  volume so far)"; the rest are counted as `unconfirmed` and the run prints PARTIAL.
- Usability: `usable()` requires **every** 5-minute slot from 9:30 to the cutoff present and on grid
  (`len(bars) != want` → unusable); null closes dropped; off-grid live ticks dropped
  (`et.second or et.minute % BAR_MIN`); a bar counts only once `et + 5min <= cutoff`.
- Time gating (`orb_window`): refuses before the first post-range bar closes (9:50 for a 15-min
  range), after the session close, on weekends/NYSE holidays, and after `no_entries_after` from
  `trader/config.json` (default **15:30**) — "an opening-range breakout found now is expired".
  1:00 p.m. early closes hard-coded (`NYSE_EARLY_CLOSE`, 2026+2027, sourced "nyse.com, read 2026-10-13").
- orb liquidity defaults: `--min-price 5.0`, `--min-volume 0`.
- Long side only; no short/breakdown scan exists anywhere in the pack.

### 2.4 Scanner prose-only rules
- Output discipline: "Say 'matched a rule', never 'a buy', 'a winner' or 'a good trade'"; "Never
  print a P&L, a return or a profit figure"; "A hit is stale once the price has moved on."
- "The user picks one chart… Never pick for them." (no ranking/selection by the model)

---

## 3. trader-entry (`entry.py`, 960 lines)

All of the following is in `evaluate()` — CODE, a pure function.

- `INTERVALS = {"1m": 60, "5m": 300}`; default 5m. `--or-minutes` default 15; validated
  `(or_minutes * 60) % step == 0`. `n_or = or_minutes * 60 // step` (3 bars at 5m, 15 at 1m).
- Opening range from bars with `slot < n_or`:
  `{"high": max(b["h"]), "low": min(b["l"])}`; the level to beat for `orb` is
  `lvl = max(b["h"] for b in or_bars)` — **the range HIGH, from real highs** (not closes, unlike
  scanner stage 1).
- Setups: only `orb` and `level` (`--setup level --level PRICE`, e.g. a 20-day high from the
  scanner). For `level`, `first_slot = 0` (any closed bar can trigger).
- Trigger: `if b["c"] > lvl` — first completed bar whose CLOSE is strictly above. "A close exactly at
  the level is not above it." Reported time = `ampm(trig["end"])`, the bar's close time
  ("the 10:10 bar closes at 10:15 AM"). One trigger per setup per day; later closes do not reset it
  (`break` on first).
- Bar-completeness: `end_ts <= now_ts` AND Yahoo caught up — `dt >= end_ts or slot < top or now_ts >= end_ts + SETTLE`
  with `SETTLE = 60` seconds. Off-grid live ticks (`b["t"] % step`) are never bars. `GRACE = 2` s after
  a bar closes before `watch` re-fetches.
- Optional volume confirmation, **off by default** (`min_volume_x=None`):
  `avg_vol = sum(b["v"] for b in or_bars) / len(or_bars)`; the trigger bar needs
  `vx = b["v"]/avg_vol >= min_volume_x`, else it is pushed onto `thin[]` and the scan continues to
  later bars. SKILL.md adds the judgement note: "The 9:30 bar holds the opening auction, so 1.0 is
  already strict." (Illustrated in the example: at `--min-volume-x 1` the 10:10 bar is 0.60x and the
  trigger slides to 10:35 AM at 365.75, 7.98x.)
- Entry window from config: `DEFAULTS = {"no_entries_before": "09:45", "no_entries_after": "15:30"}`.
  Bars with `b["end"] < before or b["end"] > cutoff` are skipped; past the cutoff → `expired`.
  `early_cutoff()` shifts the cutoff by the same amount the close is shifted on a 1:00 p.m. day
  (15:30 → 12:30).
- Statuses: `waiting` / `triggered` / `expired` / `no-data`, with phases `pre-open`, `forming`,
  `open`, `after-cutoff`, `after-close`, `closed`.
- Long only, hard-coded `"side": "buy"`; SKILL.md: "Long side only. v2 plans longs only."
- Prose-only: "Never call an entry early because a bar looks like it will close above"; "It never
  runs /trader-broker from a background watch: nobody is there to say yes"; "If the trigger is more
  than a bar old, say that too: a late entry is a different trade" (the code does compute
  `minutes_since`, but what to do about it is left to the model).

---

## 4. trader-exit (`exit.py`, 735 lines)

`compute()` is CODE and uses `Decimal`, exact cents.

Stop rules (`parse_stop`):

| rule | formula (code) |
| --- | --- |
| `or-mid` (default for orb) | `raw = (oh + ol) / 2`, printed as "(362.18 + 354.47) / 2 = $358.325" |
| `or-low` | `raw = ol` |
| `price:X` | `raw = X` |
| `pct:X` | `raw = e * (1 - X/100)`; refuses `X >= 100` |
| `atr:K` | `raw = e - K * ATR`, `ATR_BARS = 14` |

- Default when no `--stop` given: `or-mid`, and only for an orb setup — "a %s setup has no
  opening-range stop to default to: give --stop price:X, pct:X or atr:K".
- ATR: `atr_of()` uses true range `tr = max(h-l, |h-prev_close|, |l-prev_close|)`, **simple mean of
  the last 14** intraday 5-minute bars up to the entry bar (not Wilder-smoothed); first bar of the
  session uses `h - l` ("no overnight gap"); with fewer than 14 it averages all of them and says so;
  refuses with fewer than 3 bars.
- Rounding: `stop = floor_cents(raw)` — always AWAY from the entry (down for a long).
  `risk = e - stop`. Target: `cents(e + target_param * risk)`, rounded half up.
- **Target default is `2R`** in code (`parse_target(a.target or "2R")`), accepting `1R`, `1.5R`,
  `price:X`. (The README's reel uses `--target 1R` explicitly; 1R is not the default.)
- `reward_risk = ((target - e) / risk)` quantised to 2dp.
- Refusals (code, with reasons): stop at/above entry; stop <= $0; target at/below entry;
  `MIN_RISK_PCT = Decimal("0.05")` — risk under **0.05 % of the entry price** is "too tight to
  survive the spread, normal wiggle would stop you out. Widen it."; an untriggered `entry.json`
  without `--entry`; a short (`side != buy`).
- Flat-by: `DEFAULTS = {"flat_by": "15:55", "min_reward_risk": 1.0}`. On an early close it moves up by
  the same 3 hours (15:55 → 12:55). An entry at or after flat-by is refused: "there is no time left to
  hold it".
- `min_reward_risk` is read here but only *reported*: "a note here, trader-risk enforces it".
- Prose-only: "Never move a stop further from the entry once the trade is on"; "The stop and the
  target are set before the entry, never after"; "never widens a stop to make a plan pass".
  (No trailing stop, no partial scale-out, no break-even move anywhere in the pack.)

---

## 5. trader-timemachine (`timemachine.py`, 956 lines)

### 5.1 Resampling method — CODE
It is a **time-of-day-stratified IID bootstrap of single bars with a ±2-bar slot window**, not a
block bootstrap and not a permutation test.

- Pool construction (`build_pool`): only sessions **strictly before** the plan's date with all
  `SESSION_BARS = 78` bars (9:30–16:00). Half days, gapped days and today are discarded
  (`full_sessions`). `MIN_SESSIONS = 20` or it refuses.
  For each slot `i` in 1..77 and each past session: `(o/pc, h/pc, l/pc, c/pc)` where `pc = D[i-1]["c"]`
  — four ratios of the bar to the *previous bar's close*.
- One replay (`simulate`): start at the plan's entry price, then for each remaining bar `i`:
  ```python
  def slot(rng, i):
      return i if window == 0 else min(SESSION_BARS - 1, max(1, i + rng.randint(-window, window)))
  ...
  o, h, l, c = choice(pool[slot(rng, i)])
  hi, lo, cl = p * h, p * l, p * c
  ```
  So the randomised objects are (a) which time-of-day slot to borrow from, uniform on `i ± window`
  (`--window` default **2** bars = ±10 minutes), and (b) which past session's bar at that slot,
  uniform (`random.choice`).
- **Autocorrelation is NOT preserved.** Each bar is drawn independently; there is no block of
  consecutive bars, no conditioning on the previous draw, no momentum/mean-reversion structure. What
  *is* preserved is (i) the intraday volatility smile (bars are drawn from the same time of day, ±10
  min) and (ii) the within-bar OHLC shape of real bars. Path dependence enters only through the
  compounding of `p` and the stop/target check.
- Fill logic: stop checked before target in every bar — "a bar that touches both counts as the stop
  (the conservative call)". Long: `if lo <= stop: "stop" elif hi >= target: "target"`.
- Outcomes: `target` / `stop` / `close` ("neither", still open at `--until`, default 16:00, or 13:00
  on an early-close day). `green` = target first OR above entry at `--until`.
  `R = r_target if target else -1.0 if stop else (p - entry)/risk`. Docstring: "A gap through the stop
  still counts -1R here; a real fill can be worse."
- **No costs, no slippage, no commission, no spread, no partial fills, no borrow.** A repo-wide grep
  for `slippage|commission|fee|spread` returns only trader-exit's 0.05 % minimum-risk guard. The only
  cost acknowledgement anywhere is prose: "A stop is a plan, not a guarantee."
- Determinism: `random.Random(seed)`, `--seed` default **19**, `--replays` default **10000**
  (1..1,000,000 allowed). Fan chart = a **second** run of `BAND_PATHS = 2000` paths with the same seed,
  close-to-close only; `BAND_Q = (0.05, 0.25, 0.5, 0.75, 0.95)`; `SAMPLE_PATHS = 160` paths kept;
  `HIST_BINS = 24` between the 1st and 99th percentile. Percentile helper is the crude
  `pct(a, q) = a[min(len(a)-1, int(q*len(a)))]`.
- Data: one request, `range=60d&interval=5m`. 5-minute only ("Yahoo keeps 60 days of 5-min bars but
  only about 7 days of 1-min bars, too few sessions for a fair pool").

### 5.2 The historical replay (`history_replay`) — CODE
The same rule re-run on every past full session in the pool (≈59 sessions):
entry = first bar `i` in `n..last` with `D[i]["c"] > oh` (n = `or_minutes // 5`), entry price =
`round(D[kk]["c"], 2)`, stop from `rule_stop` (`or_mid` → `cents_away((oh+ol)/2)`), target =
`e + target_r * risk`, then bar by bar stop-before-target, else the close at `--until`. One symbol per
run; **no cross-sectional backtest exists** — there is no tool that runs the setup over many symbols.
`resolve_rule` reverse-engineers the stop rule from the plan (`or_mid`, `or_low`/`or_high`, else
`pct` of entry) and skips history entirely for non-orb setups.

### 5.3 The verdict — CODE
```python
share, even = pt / (pt + ps), 1.0 / (1.0 + r)
d = share - even
COIN_FLIP = 0.05 ; STRONG = 0.15 ; MANY_NEITHER = 0.40
```
`|d| < 0.05` → "Close to a coin flip" (at 1R) / "Close to break-even" (other R); `0.05–0.15` → "Leans
toward the target/stop"; `>= 0.15` → "Strongly toward…". Break-even share = `1/(1+R)` = 50 % at 1R,
33 % at 2R, 25 % at 3R. Notes below: a line when `p_neither > 0.40`, and a line when the sign of
`avg_R` contradicts the lean. SKILL.md prose: "The verdict line and the lines under it are printed by
the tool. Repeat them, do not rewrite them."

---

## 6. trader-budget (`size.py`, 881 lines) — the sizing formula

`size_trade()` is CODE. Config defaults (`DEFAULTS` in size.py == `config.example.json`):
`budget: null, cash_buffer_pct: 10, max_position_pct: 75, max_order_usd: 4000, min_order_usd: 5,
max_loss_per_trade_usd: 50, max_daily_loss_usd: 150, max_trades_per_day: 3, max_orders_per_day: 10,
min_reward_risk: 1.0, require_stop: true, no_entries_before: "09:45", no_entries_after: "15:30",
flat_by: "15:55", fractional: false, paper: true, blocked: [], allow_options: false,
allow_margin: false, allow_short: false, pdt_guard: false`.

**Reference entry price** (`ref`):
```python
if limit is not None:            ref = round_cent(limit)            # "limit"
elif price is not None and round_cent(price) > round_cent(entry_plan):
                                 ref = round_cent(price)            # "price"
else:                            ref = round_cent(entry_plan)       # "plan"
```
i.e. for a market order, the HIGHER of the plan's entry and a fresh quote; `FRESH_MINUTES = 15`
(`-60 <= age <= 15*60` seconds). "A lower price never shrinks the risk."

**Risk and the four limits** (integer cents throughout; `shares_for(usd, per) = int(usd*100) // int(per*100)`):
```
risk_per_share = ref - stop
qty = min(
    max_loss_per_trade_usd / risk_per_share,            # "max loss"
    budget * max_position_pct/100 / ref,                # "position cap"
    max_order_usd / ref,                                # "max order"
    available / ref                                     # "cash"
)                                                        # floor division, whole shares
available = budget - round(budget * cash_buffer_pct/100, 2)
# and if portfolio cash is lower: available = cash - cash_buffer
cost     = qty * ref
max_loss = qty * risk_per_share
```
`bound_by` = the first limit whose share count equals the minimum; the report names it. Whole shares
only ("Alpaca takes no fractions in a bracket order").

**Refusals (no order written):** qty == 0 (with the max-loss wording "one share risks … more than your
$50 max loss per trade. No order."); `reward_c < min_reward_risk * risk_c`; `cost < min_order_usd`;
stop not below ref; target not above ref ("the move has already happened"); plan dated another day;
symbol in `blocked`; `side != "buy"`.

Output is one Alpaca `place_stock_order` bracket, all numbers as strings:
`{"symbol","side":"buy","qty","type":"market|limit","time_in_force":"day","order_class":"bracket",
"take_profit_limit_price","stop_loss_stop_price","why","plan":{...}}`. `why`/`plan` "are never sent to
Alpaca".

**Weights mode** (carried over from v1, not day trading): `--weights AAPL=40,KO=60` or `--targets FILE`
— cash buffer off the top, weights renormalised to 100, anything over `max_position_pct` pinned at the
cap with its excess shared out, slices under `min_order_usd` dropped, amounts rounded to whole dollars.
Produces plain buys with no stop, which `trader-risk` blocks while `require_stop` is true.
`targets.example.json` is Berkshire's Q2-2026 13F top 5 renormalised.

---

## 7. trader-risk (`check.py`, 819 lines) — the gate

`check()` is CODE, a pure function; same `DEFAULTS` as above. Orders are evaluated **in file order,
each as if the previous passed order had filled** (`acct["cash"]`, `acct["shares"]`, `batch_loss`,
`batch_entries` mutate), so a batch that is fine order-by-order but breaks a limit together is caught.

Entry vs exit (code): an exit is a sell `<= held` (or a buy covering a short). "Getting out must
always be possible": for an exit every entry-only reason is downgraded to a warning
(`warns.extend("exit, not blocked: " + x for x in later)`). Only format, asset and short checks can
block an exit.

Reference price for risk (code): limit price for a limit/stop_limit order, stop price for a stop
order, else `max(plan_entry, fresh_live_price)` with freshness `-60 <= age <= 15 min`; a stale price is
not used and raises a warning.

Blocking checks, with the exact code test:

| check | blocks when |
| --- | --- |
| format | no symbol; side not buy/sell; `(qty is None) == (notional is None)`; any price field not a positive number; type not in `{market, limit, stop, stop_limit, trailing_stop}`; tif not in `{day, gtc, opg, cls, ioc, fok}`; notional order that is not market+day; limit/stop_limit without `limit_price`; stop/stop_limit without `stop_price`; extended hours without a limit day/gtc order; `stop_loss_limit_price` without `stop_loss_stop_price`; bracket with a notional, a fractional qty, tif not day/gtc, or missing either leg |
| asset | OCC option symbol `^[A-Z]{1,6}\d{6}[CP]\d{8}$` while `allow_options` false; anything failing `^[A-Z]{1,5}([.\-][A-Z]{1,2})?$` or containing `/` ("this pack trades stocks and ETFs only" — crypto out) |
| short | sell qty `> held` while `allow_short` false |
| blocked | symbol in `blocked` |
| size | `value < min_order_usd - 0.005` or `value > max_order_usd + 0.005` ($5 / $4,000) |
| position | `held_value + value > total * max_position_pct/100` (75 % of cash+positions) |
| cash | `cash - value < -0.005` without `allow_margin`; or leaves less than `total * cash_buffer_pct/100` (10 %) |
| stop | no `stop_loss_stop_price` and no `plan.stop` while `require_stop`; stop on the wrong side of the entry |
| loss | `shares * (ref - stop) > max_loss_per_trade_usd + 0.005` ($50) |
| reward:risk | `round(|target-ref| / |ref-stop|, 2) < min_reward_risk` (1.0); also blocks when there is no target at all |
| daily loss | `loss_today + batch_loss + max_loss > max_daily_loss_usd` ($150) — counts the FULL max loss of every entry placed today, win or lose ("Three full-size trades use up a $150 day") |
| trades | `len(entries_today) + batch_entries >= max_trades_per_day` (3) |
| window | `window_check`: market closed (weekend / `NYSE_HOLIDAYS` / outside 9:30–16:00, 13:00 on early closes); `t < no_entries_before` (09:45); `t > no_entries_after` (15:30, shifted 3 h earlier on an early close). Both nulls = window off |
| pdt | only with `pdt_guard: true`: `pdt_n >= 3` day trades in the last 5 business days; a day trade = a `(day, symbol)` with both a buy and a sell placed/filled, plus any entry placed today ("it is meant to be flat by the close") |
| duplicate | same `(symbol, side)` twice in a batch, or already placed today per `trader/state/broker.json` |
| daily limit | `count_today + passed_so_far >= max_orders_per_day` (10) |

Warnings (never block): LIVE account (`"paper": false`), a price field sent as a number not a string,
a stop that exists only in the plan and not at the broker, a bracket stop differing from the plan stop
by more than a cent, a price too old to use, today's early close, a holiday year outside
`CALENDAR_YEARS = (2026, 2027)`.

Verdicts are written to `trader/state/risk.json` with `fingerprint(order)`, so trader-broker can only
show an order that passed *as written, today*.

Prose-only: "A PASS only means the order is allowed to be shown to the user. It is not a yes";
"Never change a limit yourself."

---

## 8. trader-analyst (`facts.py`, 548 lines)

Inputs (all SEC, no keys, SEC User-Agent required or it refuses):
`company_tickers.json` (ticker→CIK), `data.sec.gov/api/xbrl/companyfacts/CIK##########.json`,
`data.sec.gov/submissions/CIK##########.json`, and the 8-K folder `index.json` for the EX-99.1 exhibit.

Metrics, all CODE:
- Concept resolution, first available wins per metric (`CONCEPTS`): revenue =
  `RevenueFromContractWithCustomerExcludingAssessedTax`, `Revenues`, `RevenuesNetOfInterestExpense`,
  `RevenueFromContractWithCustomerIncludingAssessedTax`, `SalesRevenueNet`, `SalesRevenueGoodsNet`,
  `SalesRevenueServicesNet`; cost = `CostOfGoodsAndServicesSold`, `CostOfRevenue`, `CostOfGoodsSold`;
  `GrossProfit`; `OperatingIncomeLoss`; net income = `NetIncomeLoss`, `ProfitLoss`,
  `NetIncomeLossAvailableToCommonStockholdersBasic`; EPS = `EarningsPerShareDiluted`,
  `EarningsPerShareBasicAndDiluted`.
- A quarter = a duration fact of **80 to 100 days** from a 10-Q/10-K/20-F/40-F; a year = **350 to 380
  days**. Latest filing wins per period ("restatements are used"); the fiscal label comes from the
  first filing that reported it.
- Derived Q4 = 10-K year minus exactly the three quarters inside it, marked `"derived": True`;
  "Derived EPS is approximate: share counts change during a year."
- Year-over-year: `_yoy_match(series, end, days=365, slack=10)` — the prior-year quarter whose end date
  is within **±10 days** of `end - 365`. `pct(a,b) = round(100*(a-b)/abs(b), 1)`.
- Margins: `margin(part, whole) = round(100*part/whole, 1)` → gross, operating, net. Blank (None) when
  the concept is missing — "Banks and insurers have no gross margin: blank, not zero."
- TTM: sum of the last 4 quarterly values, only if `(last_end - first_end).days < 300`, for revenue,
  net income and diluted EPS.
- Flags, in code: `net_income > operating_income` → "it includes gains outside the business
  (investments, tax items)"; `stale_note()` fires when the newest 10-Q/10-K period is more than **20
  days** later than the newest quarter in the facts API, printing the filing URL.
- `--quarters` default 6; `--metrics FILE` writes one row per ticker
  (`revenue_ttm, net_income_ttm, eps_ttm, revenue_growth_yoy, eps_growth_yoy, net_income_growth_yoy,
  gross_margin, operating_margin, net_margin`).

No valuation at all: no P/E, no multiples, no DCF, no price data. Prose-only: transcripts are never
fetched ("If the user pastes one… sum up what management said changed"); the next earnings date "is not
in SEC data" and must come from headlines or the IR page; "Never says a stock is cheap, expensive, a
buy or a sell."

---

## 9. trader-news (`news.py`, 546 lines)

CODE thresholds:
- `MOVE_PCT = 3.0` — "a stock this far from yesterday's close is flagged as moving" (`--move-pct`).
- `--hours` default **48** (README/SKILL examples use `--hours 12`); items outside the window or more
  than 10 minutes ahead of a pinned `--now` are dropped; only unseen items unless `--all`.
- `KEEP_DAYS = 30` of seen-fingerprints in `trader/state/news.json`.
- Tags are 10 regexes over title+summary (`KEYWORDS`): earnings
  `\bearnings\b|\bresults\b|\bEPS\b|\bguidance\b|\bforecast\b`; analyst
  `\bupgrade[sd]?\b|\bdowngrade[sd]?\b|price target|\boutperform\b|\bunderperform\b`; legal; deal;
  capital `\bdividend\b|\bbuyback\b|\brepurchase\b|\bstock split\b|\boffering\b`; people; risk; halt
  `\bhalt(?:s|ed)?\b|\btrading (?:pause|suspen)`; regulatory `\bFDA\b|…|\bFTC\b|\bDOJ\b`; macro
  `\bFed\b|\bFOMC\b|\bCPI\b|…|\btariffs?\b|\bfutures\b`.
- 8-K items mapped (`ITEMS_8K`, 23 of them) and
  `IMPORTANT_ITEMS = {"1.03","1.05","2.02","2.04","2.06","3.01","4.02","5.01","5.02"}` get a `!`.
  Item 2.02 forces the `earnings` tag.
- Ticker attribution (`mention_patterns`): `\(TSLA\)`, `$TSLA`, `NYSE|NASDAQ: TSLA`, and the company
  name when `len(name) >= 4`.
- Dedupe by id, link, or normalised title on the same day.
- Feeds: Yahoo headline RSS per ticker, SEC EDGAR company Atom (8-K by default, `--forms`), Yahoo
  `range=1d&interval=5m` chart for the move.

Prose-only (and this is the whole editorial layer): "Headlines are leads, not facts. Before telling the
user something happened, open the story or the filing and read it"; "Filings beat headlines. If an 8-K
and a headline disagree, the 8-K is what the company told the SEC"; "one line on why it matters to the
setup"; "Never act on a headline alone." The *decision* to stand down a trade because of news is
entirely the model's — there is no code path from news to a blocked trade.

---

## 10. Where the rule is judgement, not code — the honest list

1. **Which hit to trade.** The scanner emits a tag list sorted by dollar volume; nothing ranks, scores
   or filters by setup quality. SKILL.md: "The user picks one chart… Never pick for them."
2. **Whether news kills the trade.** No code link between trader-news and trader-risk/trader-entry.
   The earnings-date-inside-the-trade check is prose only, in two skills.
3. **Whether to take a coin-flip verdict.** The Time Machine prints the verdict; nothing blocks an
   order because `p_target` is low. `min_reward_risk` is the only statistical gate, and it is computed
   from the plan's own numbers, not from the simulation.
4. **Scale-outs, break-even stops, trailing stops, re-entries, adds** — absent entirely, in both code
   and prose. One entry, one bracket, flat by 15:55.
5. **Volume confirmation on the entry** — implemented but off by default; the choice of multiple
   (and the "1.0 is already strict" caveat) is prose.
6. **`--window 2`, `--seed 19`, `--replays 10000`** are defaults with no stated justification beyond
   reproducing "the reel's sim.py".
7. **Short side** — "v2 plans longs only" is enforced in code (refusals), so this is a hard gap, not a
   judgement call.
8. **Position correlation / sector exposure / market regime** — nothing anywhere. `max_trades_per_day: 3`
   and `max_daily_loss_usd: 150` are the only portfolio-level constraints, and they are per-day counters.

---

## 11. Expectancy / win rate / backtest evidence

A repo-wide grep for `win rate|winrate|expectancy|edge|profitab|hit rate` returns exactly two hits, both
cautionary: "backtest this setup" in the timemachine trigger list, and the rule "Never round a coin
flip up into an edge."

**There is no stated expectancy, no win rate and no aggregate backtest result for any setup.** The only
performance numbers anywhere in the pack are the single worked example (TSLA, Mon 2026-10-19), in
README.md and `trader-timemachine/SKILL.md`:

- Monte Carlo, seed 19: "target first 29.4 %, stop first 25.5 %, still open at the close 45.1 %",
  green 51.7 %, "Price at 4:00 PM: median 364.36, 90 % of replays between 355.54 and 373.54",
  "Average R: +0.034".
- Historical replay of the same 1R rule on the pool: "it fired 33 times, 13 hit the target, 15 the
  stop, 5 neither", "Average R -0.062" over 59 sessions.
- Verdict: "Close to a coin flip." SKILL.md adds: "The replays came out close to a coin flip, and the
  real history was slightly worse than even. That is the honest answer for this setup."

Evidence quality: these are **reproducible** (fixtures `tests/fixtures/trader-timemachine/TSLA-60d5m.json.gz`,
asserted in `tests/test_timemachine.py` — e.g. `self.assertEqual((h["sessions"], h["triggered"]), (59, 33))`
and the exact verdict string), but they are **one symbol, one day, 59 sessions, one setup, zero costs**.
That is a worked example, not evidence of an edge, and the pack says so. Other test cases in
`test_timemachine.py` show worse runs (e.g. a 2R plan needing 33 % and getting 21 % → "Strongly toward
the stop").

README disclaimers worth carrying over verbatim: "Most people who day trade lose money"; "The Time
Machine is a simulation, not a prediction… The future can do things those 60 days never did"; "A stop is
a plan, not a guarantee"; "The data is free and unofficial."

---

## 12. Other context
- `trader-alerts` (deprioritised): rule types `above/target`, `below/stop`, `pct_move` (percent from the
  previous close), `time`, `opening_bell`; each rings once (`rearm` optional); `--from-plan` creates the
  stop, the target and a "flat by close" time rule carrying the plan's date. Writes `trader/prices.json`
  — this is the fresh-price source that trader-budget and trader-risk measure risk from.
- `trader-pelosi` (deprioritised): House Clerk PTR index + PDF parsing, 30/45-day STOCK Act disclosure
  lag. No strategy — explicitly "Never says or implies… that copying a politician beats the market. No
  return claims." and "never copies options trades."
- `trader-broker` (already read): three gates per order, never from a scheduled/background task.
- Hard-coded NYSE calendars (2026 + 2027 holidays and 1:00 p.m. early closes) are duplicated in five
  scripts; anything reused past 2027 needs that table replaced.
