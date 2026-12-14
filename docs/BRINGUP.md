# Bring-up checklist

Ordered. Each step says who runs it and how to tell it worked. Later steps assume earlier ones
passed, so don't skip ahead — the dependency order here is real, not stylistic.

**State as of 2026-12-14 09:27 UTC, verified with `scripts/diagnose.mjs`:**

| | |
|---|---|
| Migrations 002–009 | applied |
| `ops_user` | fixed (step 2 done) |
| `control-plane` | running — crypto cycle abstained on BTC/USD at 08:01 UTC for $0.018 |
| `execution` | running, but on the **old build** (`daily_bars` = 0 while snapshots are current) |
| `control-plane-brief` | not created |
| `signal-inbox` | deliberately deferred until the Chrome extension exists |
| `FRED_API_KEY` | not set |

So steps 1–3 are done or deferred. The live blocker is a deploy, not a migration.

---

## 1. Confirm migration 007 landed · *Supabase SQL editor*

Retention is the one migration whose absence is silent — everything keeps working and the database
refills at ~370 snapshot rows/day until it is full again.

```sql
SELECT has_table_privilege('exec_role','public.market_snapshots','DELETE') AS m007_grant,
       EXISTS (SELECT 1 FROM pg_indexes WHERE indexname='market_snapshots_created_at') AS m007_index,
       pg_size_pretty(pg_database_size(current_database())) AS size;
```

**Expect:** `m007_grant = true`, `m007_index = true`.
**If false:** run `packages/db/manual/apply_007_snapshot_retention.sql` as `postgres`.

Full verification of every migration, including columns that guarded `ALTER`s may have skipped:
`packages/db/manual/verify_migrations.sql`. Every row should read `OK`.

---

## 2. Fix `ops_user` · *Supabase SQL editor, then Render*

This credential currently fails password authentication, so the dashboard cannot read anything —
`/brief` and every ops page are dark regardless of what else is fixed.

```sql
ALTER USER ops_user WITH PASSWORD '<new-strong-password>';
```

Then on the **ops-web** service, update `OPS_DATABASE_URL` to use the new password.

**Verify:** `https://<ops-web>/health` returns `{"ok":true}`, and the dashboard root loads without
a database error in the logs.

---

## 3. Create the inbox database user · *Supabase SQL editor*

Only needed if you intend to run the Discord capture. `inbox_role` exists (migration 004) but has
no login user attached.

```sql
CREATE USER inbox_user WITH PASSWORD '<another-strong-password>';
GRANT inbox_role TO inbox_user;
```

**Verify:** this must return `false`. `inbox_role` deliberately has INSERT and no SELECT, so a
leaked capture secret can write messages but cannot read the room — or anything else — back out.

```sql
SELECT has_table_privilege('inbox_role','public.signal_inbox','SELECT') AS should_be_false;
```

---

## 4. Render Blueprint sync · *Render dashboard*

Creates the two services added to `render.yaml` that do not exist yet: `control-plane-brief` and
`signal-inbox`.

**Render secrets do not propagate between services.** Values set on `control-plane` are invisible
to `control-plane-brief`. This exact mistake caused the 2026-11-13 outage, where
`control-plane-crypto` was created without `DATABASE_URL` and failed on boot. Set each explicitly.

**control-plane-brief**

| Key | Value |
|---|---|
| `ANTHROPIC_API_KEY` | your key |
| `DATABASE_URL` | the `cp_user` URL |
| `WATCH_SYMBOLS` | `AAPL,MSFT,NVDA,TSLA,SPY` |

**signal-inbox**

| Key | Value |
|---|---|
| `INBOX_DATABASE_URL` | the `inbox_user` URL from step 3 |
| `INBOX_SECRET` | 32+ random characters; the extension signs with this |

**Verify:** `https://<signal-inbox>/health` returns `{"ok":true,"service":"signal-inbox"}`.

---

## 5. Free keys worth adding now · *Render, on the services shown*

| Key | Service | Why |
|---|---|---|
| `FRED_API_KEY` | `execution` | Free and instant. Fixes `vix=0`, which once caused the Adversary to veto nearly every trade for a fortnight by reading a missing feed as corrupted data. Also the input the macro regime needs. |
| `ALERT_WEBHOOK_URL` *or* `RESEND_API_KEY` | all four | Without either, every alert degrades to logs. That is what hid a two-day council outage in November. |

---

## 6. Let control-plane run · *no action, just watch*

`strategies` is currently 0 rows after the reset, and `decisions.strategy_id` is a foreign key to
it, so **nothing can be journalled until `ensureStrategy()` runs on boot**. The stock cron fires at
14:30 UTC on weekdays and recreates the rows itself.

**Verify after the next fire:**

```sql
SELECT strategy_id, asset_class, status FROM strategies;
SELECT count(*) AS decisions_since_reset FROM decisions;
```

**Expect:** two strategy rows (`default-stock-v1`, `default-crypto-v1`). If `strategies` is still
empty after a scheduled run, control-plane is failing before `initScheduler()` — check its logs for
the preflight error, which names the missing variable.

---

## 7. Unfreeze crypto · *Render*

On **control-plane-crypto**, set `CRYPTO_EXIT_DRY_RUN=false`.

Until this is literally the string `false`, exits only log. Held positions can then never be sold,
and the gate's `no_open_position` check rejects every new decision for that ticker — permanently.
That is what froze the crypto sleeve from 2026-11-13 onward.

The reset wiped `positions_snapshot`, so the freeze is cleared for now; the flag still needs
flipping or the same deadlock returns the first time a position is opened.

**Verify:** crypto decisions appear with verdicts other than `gate_rejected`.

---

## 8. Watch the morning brief · *no action*

`control-plane-brief` fires at 12:00 UTC on weekdays (07:00 EST / 08:00 EDT), after `execution`
fetches news at 07:40 ET.

**Verify:** `https://<ops-web>/brief` shows the day's brief. It will warn
`Macro regime unavailable — check FRED_API_KEY` until step 5 is done, and that warning is correct
behaviour, not a bug — a missing input is reported rather than silently omitted.

---

## 9. Arm the stock position manager · *Render, only when ready*

On **control-plane**, set `STOCK_EXIT_DRY_RUN=false`.

**Leave it dry for several cycles first.** The manager logs `would SELL …` with its full reasoning
on every run; read those lines and confirm it decides what you expect before letting it place
orders. This is the +30% / −20% strategy, and it is the first thing in this system that can close a
position on its own judgement.

---

## Still missing, and known

Not blockers for bring-up, but the system is incomplete without them:

- **The outcome writer.** `packages/eval` — cost model, refusing verdict, failure diagnosis, 47
  tests — has no caller. Until it exists, trades happen and nothing records whether they worked.
  The database is freshly empty, which makes this the best possible moment to add it: every trade
  from here would be measured from the first one.
- **The inbox processor.** `signal_inbox` → extractor → `expert_signals` does not exist, so captured
  messages would be stored and never read.
- **Regime wiring.** `scoreMacroRegime` and `scoreGeopoliticalRegime` have no callers; the brief
  passes `null` and reports the gap.
- **The Chrome extension.** The Discord capture client itself.
- **M0 — rotate every secret ever stored in Railway and delete the project.** Open since the
  October breach disclosure. This is the gate before real capital, not before paper trading.
