# Deployment Guide — 30-day paper trading run (Render)

Two services deploy to Render from [`render.yaml`](../render.yaml): **execution** (background
worker, always on) and **control-plane** (cron job, 14:30 UTC Mon–Fri). Both use a shared
**Supabase** Postgres through separate DB roles.

> Hosting moved from Railway to Render after Railway's October 2026 breach exposed customer
> environment variables. See DECISION_LOG.md (2026-11-08). Never reuse any secret that was ever
> stored in Railway.

---

## Architecture

```
Render (Blueprint: render.yaml)
├── control-plane  (cron, 14:30 UTC Mon–Fri)      no port, no inbound
│   ├── ANTHROPIC_API_KEY
│   └── DATABASE_URL       (cp_user)
└── execution      (background worker, always on) no port, no inbound
    ├── ALPACA_KEY / ALPACA_SECRET
    └── EXEC_DATABASE_URL  (exec_user)

Supabase Postgres (Pro): roles cp_role · exec_role · ops_role

Credential isolation invariant (hard — do not relax):
- control-plane: Anthropic + cp_role DB only. Never Alpaca.
- execution: Alpaca + exec_role DB only. Never Anthropic.
```

Render cron and worker service types cannot receive inbound requests, which enforces the
"no public inbound traffic to a credentialed process" invariant at the platform level.

---

## Pre-flight: fresh credentials only

| Credential | Where to get it |
|---|---|
| `ANTHROPIC_API_KEY` | platform.claude.com → Settings → API keys (new key; revoke any old one; set a low spend limit) |
| `ALPACA_KEY` + `ALPACA_SECRET` | alpaca.markets → Paper Trading → regenerate keys |
| `DATABASE_URL`, `EXEC_DATABASE_URL` | Supabase role URLs (Step 1). Rotate `cp_user`/`exec_user` passwords if ever put in Railway |

Keep them in a password manager. Never put them in a file in the repo.

---

## Step 1 — Supabase (skip if already provisioned)

1. Pro project at supabase.com; wait for provisioning.
2. Run the migrations with the super-user URL (`npm run migrate --workspace @trading-council/db`).
3. Create login users (or rotate their passwords if they exist):
   ```sql
   CREATE USER cp_user   WITH LOGIN PASSWORD '<new>' IN ROLE cp_role;
   CREATE USER exec_user WITH LOGIN PASSWORD '<new>' IN ROLE exec_role;
   GRANT USAGE ON SCHEMA public TO cp_user, exec_user;
   -- rotation: ALTER USER cp_user PASSWORD '<new>';
   ```
4. Use **session-mode** URLs, port **5432** (not 6543):
   `postgres://cp_user:PASSWORD@<host>:5432/postgres` (and `exec_user` for execution).

---

## Step 2 — Deploy on Render

1. Push this branch to GitHub (Render deploys from the repo).
2. Render dashboard → **New → Blueprint** → connect `sandeep-velichety/option-pulse`, branch
   `poc/trading-council`, Blueprint path `render.yaml`.
3. Render lists both services and prompts for every `sync: false` secret:
   - control-plane: `ANTHROPIC_API_KEY`, `DATABASE_URL`
   - execution: `ALPACA_KEY`, `ALPACA_SECRET`, `EXEC_DATABASE_URL`
4. Apply. First Docker build takes ~3–5 minutes per service.

Do not set `ALPACA_*` on control-plane or `ANTHROPIC_*` on execution — the runtime guards at the
top of each `services/*/src/index.ts` throw at boot.

`INITIAL_NAV` should match your Alpaca paper account's starting equity (default $100,000).
`FRED_API_KEY` is optional (execution): unset skips VIX fetching.

---

## Step 3 — One-time database + data fixes (after the Nov 2026 incident review)

1. **Apply migration 002** (`post_mortems`). This database has no `pgmigrations` table, so do **not**
   run `npm run migrate` (it would try to re-run 001). Paste
   [`packages/db/manual/apply_002_post_mortems.sql`](../packages/db/manual/apply_002_post_mortems.sql)
   into the Supabase SQL editor (as `postgres`). It is safe to re-run; the last query should return
   three `true` values.
2. **Set `FRED_API_KEY` on `execution`** (free key at fred.stlouisfed.org → My Account → API Keys).
   Without it every snapshot carries `vix=0, vix_stale_days=999`; the council now reads that as "VIX
   unavailable" rather than a risk signal, but you want the real value.
3. **Crypto position management (stops, targets and cost averaging).** Alpaca paper cannot attach
   stop-loss/take-profit to crypto, so `control-plane-crypto` manages crypto positions itself, every 2 hours,
   at no LLM cost. Everything ships in **dry-run** — look for `[exits]` / `[exits][DRY RUN]` lines in that
   service's logs.

   | Variable (on `control-plane-crypto`) | Default | Meaning |
   |---|---|---|
   | `CRYPTO_AVERAGING_ENABLED` | `true` | `true`: averaging position manager. `false`: plain fixed stop (5–15% below entry) / take-profit / time exit. |
   | `CRYPTO_AVERAGING_DRY_RUN` | `true` | `false` lets it actually **buy** averaging tranches. |
   | `CRYPTO_EXIT_DRY_RUN` | `true` | `false` lets it actually **sell** (stops, targets, recovery exits). |
   | `CRYPTO_EXITS_ENABLED` | `true` | `false` switches all of it off. |

   **How averaging works.** It never buys just because price fell. A 1%-of-NAV tranche (max 2 per position) is
   added only when price is ≥7% below the last add (or average cost), today's drop is under 3%, it is not a
   high-volume down day, price has bounced ≥1% off its 7-day low, the new average is within 12% of price, and
   risk limits allow (halt < 2, drawdown < 10%, daily loss < 2%, position cost ≤ 5% of NAV). Otherwise it holds
   and logs the blockers.
   **Exits target the lowered average cost**, so it can sell below the original entry: *recovery* (≥ +0.5% over
   the lowered average after an add), *loss reduction* (≥10 days after the last add with price within 3% of the
   average), *take profit* (+10–40%). Bounds: price stop 20% below the last add (10% once both adds are used),
   unrealised loss ≥ 3% of NAV, time exit after 45 days if losing (thesis horizon + 1 day if winning).
   While a position is held, council buys in that ticker stay blocked (one position per ticker).

---


## Step 4 — Smoke test

**execution → Logs:**
```
[execution] started
[execution] snapshot written: 5/5 symbols, session=closed
```
A `market_snapshots` row should appear in Supabase within a minute.

**control-plane:** Render → control-plane → **Trigger Run** (works any time; outside
9:30–10:30 ET it logs `outside trading window, skipping cycle`, which still proves boot,
credentials, and DB). During the window expect:
```
[control-plane] cycle start: session=xxx nav=100000.00
[control-plane] journal written: decision=... verdict=... ticker=...
```
A `decisions` row and `agent_runs` rows appear in Supabase. If approved, a bracket order shows
at app.alpaca.markets → Paper Trading → Orders.

---

## Cron schedule notes

`30 14 * * 1-5` (UTC): EST → 9:30 ET, EDT → 10:30 ET; both inside the 9:30–10:30 ET window.
`isInTradingWindow()` in `runCycle()` is a secondary guard. A trade needs a snapshot younger than
30 minutes, which `execution` writes every 5 minutes during market hours.

---

## Monitoring

| What | Where |
|---|---|
| Live logs | Render → service → Logs |
| Decisions | Supabase → `decisions` |
| Daily cost | `SELECT * FROM llm_cost_by_role_day ORDER BY day DESC` |
| Open positions | `SELECT * FROM positions_snapshot ORDER BY as_of DESC LIMIT 1` |
| Trade history | `SELECT * FROM fills ORDER BY filled_at DESC` |
| Alpaca orders | app.alpaca.markets → Paper Trading |

**Daily spend cap:** `DAILY_SPEND_CAP_USD=2.00` — control-plane skips LLM calls once today's
`agent_runs.cost_usd` exceeds it.

**"No trades" checklist:** snapshot fresh? → control-plane run happened inside the window? →
`decisions` rows present (abstain/veto vs. never ran)? → `trade_intents` rows `submitted`? →
execution logs for Alpaca errors.

---

## Stopping the run

Suspend the control-plane cron in Render to stop new decisions; execution can keep running (it
only orders when `trade_intents` appear). To stop everything, suspend or delete both services.

---

## Tracing a cycle (why did / didn't it trade?)

Each control-plane cycle logs one line per stage, tagged `[control-plane][stock]` or `[control-plane][crypto]`
with a short cycle id, and always ends in exactly one terminal line:

| Terminal line | Meaning |
|---|---|
| `done {verdict,...}` | A decision was journaled (approve / reject / abstain / gate_rejected). |
| `skip {reason}` | Deliberate: `outside_trading_window`, `daily_spend_cap_reached`, `no_stock_snapshot_in_db`, `stock_snapshot_stale`, `no_fresh_crypto_snapshot`. |
| `error {stage,...}` | Crashed; `stage` is `spend_cap`, `load_snapshot`, `load_portfolio`, `council` or `journal`, with the error name, message, HTTP status (Anthropic) or Zod issues. |

Stages in between: `start` (UTC + ET clock, window, backend) → `snapshot` → `portfolio` → `allocator` →
`classifiers` → `risk_gate`. If the logs scroll away, failures and stale-data skips are also saved as rows
in `decisions` (`Agent / cycle error`, `Stale market data (cycle skipped)`) and show on the ops-web
`/decisions` page. A boot line (`[control-plane][boot]`) reports which credentials are present (booleans only).

## Alerts: how you find out a key stopped working

A revoked key used to fail silently for days. Now, on **every** control-plane run, the first thing it does is a free
check of the Anthropic key (no tokens used). If the key is rejected (HTTP 401/403):

1. an alert is sent **immediately** (email and/or webhook), once per 6 hours;
2. the run is marked **failed** (exit code 1), so Render shows the cron as failed and sends its own notification
   (Render → Account Settings → Notifications → turn on cron/deploy failure alerts);
3. a "Agent / cycle error" row is saved on the dashboard's `/decisions` page;
4. the cycle still runs, so crypto stops/exits (which need no LLM) keep protecting positions.

`execution` does the same for **Alpaca** keys (rejected `ALPACA_KEY`/`ALPACA_SECRET` → "Execution DOWN" alert, once per
6h per process).

Set at least one alert channel on `control-plane`, `control-plane-crypto` and `execution` (Render → service → Environment):

| Variable | What |
|---|---|
| `ALERT_WEBHOOK_URL` | **Easiest.** A Slack *Incoming Webhook* or Discord *channel webhook* URL. |
| `RESEND_API_KEY` | Email via resend.com. By default mail goes to `ALERT_TO_EMAIL` from `ALERT_FROM_EMAIL`; the sender domain must be verified in Resend (for testing use `ALERT_FROM_EMAIL=onboarding@resend.dev`, which can only email the account owner). |

With neither set, the alert is only written to the logs — which is why the 2026-11-15 outage went unnoticed.

**To fix a rejected Anthropic key:** create a new key at platform.claude.com → Settings → API keys and set
`ANTHROPIC_API_KEY` on **both** `control-plane` and `control-plane-crypto` (services do not share environment variables).

## Expert signals (optional)

Apply `packages/db/manual/apply_003_expert_signals.sql` in Supabase as `postgres` (safe to re-run), redeploy
`control-plane`, then from a machine with a valid `ANTHROPIC_API_KEY` and `DATABASE_URL` (cp_user):
`npm run signals:ingest --workspace @trading-council/control-plane -- <file.txt>` previews what would be stored;
see the script's usage text for the flag that actually writes. Signals reach only the stock cycle's prompt, as
unverified context, and expire automatically. The ticker must also be in `WATCH_SYMBOLS` (control-plane and execution).
