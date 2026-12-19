# How trading-council works

A plain description of what runs, when, and how a trade happens. Paper account only.
Last checked against the code and production on 2026-12-19.

## 1. The services

Six services on Render plus one Postgres database (Supabase). **The services never talk to each
other directly.** They pass work through database tables. The services holding the Alpaca key or the
Claude key accept no traffic from the internet.

| Service | Kind | Holds | What it does |
|---|---|---|---|
| **execution** | always on | Alpaca key | Talks to the broker. Writes market data, news and positions; places orders the council approved; keeps stops on shorts; screens for candidates; watches held positions for reversals |
| **control-plane** | hourly cron | Claude key | The stock council: decides whether to open a stock trade, and manages exits for stocks already held |
| **control-plane-crypto** | cron, every 2h | Claude key | The same for BTC and ETH, plus crypto exits |
| **control-plane-brief** | cron, weekdays | Claude key | Writes the morning brief and scores past council decisions |
| **ops-web** | website | read-only database login | The dashboard (password protected) |
| **signal-inbox** | website | insert-only database login | Receives Discord messages. **Not running: missing `INBOX_DATABASE_URL`, and nothing sends to it yet** |

## 2. The daily timeline (Eastern Time, weekdays)

| Time (ET) | Service | What happens |
|---|---|---|
| 06:00 | execution | Fetch the last 20 hours of market news |
| 06:30 | execution | **Screen**: run the day-trader setups over ~100 large caps, keep the top 10 |
| 07:00 (winter) / 08:00 (summer) | brief | Morning brief: market moves, headlines, macro regime, position check; score past decisions |
| 09:00–16:55, every 5 min | execution | Stock snapshot: watchlist + held stocks + screened stocks, live prices while open |
| 09:45, 10:45 … 15:45 | control-plane | **Stock council**: exits first, then up to one new trade per run, max 2 new per day |
| 16:30 | execution | Refresh daily price bars |
| 16:35 | execution | End-of-day reconciliation: positions and NAV from Alpaca |

**All day, every day:**

| Every | Service | What happens |
|---|---|---|
| 2 seconds | execution | Pick up approved trades and send them to Alpaca |
| 1 minute | execution | Make sure every short has a broker-held trailing stop |
| 5 minutes | execution | Crypto snapshot |
| 10 minutes | execution | **Reversal watch** on held positions (chart setups + news) |
| 2 hours | control-plane-crypto | **Crypto council** and crypto exits |

Render's cron runs on UTC, so the brief shifts an hour between winter and summer. The stock council
schedule covers both.

## 3. How a stock trade happens

1. **Candidates.** At 06:30 the screen checks about 100 liquid large caps for five setups
   (new 20-day high, bull flag, back above the 20-day average, oversold, bounce from oversold).
   The 10 strongest, ignoring held and watchlist names, go into the day's snapshot.
2. **Snapshot.** Every 5 minutes execution records price, moving averages, volatility and volume for
   the watchlist (AAPL, MSFT, NVDA, TSLA, SPY), held stocks and the screened names.
3. **Exits first.** Each hourly run checks held stocks against the exit rules (section 5).
4. **Allocator.** Claude reads the snapshot and proposes one trade (ticker, long or short, conviction,
   expected edge, holding period), or abstains. Held stocks are marked and skipped.
5. **Adversary and risk officer.** Two more Claude calls look for flaws and risk breaches. The
   allocator may then keep or withdraw the idea.
6. **Sizing.** Quarter-Kelly from the stated edge and volatility, capped at **10% of NAV**.
7. **Risk gate**, all must pass: market open, symbol tradable, no circuit breaker, daily loss under
   2%, drawdown under 10%, no pending order or open position in that ticker, size above zero and
   within the cap, speculative bets under 1% each and 5% in total.
8. **Order.** Execution picks it up within 2 seconds and sends a **bracket order**: stop about one
   daily range (ATR, at least 1.5%) away, profit target twice that distance.
9. **Record.** Every decision, including rejections and abstentions, is saved with its prediction so
   it can be scored later.

## 4. How a crypto trade happens

The same steps, every 2 hours, for BTC/USD and ETH/USD only. Differences: long only; no broker stop
for crypto, so exits are placed by the crypto council; most bets are "speculative" (1% of NAV each).

## 5. The strategies and rules

| Rule | Applies to | What it does |
|---|---|---|
| **Council entry** | stocks, crypto | One AI-proposed trade per run, checked by two AI reviewers, sized and gated in code |
| **Day-trader screen** | stocks | Chooses which names the council sees. Not a buy signal |
| **Bracket order** | new stock trades | Broker-held stop (~1 ATR) and target (~2 ATR) |
| **Stock exit rules** (`STOCK_EXIT_DRY_RUN`) | held stock longs | Trail after +15% (gives back a third); +30% take profit; cut half once between −12% and −20%; decision at −20% (add once if a bounce looks likely, otherwise sell); hard stop −35%; break-even escape after an 8% drawdown |
| **Averaging down** (`STOCK_AVERAGING_DRY_RUN`) | held stock longs | One add at −20% when the fall has stabilised |
| **Crypto exits** (`CRYPTO_EXIT_DRY_RUN`) | BTC, ETH | Take profit 10–40%, up to two 1% adds after 7% falls once stable, hard stop −20% |
| **Short trailing stop** | stock shorts | Broker-held buy stop 10% above the low (MSFT was tightened to 5%) |
| **Reversal watch** | all held positions | Alerts when chart setups and news agree; never trades |
| **Expert signals** | stocks | Shown to the council as unverified opinions; never trade by themselves |
| **Macro regime** | brief only | Bonds, credit and VIX score; shown in the brief, **not used for sizing** |

**Note:** "DRY RUN" means the rule only logs what it would do. Check each flag's current value in
Render before assuming a rule acts. Because new stock trades carry a bracket with a ~2 ATR target,
the bracket usually closes them before the +30% or −20% rules come into play.

## 6. Where to look

| Question | Place |
|---|---|
| What is held, NAV, recent orders, reversal warnings | ops-web home page |
| Why the council did or didn't trade | ops-web → Decisions |
| Morning overview | ops-web → Brief |
| Anything that went wrong | Render logs for the service |
| Every decision and change, with dates | `docs/DECISION_LOG.md` |

## 7. Known gaps (2026-12-19)

1. **Alerts reach only the logs.** Neither `ALERT_WEBHOOK_URL` nor `RESEND_API_KEY` is set, so stop
   fills and reversal alerts are not sent anywhere you'd see them.
2. **Stop fills are not scored.** Broker stop fills (MSFT, NVDA on 12-18) have no trade record in
   the database, so the outcome scorer can't see them. Fixing this needs a schema change.
3. **Order status is never finalised.** Orders stay `pending_new` and trades stay `submitted` after
   filling. A time limit keeps this from blocking new trades, but the dashboard status is misleading.
4. **Migration 013 not applied**: screen picks are lost if execution restarts before the council runs.
5. **signal-inbox** is crash-looping and unused. Suspend it, or finish the Discord pipeline.
6. **Unproven rules.** No setup, regime or AI rule here has a measured edge yet. Scoring starts
   once trades close (`decision_reviews`, `signal_outcomes` are still empty).
