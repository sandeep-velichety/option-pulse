# Decision Log — OptionPulse → Trading Council

A chronological record of why this project pivoted, what was decided, and what's
actually been built. Written so this history survives independent of any single
conversation — anyone (or any future session) picking this repo up cold should
be able to read this and understand how we got here.

Companion documents (published as web artifacts, referenced throughout):
- **Council Protocol** — full architecture ADR: agent design, capital/risk framework, adaptive strategy loop, macro data pipeline, phased roadmap
- **Ship Order** — reconciled MVP build plan: verified against the live repo, sequenced into 6 milestones, explicit scope verdict

---

## 1. Starting point: what OptionPulse was

Before any of this, `option-pulse` (still intact on `main`) was a single-page
options-trading **advisory dashboard** — not a trading platform. Node/Express
server (`server.js`, 162 lines) + one 5,040-line `index.html`. It generated
LLM-driven options signals from Alpaca market data and Claude, but never placed
a trade; "paper trades" were self-typed by the user into `localStorage`.

An architecture + backend review of that codebase surfaced real problems, later
folded into the pivot decision:

- **`/api/signals` was a fully open, unauthenticated proxy** to the Anthropic
  API — any caller could control `model`, `max_tokens`, and spend the account's
  API budget.
- **`/api/prices` similarly proxied Alpaca's market-data API unauthenticated**,
  using the *trading* key (data key and trading key are the same key in
  Alpaca) — read-only, but a live example of the coupling that later shaped the
  execution-service design.
- **`/api/health` leaked the first 8 characters of `ALPACA_KEY`** in a public
  response.
- **The VIX calculation was wrong** — it used `VIXY price × 10` as a stand-in
  for the real VIX index (off by roughly 10x), feeding directly into risk-tier
  logic.
- **A full options-chain/Greeks endpoint existed server-side but was never
  called by the frontend** — every IV figure the LLM cited was effectively
  hallucinated.
- **Two dead endpoints** (`/.netlify/functions/signals`) were left over from a
  prior Netlify deployment and silently broken in production.
- The app's catch-all route (`app.get('*')`) returns HTTP 200 (the SPA shell)
  for *any* unmatched path — meaning a missing API endpoint looks like a JSON
  parse error, not a 404. Worth remembering for any future debugging on `main`.

## 2. The pivot decision

Goal: turn this into a fully automated, multi-agent trading system —
council-governed, spanning stocks, crypto, and prediction markets — rather
than an advisory tool a human has to act on manually.

**Early research findings that shaped the design:**

- **Robinhood has no public trading API.** Alpaca is the credible
  programmatic execution path for stocks and crypto; Polymarket has its own
  execution API for prediction markets — but see below.
- **Polymarket's international CLOB is illegal for US persons to trade on**
  (geoblocked since the Jan 2022 CFTC settlement; VPN circumvention violates
  ToS and risks fund forfeiture). Kalshi is the compliant path — CFTC-designated,
  and critically, it has a demo sandbox, which Polymarket US does not.
- **Kalshi bans war/military/violence/assassination markets outright** — a
  CFTC-level policy, not a Kalshi quirk, and increasingly being formalized
  industry-wide. This directly affects the "follow the wars" ask: no compliant
  US venue currently lets you trade war outcomes. Conflict/geopolitical signal
  still flows to the Stock and Crypto specialists as macro context — it just
  never becomes an executable prediction-market position.
- **Polymarket's read-only Gamma API is *not* geoblocked** — only order
  placement is restricted for US users. This unlocked a "best of both" design:
  Polymarket serves as a legal historical/live **reference and calibration
  feed** (bigger, richer catalog), while Kalshi remains the only venue that
  ever holds funds or places an order. See Council Protocol §5.4.1.

## 3. Architecture decisions (Council Protocol)

The full reasoning lives in the Council Protocol artifact; the load-bearing
decisions:

- **The council is not three LLMs voting.** Three roles — Allocator (proposes),
  Risk Officer (checks against hard limits), Adversary (red-teams) — run a
  fixed sequence: propose → parallel critique → one revision → a **code-only**
  veto gate. LLMs argue; a deterministic, unit-tested pure function converts
  the outcome to a dollar amount (fractional Kelly, capped) and a pure-function
  risk gate validates before anything submits. **The LLM never outputs a
  dollar amount and never places an order.**
- **The objective function, in priority order:** (1) never let the account
  reach zero — a hard constraint enforced by circuit breakers, not a soft LLM
  preference; (2) compound small, reliable edges as the primary return
  source; (3) small, capped bets on asymmetric payoffs, opportunistically.
  Every recommendation carries a `bet_class` (`core` vs `asymmetric`) —
  `core` uses quarter-Kelly sizing capped at 5% NAV; `asymmetric` is flat-capped
  at 1% NAV per position (5% aggregate) *regardless of stated conviction*,
  because an LLM's confidence on a true longshot is mostly noise.
- **"Killing an agent" means retiring a strategy version, not the agent.**
  Agents are persistent identities; strategies are versioned policies that
  hold capital. Death = retirement + capital clawback + tombstone + mandatory
  cooldown — real consequences without an unrecoverable system or perverse
  in-context incentives (the existential framing never appears in any prompt).
- **Diversification is enforced as allocation bands in code plus a
  correlation gate** — not a mandate to always be invested. Every sleeve,
  every cycle, is free to hold cash when nothing clears the bar. Abstention is
  a first-class, expected output, not a failure state.
- **The adaptive strategy loop** now includes a per-trade post-mortem
  (classifying every closed position as thesis-right/thesis-wrong/execution-bug/
  lucky-win/resolution-mismatch), a "tune before you replace" step before full
  strategy retirement, and a **Strategy Observatory** — a planned read-only
  dashboard tab for active strategies, performance, failure breakdown, and the
  tombstone graveyard (Tier 2/3 scope, not MVP).

## 4. MVP specification (Ship Order)

Four specialist passes (software architecture, backend, frontend, devops) each
broke Tier 0 into development stories; **enterprise-cto then verified every
claim against the live repo** before reconciling them — this caught real bugs
the four lanes missed individually:

- Frontend's dead-code count was wrong (2 live Netlify calls, not 5).
- Two exposures nobody had individually flagged as severely as they warranted:
  `/api/signals` is a full public Anthropic **gateway**, not just a spend risk;
  `/api/prices` leaks the Alpaca trading key.
- **`/api/ops/*` had no owner** in a two-headless-process topology — resolved
  by adding a third minimal `ops-web` service holding SELECT-only DB
  credentials, no Alpaca or Anthropic keys.
- **`trade_intents`** — the entire inter-process communication mechanism —
  was missing from the backend's actual schema. Added.
- Reconciliation had been specified three separate times across three lanes as
  if they were three features; consolidated into one module, three triggers.

**Supabase decision** (mid-review pivot from plain Postgres): Pro tier (Free
has zero backup retention and pauses after ~7 days idle — incompatible with a
30-day unattended run), Supavisor **session-mode** pooling (this is long-lived
cron/worker processes, not a serverless fleet — transaction mode would disable
prepared statements and break the advisory-lock scheduler guard), `node-pg-migrate`
over Prisma or the Supabase CLI, and an explicit **no** on using Supabase's
auto-generated Data API/RLS for the ops page — it would reintroduce the exact
"public endpoint, weak guard" failure mode this whole pivot exists to fix.

**Sign-off:** approved to build, conditional on three additions (a backup
restore drill, halt-state transition alerting, and explicit UTC/DST discipline
in the scheduler) plus the key-rotation/deployment-teardown steps happening
first. Framing for all future scope questions: *the 30-day unattended clock is
the critical path, not the feature set* — the only test for adding anything
else is whether it must exist before the clock starts or can land while it's
already running.

## 5. What's actually been built

**2026-08-30 — Branch created, legacy code removed, monorepo scaffolded.**

Per user decision: `main` stays untouched (still the live-on-GitHub OptionPulse
dashboard); all new work happens on `poc/trading-council`, pushed to `origin`.

- `0115989` — removed `server.js`, `public/index.html`, `railway.json`,
  `package.json` (the CTO review found nothing in the legacy codebase worth
  preserving beyond the Alpaca fetch shape and Anthropic call plumbing, both
  small enough to rewrite cleanly).
- `7487ac5` — scaffolded the npm-workspaces monorepo per Ship Order Milestone 1:
  - `packages/contracts` — Zod schemas for all five inter-service contracts
    (`MarketSnapshot`, `StockRecommendation`, `CouncilVerdict`, `TradeIntent`,
    `GateResult`), including the numeric-range validation layer (conviction
    0–1, horizon-day bounds) that Anthropic's structured-output JSON Schema
    cannot express on its own.
  - `packages/db` — migration tooling wired (`node-pg-migrate`), no migrations
    written yet — blocked on a live Supabase project connection string.
  - `services/control-plane`, `services/execution`, `services/ops-web` — each
    boots to a stub that **asserts its own credential isolation at runtime**
    (e.g. `control-plane` throws immediately if `ALPACA_KEY` is present in its
    environment) — enforcing the "no process holding a broker or LLM
    credential accepts public inbound traffic" invariant from day one, not as
    an afterthought.
  - Verified before committing: `npm run typecheck` and `npm run build` pass
    clean across every workspace; all three services boot and exit cleanly;
    the credential guards were manually triggered and confirmed to throw;
    `StockRecommendation` was fed `conviction: 1.7` and correctly rejected it.

**2026-08-30 — Railway deployment discussed, not yet executed.**

Plan: one Railway project, three services, using Railway's monorepo
root-directory support — `control-plane` as a native **Railway Cron Job**
(not a persistent process, sidestepping the "redeploy silently skips a
scheduled fire" risk), `execution` and `ops-web` as persistent services, no
public domain on `control-plane` or `execution`. Caveat: Railway evaluates
cron schedules in **UTC only** — the plan is to have the job check
`America/New_York` local time on wake and no-op outside the intended window,
rather than hardcode a UTC offset that drifts across the DST boundary the
30-day run will cross.

**Not yet done:** Railway CLI is installed but unauthenticated on this
machine (`railway login` requires an interactive browser flow only the user
can complete) — config files not yet written, nothing provisioned.

**2026-09-01 — Standing process rule + architecture/deployment/interaction docs.**

- Added `CLAUDE.md` with a standing instruction: update this file at the end
  of every session that makes a real change, and a restatement of the
  credential-isolation invariant so it's enforced regardless of which session
  or agent touches the code.
- Added three diagram-level docs, all Mermaid (renders natively on GitHub),
  kept in-repo for the same reason this log is — they don't depend on the
  Council Protocol / Ship Order web artifacts staying reachable:
  - `docs/ARCHITECTURE.md` — component diagram (services, Supabase tables,
    external APIs, the "no public inbound traffic to a credentialed service"
    invariant drawn explicitly), the credential/DB-role matrix, a full
    decision-loop sequence diagram (scheduler → specialist → council →
    sizer → gate → `trade_intents` → execution → Alpaca → reconciliation),
    and a live-vs-planned status table by architectural layer.
  - `docs/DEPLOYMENT.md` — the Railway topology from the prior discussion,
    now diagrammed: one project, three services, `control-plane` as a native
    Railway Cron Job (not persistent) specifically to avoid the "redeploy
    silently skips a scheduled fire" risk, no public domain on
    `control-plane`/`execution`. Documents the UTC-only cron caveat and the
    App-side `America/New_York` window check that resolves it.
  - `docs/USER_INTERACTION.md` — the operator interaction model: a routine
    diagram (no action needed), an exception diagram (alert → investigate →
    maybe act), and a table mapping every trigger to whether a human sign-off
    is mandatory (L3/L4 circuit breakers and strategy promotion always are,
    per Council Protocol §3.11/§4.3 — no automated path resumes trading after
    a portfolio-level halt).
- No code changed in this pass — documentation only.

**2026-09-01 (cont'd) — RAG feasibility review; LLM token/prompt observability designed.**

- Ran a three-specialist review (backend-systems-architect, software-architect,
  enterprise-cto) on whether to build a RAG pipeline (embeddings + vector
  search) for the planned macro pipeline, agent memory store, post-mortem
  lessons, and strategy graveyard. **Unanimous defer.** Key reasons: the
  system's identical per-day `MacroContext` is a perfect prompt-cache prefix
  on `claude-opus-5` — per-agent semantic retrieval would break that caching
  for worse determinism; Anthropic's own Managed-Agents memory store uses
  plain file-based `grep`/`glob`, not vector search, for the same use case;
  every candidate consumer is Tier 2/3 and unbuilt, failing the "must exist
  before the clock starts" test cleanly; and unlike the deadman switch/spend
  cap (cheap now, expensive later), RAG is expensive now and cheap to add
  later (`CREATE EXTENSION vector` plus a column, once real data exists).
  **The one time-sensitive piece:** whatever tables the macro/memory/post-mortem
  data lands in must retain raw source text verbatim (not just a derived
  summary) plus a stable id/`created_at`/`kind` discriminator and a JSONB
  tags column — a schema decision, free now, that forecloses nothing later.
  Concrete revisit triggers: assembled knowledge block exceeds ~50k tokens in
  a single prompt, post-mortem lessons exceed ~200 records, or a second
  hand-written heuristic is needed to decide which tagged lessons to include.
- Discussed whether Kalshi/Alpaca/crypto integration should go through an
  MCP server or Claude Code Skills rather than plain in-code API calls.
  **Resolved: production order execution stays traditional in-code API
  calls — not actually an open question, since it follows directly from the
  existing "LLM never places an order" credential-isolation invariant
  (Council Protocol §5.1). An MCP server giving an LLM live tool-calling
  access to submit orders would reopen exactly the prompt-injection blast
  radius that invariant exists to close.** Live MCP/tool access mid-reasoning
  is also a poor fit for the specialist agent's market-data reads specifically
  because `MarketSnapshot` is pre-fetched and hashed (`input_hash`) so every
  decision is reconstructable from an exact, immutable input — live tool
  calls would break that audit guarantee. Where MCP/Skills *do* fit: purely
  as dev-time tooling (querying paper accounts, inspecting sandbox endpoints
  while building `services/execution`), separate from the shipped system, and
  as reference Skills (curated API knowledge — auth, gotchas, rate limits) to
  help write the traditional integration code accurately. Neither built yet.
- **Designed (not yet migrated) LLM token/prompt observability**: extended
  the `agent_runs` schema with `prompt_version_hash`, `messages` (the exact
  rendered prompt sent), `effort`, `stop_reason`, and full token/cost columns
  (`input_tokens`, `output_tokens`, `cache_read_input_tokens`,
  `cache_creation_input_tokens`, `cost_usd`); added a `prompt_versions` table
  to dedupe system prompts (a new hash marks exactly when a prompt changed);
  added an `llm_cost_by_role_day` aggregation view, including a cache-hit-ratio
  column that doubles as an early warning if the `MacroContext` caching
  benefit above ever regresses. Rationale: this is one-way — token/prompt
  data can't be recovered for calls that already happened, so it ships in
  migration 001 with everything else, not bolted on later. Full design in
  `docs/ARCHITECTURE.md`; `packages/db/README.md` updated so migration 001
  doesn't miss it.

**2026-09-24 — M3: Kelly sizer + risk gate implemented; TimesFM architecture decided.**

- Added `packages/sizer` — pure TypeScript module, no external runtime dependencies.
  - `kellySizer(recommendation, convictionAdjustment, nav, asymmetricNotionalOpen) → SizerOutput`
    — fractional Kelly (f* = edge / variance_period), then quarter-Kelly for `core` bets capped
    at 5% NAV, flat 1% NAV for `asymmetric` bets (5% aggregate cap); five `cap_applied` paths
    (`none`, `kelly_cap`, `floor`, `asym_flat_cap`, `asym_aggregate_cap`).
  - `riskGate(intent, snapshot, portfolio, config?) → GateResult` — nine named checks
    (`market_open`, `symbol_tradable`, `circuit_breaker_clear`, `daily_loss_limit`,
    `portfolio_drawdown`, `no_duplicate_intent`, `notional_positive`, `notional_hard_cap`,
    plus `asym_aggregate_ok` for asymmetric positions); returns ALL results not just first
    failure; validates final output through the `GateResult` Zod schema before returning.
  - 29 unit tests covering all cap paths, edge cases (negative edge, zero variance,
    conviction clamping, aggregate exhaustion), and all gate failure modes including
    multi-failure reporting; `vitest run` passes clean.
- Added optional `fm_forecast` field to `SymbolSnapshot` in `packages/contracts/src/market-snapshot.ts`
  — `{ point, q10, q90, horizon_days } | null | undefined`. Null when the forecaster service
  is not running; specialists must handle both cases. Backwards-compatible (optional field).
- **TimesFM architecture decision.** The timeseries foundation model (Google TimesFM,
  ~200M params) will run as a separate `services/forecaster` Python sidecar on Railway.
  TypeScript cannot run PyTorch natively; the CPU-only MLX variant is Apple Silicon only and
  not deployable on Railway's Linux workers. The forecaster accepts a price series over
  internal HTTP (no public domain), returns FM quantile forecasts, and `control-plane` calls
  it during snapshot assembly. **No new council agent:** the FM output is structured numeric
  data fed as a field in `MarketSnapshot`, not a council vote — existing specialists incorporate
  it in their prompts. Revisit a dedicated Quant Specialist seat in Tier 2 if independent FM
  argumentation in the council becomes valuable. `services/forecaster` and the snapshot
  assembly call are Tier 2 scope; the schema slot is free and the decision is made.

**2026-09-25 — M5: Control-plane implemented (hybrid Jev + Anthropic council).**

Decided to use **Jev** (TypeSafe AI, `@typesafe-ai/sdk ^0.6.0`) as the decision classifier for
the Risk Officer and Adversary council seats, with Anthropic (`claude-sonnet-4-6`) retained for
the Allocator (initial thesis + revision pass). Jev is a "System One Model" — not an LLM; it
takes a structured state + named questions and returns calibrated probability answers
(`noul`, `choice`, `score`) at 70–500ms latency and ~400x lower cost than frontier LLMs.

**Why Jev for Risk Officer and Adversary, Anthropic for Allocator:**
- Allocator needs free-form narrative reasoning: catalysts, macro context, qualitative thesis
  synthesis — this is a generation task that requires a language model.
- Risk Officer and Adversary return binary verdicts (veto: yes/no) with a category. That is
  a classification task — exactly Jev's intended use case. No free-form text generation required.
- `codeVetoGate()` remains a pure function: `approve` iff neither Jev classifier fires veto.
- When a veto fires, the Allocator gets one revision pass (second Anthropic call) to decide
  whether to maintain or withdraw the recommendation.
- On clean sessions (no veto): 1 Anthropic call + 2 Jev calls. On vetoed sessions: 2 Anthropic
  calls + 2 Jev calls.

Built the full `services/control-plane` service in 10 TypeScript modules. Typecheck clean.

- `src/types.ts` — shared internal types: `AgentRunRecord`, `PendingIntentData`, `SessionResult`.
- `src/db.ts` — `pg.Pool` wired to `DATABASE_URL`, cp_role credentials.
- `src/anthropic-client.ts` — Anthropic singleton + `computeAnthropicCost()` (pricing for
  `claude-sonnet-4-6`).
- `src/jev.ts` — `TypeSafeClient` singleton; `callJevAdversary()` and `callJevRiskOfficer()`.
  Both use `noul()` for veto probability, `choice()` for category classification.
  Token counts from `response.usage.input_tokens` (not estimated).
- `src/prompts.ts` — Allocator system prompts, RECOMMENDATION_TOOL and REVISION_TOOL JSON
  Schema definitions for Anthropic tool_use.
- `src/allocator.ts` — `callAllocator()` (initial thesis, forced tool_use → `StockRecommendation`
  Zod parse) and `callAllocatorRevision()` (revision pass with Jev critique context).
- `src/council.ts` — `runCouncil()`: Allocator → parallel Jev classifiers →
  `codeVetoGate()` → optional Allocator revision → `kellySizer()` → `riskGate()` → assembles
  `SessionResult` including `PendingIntentData` if approved.
- `src/journal.ts` — `writeJournal()`: upserts `prompt_versions`; then in one deferred-FK
  transaction: INSERT all `agent_runs` rows (deferred FK), INSERT `decisions`, INSERT
  `trade_intents` if approved; `ensureStrategy()` creates the default strategy on first run.
- `src/scheduler.ts` — `runCycle()`: ET window check (9:30–10:30 AM weekdays), snapshot
  staleness check (30-min threshold), daily spend cap check (default $2/day), loads portfolio
  state from DB, calls `runCouncil()` + `writeJournal()`.
- `src/index.ts` — credential guard (Alpaca keys must be absent), cron
  `* 9,10 * * 1-5 America/New_York` (minute-level), SIGTERM handler, `RUN_ONCE=true` mode
  for smoke tests.

**Env vars required:** `DATABASE_URL`, `ANTHROPIC_API_KEY`,
`WATCH_SYMBOLS` (comma-separated), `INITIAL_NAV` (default 100000), `DAILY_SPEND_CAP_USD`
(default 2.00), `ANTHROPIC_MODEL` (default claude-sonnet-4-6).
`TYPESAFE_API_KEY` is optional (only consumed when `USE_JEV=true`; see 2026-09-26 entry).

**2026-09-26 — USE_JEV feature flag; LLM-based classifier fallback; Jev stripped from deployment docs.**

TypeSafe AI paused new signups, making `TYPESAFE_API_KEY` unavailable to deploy.

**Decision:** add `USE_JEV` env-var feature flag (default `false`) with a clean fallback path so the
system deploys and runs without any Jev credentials. The flag is not a temporary hack — Jev's System
One classifier is still the intended production path when signups reopen; the flag selects between
two implementations of the same interface.

**Changes:**
- `src/types.ts` — added shared `AdversaryResult` and `RiskOfficerResult` interfaces (previously Jev-specific).
- `src/jev.ts` — converted top-level credential check to **lazy init** (`getJev()` helper). Module
  loads cleanly when `USE_JEV=false`; TYPESAFE_API_KEY is only read if `getJev()` is actually called.
- `src/prompts.ts` — added `ADVERSARY_SYSTEM_PROMPT`, `ADVERSARY_TOOL`, `RISK_OFFICER_SYSTEM_PROMPT`,
  `RISK_OFFICER_TOOL` for the LLM fallback path.
- `src/llm-classifiers.ts` — new module: `callLlmAdversary()` and `callLlmRiskOfficer()` using
  Anthropic `tool_use` forced-tool-call mode. Returns the same `AdversaryResult`/`RiskOfficerResult`
  shapes as the Jev path. `veto_confidence` is `0.9`/`0.1` (LLM gives binary, not calibrated prob).
- `src/classifiers.ts` — new routing module: reads `USE_JEV`, dynamically imports either `jev.ts` or
  `llm-classifiers.ts` so the unused SDK is never loaded. Exports `callAdversary()`, `callRiskOfficer()`,
  `classifierBackend()`.
- `src/council.ts` — replaced `buildJevAgentRunRecord` (hard-coded `JEV_MODEL`) with
  `buildClassifierAgentRunRecord` (uses `classifierBackend()` for the `model` field and `role` tag).
  Calls `callAdversary()`/`callRiskOfficer()` from `classifiers.ts`. Typecheck clean.
- `docs/DEPLOYMENT.md` — removed `TYPESAFE_API_KEY` from architecture diagram, pre-flight checklist,
  and control-plane env vars table. Left a commented `USE_JEV=true` hint for when it reopens.
- `.env.example` — removed `TYPESAFE_API_KEY` from required section; added `USE_JEV=false` with a
  comment explaining when to flip it.

**Cost on default path (USE_JEV=false):**
- Clean session (no veto): 3 Anthropic calls (Allocator + LLM Adversary + LLM Risk Officer).
- Vetoed session: 4 Anthropic calls (+ Allocator revision).
- When `USE_JEV=true`: 1 Anthropic call (Allocator) + 2 Jev calls; vetoed: 2 + 2.

**2026-10-04 — Supabase provisioned; control-plane smoke test passed.**

- Created Supabase Pro project (region: us-east-1). Migration 001 applied manually via
  SQL Editor (all 11 tables, indexes, views, DB roles, grants).
- Three scoped login users created: `cp_user` (cp_role), `exec_user` (exec_role),
  `ops_user` (ops_role). All three connection strings wired into `.env`.
- Three Supabase-specific fixes applied that weren't in the migration:
  1. `GRANT USAGE ON SCHEMA public TO cp_role, exec_role, ops_role` — Supabase requires
     explicit schema-level usage grant (not automatic like vanilla Postgres).
  2. `GRANT INSERT ON strategies TO cp_role` — `ensureStrategy()` does an upsert on boot;
     the migration only granted SELECT. Fixed in SQL Editor; migration file not yet updated.
  3. `ALTER TABLE ... DISABLE ROW LEVEL SECURITY` on all 10 tables — Supabase enables RLS
     by default; our role-based model (cp_role/exec_role/ops_role) makes RLS redundant and
     it blocked the first write.
- **Smoke test result:** `RUN_ONCE=true` control-plane boot → DB connected → strategy row
  seeded → "outside trading window, skipping cycle". Clean exit. DB, credentials, and
  scheduler logic all verified end-to-end.
- Supavisor session-mode URL format: usernames must include the project ref suffix
  (`cp_user.PROJECT_REF`) — plain username fails with ENOIDENTIFIER at the pooler.

**2026-11-12 (cont'd) — Traceable control-plane cycles.**

No stock decision had ever been recorded and nothing explained why. Added `log.ts` (`clog`/`cerr`): every
stock/crypto cycle now logs `start → snapshot → portfolio → allocator → classifiers → risk_gate` and one terminal
`done`/`skip`/`error` line (with failing `stage`, error name, HTTP status, Zod issues). The Allocator now
captures its raw output when schema validation fails (previously an abstain with an invalid field threw an error
that left no trace — the leading hypothesis for zero stock decisions). Failed cycles and stale-data skips are
persisted via `journal.writeCycleNote` as `decisions` rows (`schema_failure` / `stale_snapshot`, deduped) so they
appear on ops-web `/decisions`. `RUN_ONCE` now isolates stock and crypto cycles so one cannot stop the other.
Test caveat: the node `pg` driver ignores `PGOPTIONS`, so a "read-only" dry run actually wrote two fake
`schema_failure` rows (fake API key) to production `decisions`; they must be deleted as super-user
(`decisions` is append-only for `cp_role`).

**2026-11-20 — Stock trades were approved but ALL FAILED at Alpaca; two order-format bugs fixed.**

After the key was replaced (2026-11-16 ~23:07 UTC) the council ran normally: 34 crypto abstains + 1 crypto gate_reject
(ETH, `no_open_position` — held) and, for the first time, three real stock decisions, all APPROVED: NVDA short (11-17,
11-18) and AAPL long (11-19), each ~5% NAV ($4.9k). All three intents ended `failed`; Alpaca shows ZERO orders for
those days (rejected before creation) while the account is healthy (ACTIVE, shorting enabled, not blocked, AAPL/NVDA
tradable+shortable+easy-to-borrow). Cause (inferred from Alpaca's rules + the stored values; the exact API message is only in
the Render execution logs): (1) quantity was `notional/price` with no rounding → 13.97 / 31.72 / 31.59 shares, but
fractional quantities are invalid on bracket orders and on short sales; (2) bracket stop/target prices had 4 decimals
(343.0084, 126.7225) but Alpaca requires whole cents above $1. Fixes: `wholeShares()` in `packages/sizer` (round DOWN,
never exceeds sized notional; 6 tests) used by the council for stocks (crypto stays fractional); `buildBracket` rounds
stock prices to cents; `order-submitter` defensively floors stock qty and rounds bracket prices to cents so stale
intents cannot reach Alpaca malformed; a stock position too small for one share is `gate_rejected` with a clear reason.
Lost trades are not replayed (intents expired). Lesson: the council had been "working" for days while 100% of its
stock output failed downstream — monitor intent outcomes, not only decisions.

**2026-11-20 (cont'd) — Minimum one share for core stock trades.**

Follow-up to the whole-share fix (user: "if not fractional do a whole share trades"). Stocks stay whole-share (fractional is
invalid on bracket orders and shorts). New: if the sized amount rounds to 0 shares but ONE share still fits under the gate's
5%-of-NAV hard cap, the council trades that one share instead of rejecting as too small (`wholeShares(..., maxNotionalUsd)`,
4 tests). Applies to `core` bets only — asymmetric bets are a fixed 1% of NAV with a 5% aggregate budget and are never
rounded up. If one share exceeds the cap the decision is `gate_rejected` with the cap and price in the reason.

**2026-11-16 (cont'd) — Key failures are now reported immediately, and fail the run.**

The first alerting attempt (after the 11-15 outage) was not immediate: it fired only after a whole cycle failed, only if a
snapshot had loaded, only by email, and the cron still exited 0 so Render showed green while the council was dead.
Now: (1) `auth-alert.ts` probes the Anthropic key with the free `models.list` at the start of every run and reports a
401/403 immediately; (2) the run exits non-zero (`process.exitCode = 1`) so Render marks the cron failed and notifies;
(3) the cycles still run — crypto stops/exits need no LLM and must keep working; (4) alerts dedupe via a `decisions` note
(6h), so Render's every-run failure is the repeating signal and email/webhook is not spammed; (5) `packages/alerts` gains
`ALERT_WEBHOOK_URL` (Slack/Discord) next to Resend email, plus `sendAlertOnce` (in-memory cooldown) for long-running
workers; (6) `execution` detects Alpaca `AuthError`/`PermissionError` at every call site (snapshots, crypto snapshots,
order placement, reconciliation, claim loop) and alerts once per 6h per process. Pure classifiers are unit-tested
(`errors.test.ts`, `alpaca-auth.test.ts`); verified end to end with fake keys and a dead database (no writes).
Operational gap that remains: with neither `ALERT_WEBHOOK_URL` nor `RESEND_API_KEY` set, alerts only reach logs.

**2026-11-16 — Council outage: Anthropic key rejected since 2026-11-15 08:00 UTC; "no stock trades" explained.**

No stock trades on Mon 11-16 because NO council cycle succeeded — stock and crypto alike failed with
`401 invalid x-api-key` (21 consecutive failures; last good decision 2026-11-15 06:01 UTC, first 401 at 08:00 UTC,
~03:00 ET Sunday). The stock cycle fired on time (14:31 UTC) with a healthy snapshot (210 bars, technicals present —
the 11-13 bars fix works) but died at stage `council`. Not a code or market problem; the key was revoked/rotated and
the services were not updated. Fix is operational (new key on BOTH control-plane services). Code change: an
authentication failure is now recorded once per 12h and emails an alert (`Council DOWN: Anthropic API key
rejected`); `writeCycleNote` returns whether it wrote. The 2-day silence is the lesson: failures were visible in logs
and `/decisions` but nothing pushed them to a human.

**2026-11-14 — Cost-averaging position manager for crypto (user request), with review fixes.**

Request: "employ averaging to get out of bad positions" — refined to: do NOT always buy the low; average only when it
makes sense, and sell at the *lowered* average cost (below the original entry) for a reduced loss or a profit.
Built `packages/sizer/src/averaging.ts` (`managePosition`: hold/add/exit, pure, 27 tests) and wired it into
`control-plane/src/exits.ts`; adds/exits are trade_intents executed by execution (control-plane still holds no
Alpaca credentials). Adds need: ≥7% discount to the last add/avg cost, today's drop <3%, not a high-volume (z≥3)
down day, ≥1% bounce off the 7-day low, post-add break-even within 12% of price, and risk limits (halt, drawdown,
daily loss, ≤5% NAV cost cap, ≤2 adds) — otherwise HOLD with every blocker logged. Exits: recovery, loss-reduction
(stalled recovery), take-profit, 45-day time exit when losing. Ladder state is reconstructed from submitted buy
intents since the last sell (cp_role cannot read fills); post-mortems map the new exit reasons.
Flags default SAFE: `CRYPTO_AVERAGING_DRY_RUN=true`, `CRYPTO_EXIT_DRY_RUN=true` (nothing trades until flipped);
`CRYPTO_AVERAGING_ENABLED=false` restores the old fixed stop. On real data (2026-11-13 close) it declines to
average ETH/BTC: selloff −4.4%/day, volume z 5–10σ, new 7-day lows (and BTC is over the cost cap).
Adversarial review (3 reviewers + skeptics, 11 raised, 3 confirmed) found: (1) **averaging mode had dropped the
price stop** — only a 3%-of-NAV stop and a ladder-exhausted stop remained, so a small or un-averageable position
could fall ~50–100% before the 45-day clock; fixed with a price stop 20% below the last add/avg cost (10% once the
ladder is used up), independent of NAV and adds; (2) a `submitted` intent blocked management of its ticker for the
full 8h expiry (including stops right after an add); now blocks only 15 minutes; (3) docs/render.yaml lacked the new
flags. Note: BTC (−18.5% vs avg) sits ~2% above the new −20% stop.

**2026-11-13 (evening) — First healthy day; found why stock snapshots were empty.**

After the evidence.value fix, 13 council decisions landed in one day (12 crypto abstains every 2h + the first-ever
stock decision, SPY at 14:31 UTC), $0.24 total spend, no trades — correct in a broad selloff (BTC ~11% under its
MA200, volume z ≈ 10σ = distribution). The stock decision was an abstain on *bad data*, not on the market: the
14:30:02 snapshot had `last=0` everywhere, and stock snapshots never had technicals (ma20/atr/vol all null).
Cause: `getStockBarsFor` was called with `limit: 210` and no `start`; Alpaca then defaults to "since the start of
today" → zero bars before the open, one partial bar after. Fixed: `start = now − 420d`, no `limit` (ascending sort
+ limit would return the oldest bars), keep the latest 210; verified live (1 bar → 290 bars). A symbol with no
bars or a non-positive price is now recorded as *missing* rather than written as 0, and control-plane skips a stock
snapshot with no priced symbols (`stock_snapshot_has_no_prices`). Also: crypto abstains/intents were labelled
`default-stock-v1`; journal now uses the intent's own strategy/sleeve, and the crypto strategy for intent-less
crypto decisions. Still open: `FRED_API_KEY` unset (vix=0), migration 002 not applied (`post_mortems` absent),
`CRYPTO_EXIT_DRY_RUN` still true (BTC −$961, ETH −$128 unrealized).

**2026-11-13 — ROOT CAUSE of "no stock decisions / no abstains": evidence.value validation.**

The new cycle logging captured it on the first real run: `AllocatorOutputError ... evidence.4.value: Invalid input`.
The Allocator was ABSTAINING correctly (BTC/ETH in downtrends, weak volume) but cited an absent field with
`"value": null`; `Evidence.value` only accepted string|number (objects were already stringified). The Zod failure threw
inside the cycle before any journal write, so every abstain crashed silently — which is why the database has zero
`abstain` rows and zero stock decisions in five weeks (the market was mostly "nothing to do"). Fixed in
`packages/contracts/src/recommendation.ts`: null/undefined → `"unavailable"`, booleans → strings (evidence.value is
documentation, not a decision input). Numeric bounds (conviction 0–1, etc.) are unchanged and still enforced; 6 new
contract tests. Lesson: a validation error on the Allocator's *abstain* path is invisible without logging — the
raw-output capture added the day before is what exposed it.

**2026-11-13 — `control-plane-crypto` cron failed: DATABASE_URL not set on that service.**

Render log: `Error: [control-plane] DATABASE_URL is required` at `db.js` load, exit 1. Cause is configuration, not
code: Blueprint secrets (`sync: false`) start empty on each newly created service and Render services do not share
environment, so values entered on `control-plane` do not reach `control-plane-crypto`. Added `preflight.ts`
(first import of `index.ts`) so a missing `DATABASE_URL`/`ANTHROPIC_API_KEY` is reported with the service name and
where to set it, plus `explainBootError` (cause + fix for password/pooler-user/permission/host errors) and a
`connected to database as <user>` boot line.

**2026-11-12 — Incident review: why trading stopped, and the fixes.**

Read the production database (read-only) after "no trades are happening". Findings, all confirmed in data:
- **Last decision was 2026-11-06; zero stock decisions ever; zero abstains.** 25 decisions, all BTC/ETH
  (13 gate_rejected, 7 approve, 5 reject). Crypto fills did happen (BTC ~0.062, ETH ~0.448 held, both
  underwater); `execution` is healthy (NAV/snapshots current).
- **Root cause of crypto freezing:** trade_intents reach `submitted` and nothing ever advances them;
  the gate's `no_duplicate_intent` counted every `submitted` intent forever, so BTC was blocked from
  Oct 12 and ETH from Oct 30 (13 consecutive `gate_rejected`). The same unfiltered sum also fed the
  asymmetric-exposure cap (control-plane scheduler and execution fill-writer).
- **Council was vetoing on a data gap:** `FRED_API_KEY` unset → snapshots carry `vix=0, stale_days=999`; the
  Adversary read that as corrupted macro data and cited `regime_change` on almost every run.
- **Crypto positions are never closed** (Alpaca paper has no crypto brackets) — a design gap.
- **Order bookkeeping bug:** Alpaca placement and DB writes shared one try/catch, so a DB error after a
  successful placement marked the intent `failed` while the order was live. The BTC position is ~5x its
  sized notional, consistent with this (still unreconciled: check the `orders` table).
- `post_mortems` (migration 002) was never applied; the old post-mortem writer also passed the fill price as the
  entry price (P&L always 0) and fired on buy fills.
- `control-plane` Render crons wrote nothing since Nov 6; code builds and boots from a clean clone, so the cause
  is Render-side config/secrets (logs needed). Cause of zero stock decisions is still unknown.

Fixes (this change):
1. **Intent liveness.** Only intents with `expires_at > NOW()` count as open (gate + asymmetric budget, both
   places). New gate check `no_open_position` (one position per ticker, from `positions_snapshot`, with
   `BTCUSD`→`BTC/USD` normalisation). No new statuses (the TradeIntent contract and CHECK stay as-is).
2. **VIX.** `prompt-view.regimeForPrompt` presents a missing feed as `vix: null, vix_available: false` with an
   explicit "data gap, not a signal" note; Adversary/Risk prompts say missing inputs are not evidence;
   `execution` warns once when `FRED_API_KEY` is unset; `render.yaml` declares it.
3. **Migration 002** made idempotent and shipped as pasteable SQL (`packages/db/manual/`), because the DB has no
   `pgmigrations` table. Must be applied by the user (needs super-user).
4. **Crypto exits.** Pure, tested `evaluateExit` in `packages/sizer` (stop 5–15%, take-profit 10–40%, time exit at
   horizon+1d). `control-plane-crypto` writes a decision + `sell` intent (`journal.writeExitIntent`) through the
   normal queue — control-plane still holds no Alpaca credentials; execution places the order. Exit reason is
   carried in `bracket.exit_reason` because `exec_role` cannot read `decisions`. Post-mortems now use true
   volume-weighted entry price and only fire on our exit sells. **Ships in dry-run**
   (`CRYPTO_EXIT_DRY_RUN=true`): dry-run against production data showed both positions would be stopped out
   (BTC −14.9%, ETH −9.1%, ≈ −$860 realised paper loss) — flip to `false` deliberately.
5. **order-submitter** split into placement vs bookkeeping; a bookkeeping failure now alerts and still marks the
   intent `submitted` instead of `failed`.

Security invariants unchanged; credential guards untouched.

**2026-11-08 — Hosting moved from Railway to Render after Railway's October 2026 breach.**

Railway disclosed (2026-10-21) that an unauthorized party may have accessed customer environment
variables, some decrypted, and told customers to replace all stored secrets. A `trading-council`
Railway project had been created (2026-09-26) with services `control-plane` and `execution`, but it
was never confirmed to be running, and the user reported no trades executing.

**Decision:** move to **Render**, deployed from a Blueprint (`render.yaml`). Reasons: `cron` and
`worker` are first-class service types that cannot receive inbound requests, which enforces the
"no public inbound to a credentialed process" invariant at the platform level; Docker builds from
the monorepo root reuse `Dockerfile.control-plane` / `Dockerfile.execution` unchanged. Considered
and not chosen: Fly.io (no built-in cron), Hetzner + Coolify (cheapest, but self-administered host
would hold broker/LLM keys), Cloud Run/Fargate (no reliable pricing found).

- Added `render.yaml`; secrets are `sync: false` (entered in the dashboard, never in the repo).
- Removed `services/*/railway.toml`; rewrote `docs/DEPLOYMENT.md` for Render.
- **Required operator action:** rotate every secret ever stored in Railway (Anthropic key, Alpaca
  paper keys, `cp_user`/`exec_user` DB passwords) and delete the Railway project.
- Open item: `services/execution/src/snapshot-writer.ts` defaults `FORECASTER_URL` to a
  `*.railway.internal` host (uncommitted, forecaster is Tier 2) — make it env-only before deploy.
- Security invariants unchanged; credential guards untouched.

**2026-11-08 (cont'd) — Crypto trading enabled on Render.**

Crypto support (snapshots, crypto Allocator prompt, crypto strategy, plain market orders) had been
built locally but never pushed, so the deployed build could not trade crypto. Pushed it together
with post-mortems/lessons (migration `002`), `packages/alerts`, and ops-web changes.
- `render.yaml`: new cron service `control-plane-crypto` (`0 */2 * * *`, `RUN_MODE=crypto`);
  `control-plane` now `RUN_MODE=stock`; `execution` gets `WATCH_CRYPTO_SYMBOLS=BTC/USD,ETH/USD`;
  `DAILY_SPEND_CAP_USD` raised 2→4 (cap is summed across all `agent_runs`, shared by both crons).
- `services/control-plane/src/index.ts`: `RUN_ONCE` honours `RUN_MODE` (`stock|crypto|all`).
- Both Dockerfiles now build `@trading-council/alerts` (control-plane/execution import it; the
  previous images would have failed to build).
- **Known risk:** Alpaca paper has no crypto bracket orders, so crypto positions are plain market
  orders with **no stop-loss/take-profit**; exits depend on the council/post-mortem path.
- Migration `002_post_mortems` must be applied in Supabase before deploy.

**2026-11-08 (cont'd) — ops-web `/decisions`: see proposed trades, abstains, and why.**

`services/ops-web` gains `/decisions` (`decisions-page.ts`): every council run from the `decisions`
table (not just approved `trade_intents`, which hid all abstains), with outcome filter, stock/crypto
filter, 7-day counts, and expandable detail — Allocator thesis/conviction/edge, Adversary and Risk
Officer verdicts with rationale, any Allocator revision, per-check risk-gate results, and the
resulting intent status. For abstains the Allocator's own thesis is shown as the reason (the stored
`verdict_reason` is a generic string). Fixed two latent bugs in the existing dashboard: it selected a
nonexistent `d.verdict_enum` column and called `JSON.parse` on an already-parsed JSONB value.
Added HTTP Basic auth (`OPS_PASSWORD`, required when `NODE_ENV=production`; `/health` open) because
the page exposes trading activity. ops-web holds only `ops_user`, so a public URL does not violate
the credential invariant. Added `Dockerfile.ops-web` and an `ops-web` web service in `render.yaml`.

**2026-09-24 (cont'd) — M4: Execution service implemented.**

Built the full `services/execution` service in 10 TypeScript modules. All typecheck clean;
`npm run build --workspaces --if-present` passes.

- `src/db.ts` — `pg.Pool` wired to `EXEC_DATABASE_URL`, max 5 connections, idle-client error logging.
- `src/alpaca.ts` — `Alpaca` client from `ALPACA_KEY`/`ALPACA_SECRET`, paper mode default, exposes
  the client for all other modules.
- `src/compute-technicals.ts` — pure functions, no dependencies: `ma`, `atr14`, `realizedVol20d`,
  `volumeZ20d`, `adv20d`. Handles null-returns for insufficient data throughout.
- `src/snapshot-writer.ts` — `writeSnapshot()`: fetches 210 daily bars per symbol from Alpaca
  Data, computes all technicals, fetches asset metadata, optionally pulls VIX from FRED, builds and
  validates a `MarketSnapshot` via Zod, SHA-256 hashes it, inserts into `market_snapshots`.
- `src/claim-loop.ts` — `claimAndSubmit()`: `BEGIN … SELECT … FOR UPDATE SKIP LOCKED` (up to 5
  intents per tick) → mark `claimed` → `COMMIT` → submit each outside the transaction. ROLLBACK on
  any transaction error; never throws (loop must stay alive).
- `src/order-submitter.ts` — `submitOrder(row)`: Zod-parses the DB row into `TradeIntent`; refuses
  any `APP_MODE` other than `paper`; calls `alpaca.trading.orders.bracket()`; writes to `orders`
  table; updates intent to `submitted`. On Alpaca error: marks intent `failed`, logs, does not throw.
- `src/fill-writer.ts` — `handleFill(update)`: ignores non-fill events and non-council orders;
  writes to `fills`; then does an authoritative position + account fetch and writes
  `positions_snapshot` (with asymmetric notional from open intents) and `nav_history` (peak NAV
  tracking, drawdown, daily PnL, halt_level=0 placeholder). All on fill, not on poll.
- `src/trade-stream.ts` — `startTradeStream()`/`stopStream()`: opens `TradingStream` via
  `alpaca.trading.stream()`, subscribes to trade updates, routes to `handleFill`. Uses
  `connect()`/`disconnect()` (not the non-existent `close()` — confirmed against SDK types).
- `src/reconciliation.ts` — `runEodReconciliation()`: authoritative position + NAV snapshot,
  source='eod_reconcile'; marks expired pending/claimed intents as rejected; logs summary.
- `src/index.ts` — orchestration: credential guard (Anthropic key must be absent); env-var
  validation; starts trade stream; sets up 2-second claim-loop interval; cron `*/5 9-16 * * 1-5`
  ET for snapshot writes (+ immediate boot snapshot); cron `35 16 * * 1-5` ET for EOD
  reconciliation; SIGTERM handler clears interval, disconnects stream, drains pool.

**Implementation notes:**
- The Alpaca `Bar` SDK type (`timestamp: Date, open, high, low, close, volume`) differs from the
  contracts `Bar` type (`t, o, h, l, c, v`) — mapped explicitly in `snapshot-writer.ts`.
- `TradingStream` is accessed via `streaming.TradingStream` namespace (not a direct named export)
  — the linter confirmed the import pattern.
- `TimeFrame.Day` used for the bar timeframe parameter — it's a branded `TimeFrameString`, not a
  plain string literal, so the named constant is required.
- `Position.symbol` (not `.ticker`) and `Account.lastEquity` (camelCase) are the correct field
  names per SDK types.

**2026-10-12 — End-to-end first live order submitted; four runtime bugs fixed; crypto trading live.**

Five bugs surfaced and fixed during the first live test of the full pipeline:

1. **Anthropic user-level key requires workspace ID header** (`sk-ant-usr-` keys return 400 without
   `anthropic-workspace-id`). Fixed: `anthropic-client.ts` now reads `ANTHROPIC_WORKSPACE_ID` env var
   and passes it as a default header. `ANTHROPIC_WORKSPACE_ID` added to Railway env vars for
   control-plane.

2. **`evidence[].value` schema too strict** — the `RECOMMENDATION_TOOL` input_schema leaves `value: {}`
   unconstrained, so the LLM sometimes returns objects. `packages/contracts/src/recommendation.ts`
   updated to `z.preprocess` stringify objects to JSON strings before validation.

3. **Postgres NUMERIC/TIMESTAMPTZ coercion in TradeIntent** — `node-pg` returns `NUMERIC` columns as
   JS strings and `TIMESTAMPTZ` as `Date` objects. `TradeIntent.parse(row)` was failing with
   `z.number()` and `z.string().datetime()`. Fixed: `packages/contracts/src/trade-intent.ts` uses
   `z.preprocess` on all numeric fields and `expires_at`.

4. **Alpaca does not support bracket orders for crypto** (422 `invalid crypto time_in_force`).
   Fixed: `order-submitter.ts` detects crypto symbols by `/` in ticker and submits a plain
   `alpaca.trading.orders.market(...)` order instead of `bracket()`.

5. **Alpaca crypto market orders require `timeInForce: 'gtc'`** — the SDK default of `'day'`
   is invalid for crypto. Fixed: market call passes `timeInForce: 'gtc'`.

**Crypto trading added (24/7):**
- `WATCH_CRYPTO_SYMBOLS=BTC/USD,ETH/USD` env var; execution writes crypto snapshots every 5 min.
- `CRYPTO_ALLOCATOR_SYSTEM_PROMPT` — crypto-specific prompt (long-only, 24/7 markets, higher vol).
- `runCryptoCycle()` in scheduler — no trading-window check; 15-min snapshot staleness threshold.
- Crypto cron every 2 hours in `index.ts`; `RUN_ONCE` path also runs `runCryptoCycle()`.
- Separate strategy/sleeve IDs (`default-crypto-v1`, `crypto-sleeve`) for journaling isolation.

**First live order (paper):** BTC/USD buy 0.01195073 BTC, $1,000 notional.
Alpaca order ID `93db09bf-d0d3-41a2-a174-aba3bb99de98`, status `pending_new`.
Council cost: ~$0.045 per cycle (3 Anthropic calls at `claude-sonnet-4-6`).

**2026-10-12 — Phase 2: Observability, Macro/News, Ops Dashboard, Post-Mortems.**

**F — Observability/Alerting:**
- New `packages/alerts` workspace — `sendAlert(subject, body)` via Resend REST API. Silently no-ops when `RESEND_API_KEY` is absent (never crashes the caller).
- Alert triggers wired: order failed (execution), NAV drawdown ≥5%/≥10% (fill-writer), EOD P&L summary (reconciliation), daily LLM spend cap hit (control-plane scheduler).
- Env vars required: `RESEND_API_KEY`, `ALERT_TO_EMAIL`, `ALERT_FROM_EMAIL` (all in Railway for execution + control-plane).

**A — Macro/News Pipeline:**
- `MacroContext` added to `MarketSnapshot` schema: `fear_greed_index`, `fear_greed_label`, `fear_greed_as_of`, `crypto_headlines[]`.
- `fetchMacroContext()` in execution snapshot-writer: Fear & Greed from alternative.me (no key), crypto headlines from CryptoPanic free API (`CRYPTOPANIC_API_KEY` env var, optional).
- Both ALLOCATOR_SYSTEM_PROMPT and CRYPTO_ALLOCATOR_SYSTEM_PROMPT updated to use macro_context for regime filtering.

**B — Ops Dashboard:**
- ops-web fully rebuilt: Express server with server-rendered HTML dashboard. Shows NAV cards, open positions, last 10 council decisions with reasoning, last 10 orders.
- Auto-refreshes every 60 seconds. No external assets — single self-contained page.
- Credential guard preserved (ops_role SELECT only, no Alpaca/Anthropic keys).
- Requires Railway public domain on ops-web to be viewable (add in Railway dashboard under Settings → Networking).

**C — Post-Mortem System:**
- Migration 002 adds `post_mortems` table: per-trade outcome with `classification` (thesis_right/thesis_wrong/execution_bug/lucky_win/resolution_mismatch) and `exit_reason` (take_profit/stop_loss/expired/manual).
- Auto-classification: take_profit → thesis_right, stop_loss → thesis_wrong, other → resolution_mismatch.
- `writePostMortem()` called from fill-writer when a position is fully closed.
- Last 5 post-mortems per asset class fed into Allocator prompt as "Recent Trade Post-Mortems" — council learns from history.
- **Action required:** run migration 002 SQL in Supabase SQL Editor before execution deploys.

### 2026-11-27 — Expert-signal feed (stock options predictions from a Discord channel)

**Decision.** The user follows a Discord channel where experts post stock-options predictions and cannot add a bot to it. We ingest those predictions as *unverified context* for the council, never as orders.
- **Manual path first.** `npm run signals:ingest` (control-plane) takes text the user pastes/copies from the channel, and a Claude extractor turns it into structured rows in `expert_signals` (migration 003, `packages/db/manual/apply_003_expert_signals.sql`; apply as `postgres` in Supabase, there is no `pgmigrations` table).
- **Safety.** Structured fields only; every signal needs a verbatim `source_excerpt` that really occurs in the pasted text (grounding); instruction-like text is dropped (`looksLikeInstruction`); already-expired options are dropped at ingest; signals expire (`expires_at`); dedupe by `raw_hash`. The Allocator and Adversary see them in an "unverified expert signals" block and are told they are not evidence on their own. The sizer and risk gate are unchanged, so a signal can never size or force a trade.
- **Not done / rejected.** No selfbot or automation of the user's own Discord account (violates Discord ToS, risks the account). A Chrome extension that reads the open Discord tab and sends user-triggered batches is feasible but is a ToS grey area; if built, the public-facing endpoint must hold no Anthropic/Alpaca credential and write only an INSERT-only inbox table, with control-plane doing the extraction. Deferred until the manual path is validated.
- **Status.** Extractor pipeline unit-tested with a stubbed model; not yet exercised against a live model (local Anthropic key was stale). Options are mapped to the underlying stock only; the bot trades shares, not options.
- **Action required:** apply migration 003 SQL; redeploy control-plane; add expert tickers to `WATCH_SYMBOLS` on control-plane and execution if they are not already watched.

### 2026-11-27 (cont'd) — Autonomous Discord capture: inbox service, expert roster, entry/exit signals

**Scope change.** The manual paste path (entry above) is superseded as the *goal*, not deleted: the user wants a
fully autonomous feed from a private Discord channel with per-trader sub-channels, running on a Mac mini they own.
Cadence was redefined during the session: crypto every **1 hour** 24/7 (was 2h); stock cycles fire **on new expert
signals** rather than on a clock (the 9:30-10:30 window cron goes away); and positions we actually hold are checked
every **1 minute** for exit signals, because options posts move fast. Only **designated expert authors** are
followed — replies and chatter from other channel members are ignored.

**Why signal-driven instead of every 5 minutes.** The user first asked for a 5-minute all-day council. Two facts
killed it: at ~$0.045/cycle that is ~78 stock cycles/day against a `DAILY_SPEND_CAP_USD` of 4 (shared by both crons),
so the council would halt mid-afternoon every day; and snapshot technicals are computed from **210 daily bars**, so
9:35 and 9:40 are byte-identical evidence — 78 cycles would re-decide the same inputs. Firing on signal arrival makes
the *signal* the new evidence, which removes the need for intraday bars entirely. Estimated cost ~$2/day
(~20 signals + 24 crypto cycles). Cap to be raised 4 -> 8.

**Transport decision: Chrome extension on an always-on Mac mini.** No bot can be added to the channel and the
provider offers no webhook. A selfbot remains rejected (ToS, account termination). The extension hooks `window.fetch`
in the page's MAIN world and reads the responses Discord's own client already fetches — **zero extra API calls** — then
rotates sub-channels to make the client request each one. Capture is passive; the rotation is client automation, which
is the ToS exposure the user accepted explicitly. "Fully autonomous" is honest only because of the Mac mini: the
extension runs where Chrome runs.

**Built this session (code complete, tested, NOT yet deployed or run against a live model):**
- **Migration 004** (`packages/db/migrations/004_signal_inbox.js`): `signal_inbox` landing table keyed by Discord
  snowflake (dedupe at the door); new `inbox_role` with **INSERT and no SELECT**, so a leaked capture secret can write
  messages but cannot read the room — or anything else — back out. `expert_roster` (channel_id, author) decides who
  counts as an expert, with a deliberate fallback: a channel with no roster rows accepts all authors so capture works
  on day one, and gains a strict allowlist the moment one row exists. `expert_signals` gains `channel_id`,
  `channel_name`, `source_message_id` and `kind`, plus a partial index for exit lookups. The `expert_signals` ALTERs
  are guarded because migration 003 may still be unapplied.
- **`services/signal-inbox`** — the only public-facing writer in the system. Credential guard at the top of
  `index.ts` in the established pattern; HMAC-SHA256 over the raw body with a constant-time compare; fixed-window rate
  limit; batch cap 500; snowflake validation; control-character stripping; `ON CONFLICT DO NOTHING` with no
  `RETURNING` (which would require a SELECT privilege the role deliberately lacks). 17 tests, including one asserting
  that instruction-like text is stored **verbatim** rather than silently rewritten — filtering injection is the
  extractor's job, and the inbox must stay a dumb pipe.
- **`services/control-plane/src/inbox.ts`** — pure helpers, 18 tests. `filterToExperts` (case/punctuation-tolerant
  author matching; an inactive roster row is a removal, not an absence). `renderInboxBlock` keeps message bodies
  verbatim so `source_excerpt` grounding still matches, and takes a separate `context` list so a non-expert message
  can serve as a reply parent without itself being extractable — an expert's "adding here" is unextractable without
  the message it answers. `attributeSignals` matches each extracted signal back to the row its excerpt came from, so
  channel, author and timestamp come from the **captured data, not the model's guess**; the model cannot misattribute
  a call to the wrong trader.
- **Entry/exit classification**: `kind` (`entry`/`exit`/`trim`/`update`) added to the signal schema (defaulting to
  `entry`, so stored rows and older model output stay valid), the extractor's system prompt and its tool schema. The
  prompt distinguishes an action happening now from a trader *reporting* a past win, and keeps `view` as the original
  thesis direction on an exit (closing long calls stays bullish/call, kind exit).

**Exit authority — decided conservatively, not asked.** An expert's exit post does **not** sell. If it did, anyone
who can post in that room, or anyone who obtains the capture secret, could force liquidation of our positions. An
exit signal is evidence into an exit decision that the existing code gate approves, the same pattern entries follow.
`evaluateExit` and `journal.writeExitIntent` are already asset-class agnostic, so the stock path can reuse them;
only `runCryptoExits` is crypto-specific.

**Known gap found while building, not yet fixed:** `writeSnapshot()` takes its symbol list **only** from
`WATCH_SYMBOLS`, so a signal for any other ticker has no market data and cannot be evaluated. For "follow all the
group's trades" to mean anything, the signal table has to become the watchlist (union of `WATCH_SYMBOLS` and tickers
with live signals, capped). Until that lands, only pre-watched tickers are actionable.

**Also unfixed:** stock positions are opened as **bracket** orders, so Alpaca already holds a stop and target. An
early exit therefore has to cancel the bracket legs before selling; `order-submitter.ts` has no such path today.

### 2026-12-05 — Measurement-first rebuild: the council stops picking trades

**The trigger.** "OptionPulse is not doing any trades." Diagnosed from code without production
access: **crypto is permanently deadlocked.** `exits.ts:102` reads `CRYPTO_EXIT_DRY_RUN !== 'false'`,
so exits only log unless the flag is literally `'false'`; BTC and ETH are held; and `gate.ts:88`
(`no_open_position`) rejects any ticker already held. Positions can never be sold, so they never
leave `positions_snapshot`, so every new BTC/ETH decision is gate-rejected forever. With
`WATCH_CRYPTO_SYMBOLS` limited to those two names, 100% of the crypto sleeve is frozen. This has
been an open item since 2026-11-13. **Fix is one env var on `control-plane-crypto`.**

**The deeper finding — `kelly.ts:57`.** `edge = (est_edge_bps / 10_000) * adjustedConviction`.
Both operands come straight off the LLM's recommendation, so position size is quarter-Kelly of a
number the model invented. Kelly is optimal *given a true edge*; fed a fabricated one it is
arbitrary with a credible derivation on top. This, not the council sequence, is the architectural
defect — and it explains why the system has run for months with nobody able to state an edge.

**Deep research commissioned** (4 parallel researchers; full report at
`reports/Intraday trading bot design evidence.md`, notes under `research_notes/`). The user asked
to rebuild on TradingAgents (tauricresearch) and day-trader-skill (Jakeschincariol). Both were
read in full first. Findings that decided the design:

- **Neither repo is an autonomous trading bot.** TradingAgents' README: *"TradingAgents researches
  and answers; it does not place trades"* — no execution, no sizing, no risk limits, no test script.
  day-trader-skill's own `trader-broker/SKILL.md`: *"Never places orders from a scheduled or
  background task: nobody is there to say yes."* One commit, Oct 2026.
- **ORB edge: unproven.** The authors' own unfiltered 5-min result is Sharpe 0.48 / 3.2% IRR /
  41.4% hit rate against the S&P's 0.78. The 1,637% headline needs a relative-volume filter, top-20
  concentration and 4x leverage. Parameter sensitivity is a cliff, not a slope (Sharpe 2.81 / 1.43 /
  0.21 / 0.40 at 5/15/30/60-min), non-monotonic and unexplained by the authors. Zero slippage
  modelled; independent QQQ replication breaks even at ~2.2c/share against a ~1c spread. 2022 alone
  is 76% of filtered PnL. Two pre-registered studies: **0 of 225 cells** cleared a post-cost bar.
  Buy-and-hold beat ORB on SPY/QQQ/IWM/AAPL/MSFT, Mar 2024-Sep 2026. One author group, no peer review.
- **Multi-agent LLM edge: refuted, not merely unproven.** TradingAgents = 3 months, 3 reported
  tickers of 5 named, no costs, Sharpe 8.21 the authors admit is out of range, and **no
  single-agent baseline** — so it contains zero evidence the debate layer contributes anything.
  Independent reproduction: Sharpe 0.43 gross -> 0.22 net, terminal value *below* buy-and-hold.
  FINSABER (KDD 2026, the only refereed-track evaluation) reverses FinMem (NFLX Sharpe 2.017 ->
  -0.478), all p > 0.34. A look-ahead-free benchmark found no alpha, median 78% of return from
  factor exposure, and **identical returns with news headlines removed**.
- **This system's council is the worst-supported MAD configuration.** Homogeneous unguided debate
  pushed accuracy *below* single-agent baseline at ~3.1x tokens while consensus hit 90.1%; debate is
  a martingale in expectation. The interventions with evidence behind them are *heterogeneous base
  models* and *non-overlapping data slices* — not different personas over the same context, which is
  exactly what Allocator/Adversary are.
- **Conviction is unusable as a size multiplier.** Cross-model rank correlation 0.52 on identical
  text with 34% shared variance; same-model different-seed trading runs 5.2pp apart in terminal
  return; no study anywhere measures LLM *trading* conviction against realized outcomes.
- **The one T1 peer-reviewed positive result** (Lopez-Lira & Tang, *JFE* 184, 2026) supports LLMs as
  a **text-to-signal feature layer only**. That is exactly what the Discord extractor does — so the
  feature built over the last two sessions is the best-supported LLM use in the system, and the
  council, running for months, is the least.

**Hard constraints established as facts.**
- **The $25,000 PDT minimum is gone.** Rule 4210(f)(8)(B) now reads "Reserved"; SR-FINRA-2025-017 ->
  SEC Release 34-105226 (2026-04-14) -> Regulatory Notice 26-10, **effective 2026-06-04**, broker
  phase-in to 2027-10-20. Unlimited day trades at any account size. Replaced by a continuous
  intraday-margin-deficit test: de minimis safe harbour = lesser of 5% equity or $1,000 (encode as a
  hard guardrail); 90-day freeze after the 5th business day *plus* a "practice" of late satisfaction;
  **Alpaca cures at 2 business days**, not FINRA's 15. 0DTE is now inside the perimeter, and
  exercise/assignment/expiry are deficit-creating events — **a bot can breach with no order placed.**
- **Alpaca data: the tradeoff is fidelity vs 15 minutes, not fidelity vs $99.** Free tier is
  IEX-only for real-time but gives **full consolidated SIP bars back to 2016** with a 15-minute `end`
  embargo. IEX is 4.3% of consolidated volume (5.3% intraday); because a bar's high/low are extreme
  order statistics, an IEX-derived range is systematically **narrower than truth on both sides** ->
  premature triggers and stops set too tight. Free SIP is entirely sufficient for backtesting and
  scoring, which need no real-time data.
- **Alpaca options: the bracket pattern does not transfer.** Options support only
  market/limit/stop/stop_limit, with stop/stop_limit **single-leg only**; bracket/OCO/OTO/trailing
  are absent from the supported list. A multi-leg spread has **no native protective stop** — exits
  must be owned in application code. Paper gets Level 3 by default; live needs approval. Free options
  quotes are *"derivatives of OPRA data"*, not real quotes; history starts Feb 2024; open interest
  undocumented. Auto-exercise at >=$0.01 ITM, assignments **not pushed over WebSocket**, and paper
  non-trade activities sync next day — so a paper-validated assignment handler behaves differently live.

**Decision: measurement-first, signal-driven, council out of the decision path.** The user's
direction: rely on the Discord signals to generate trades, paper-trade them, evaluate performance,
and diagnose failures. Architecture agreed:

- Signals generate trades; the **deterministic risk gate stays** (safety, not judgement); the
  **council is removed from the decision path** so performance is attributable to the signal alone.
  Re-added later as an A/B, which incidentally runs the net-of-cost with/without-debate experiment
  that nobody in the literature has published.
- `est_edge_bps` and `conviction` leave the sizing path. Flat small notional until edge is measured.
- Options are not traded until an app-level exit engine exists.

**Built this session (tested, not deployed):**
- `packages/db/manual/apply_004_signal_inbox.sql` — generated from the migration; 004 was previously
  unappliable.
- **Migration 005 — `signal_outcomes` + `trader_scoreboard` view.** Three deliberate choices:
  **every** signal gets a row including untraded ones (a table of only our trades is
  survivorship-biased — a trader whose calls the gate always rejects would never get measured);
  **two P&L columns** (paper and costed, judge on costed, the gap is itself a finding); **two
  benchmarks** per row (buy-and-hold and a random-direction placebo, because a trade making 1.5%
  while the stock rose 2% has negative edge). The view returns raw counts, never a verdict — a SQL
  view printing a bare hit rate would get acted on after eight lucky trades.
- **`packages/eval`** (47 tests), pure arithmetic, no broker/model/DB:
  - `costs.ts` — slippage charged against us on both legs, >=2x half-spread with a 2bp floor;
    `buyHoldBenchmark`, `placeboBenchmark` (injected coin flip, so it stays deterministic).
    A test asserts the model can turn a paper winner into a costed loser.
  - `verdict.ts` — **the function that refuses.** No verdict below 30 settled trades; Wilson
    intervals (not normal — it returns bounds outside [0,1] exactly where this is used);
    `possible_edge` requires beating **both** a coin flip and buy-and-hold; `tradesNeededFor`
    reproduces the ~1,100-trade figure for a 0.13R edge. An inconclusive result is worded as
    *"ignorance, not a proven absence of edge."*
  - `diagnose.ts` — failure classes chosen so each implies a **different fix**. Mechanical causes
    are checked first so our own defects are never charged to a trader, and
    `countsAgainstTrader()` returns true for **`signal_wrong` only**. `translation_failure` is the
    load-bearing one: the experts trade options and this system trades shares, so a straddle or a
    protective put can lose money while the trader was entirely right.

**Not done:** the outcome writer (fills -> `signal_outcomes`), the inbox processor, the cadence
rewrite, dynamic watchlist, stock exit path, `render.yaml` + Dockerfile for `signal-inbox`, the
Chrome extension. Migrations 002-005 all still unapplied at the time of writing. (Superseded: all of
this was committed and pushed on 2026-12-13 as 0e77542..41b874d.)

**Three cheap measurements worth running before any strategy commitment:** diff `feed=iex` against
`feed=sip` 09:30-09:35 highs/lows over a few hundred symbol-days (both free — closes the only
undocumented data constraint); submit a bracket-class option order to paper and record the rejection
(turns an argument-from-silence into a fact); read the live account response for
`pattern_day_trader`/`daytrade_count` (Alpaca's paper docs still carry a stale $25k bullet).

### 2026-12-05 (cont'd) — Stock risk strategy: +30% / -20% with a cost-averaging escape

**Request.** "+30% profit sell. -20% loss sell if we expect no bounce. At -20% look for cost-averaging
loss recovery. If we think it might still go down, sell at -20%." Then clarified: average down so the
loss percentage shrinks, and exit either recouped or at some profit.

**Finding: this already existed.** `packages/sizer/src/averaging.ts` (`managePosition`, built 2026-11-14
for crypto) is not asset-class coupled in code — only its doc comment said crypto. It is pure over
`(entryPrice, lastPrice, qty, navUsd, haltLevel, adds, lastAddPrice, ...)`, so re-pointing it at stocks
was config plus one behavioural change, not a rewrite.

**The conflict in the spec, and how it was resolved.** A single price cannot be both an add trigger and
an exit trigger, so -20% is a *decision point* with a branch. Crucially the branch does NOT predict a
bounce — it reads four falsifiable conditions already in the module: is the sell-off still accelerating
today, is volume showing distribution, has the price stopped making new lows, is break-even within reach
after averaging. Preferred over asking a model "will it bounce", which is exactly the prediction the
2026-12-05 research found nothing does reliably.

**Behavioural change: blockers are now two kinds.** Previously any blocker meant HOLD. A blanket
"declined -> sell" would have been wrong, because the blockers mix two unrelated things:
- **bearish evidence** (about the stock: new lows, accelerating drop, distribution volume, break-even out
  of reach) -> at the decision point this now EXITS with the new reason `no_recovery_expected`
- **capacity limits** (about us: ladder exhausted, circuit breaker, portfolio drawdown, daily loss limit,
  position cap, no NAV) -> still HOLD; "we cannot afford to average" is a fact about us, not evidence
  about the stock, and force-selling into our own circuit breaker would be perverse.
Gated by `exitOnBearishBlockAtLossFraction`, which is **null in `DEFAULT_MANAGE_CONFIG`** — crypto
behaviour is unchanged and all 82 pre-existing sizer tests still pass.

**`STOCK_MANAGE_CONFIG`** (new named preset, crypto defaults untouched): take profit 0.30 (clamped so the
intent's own target cannot widen it), addStep 0.20, **maxAdds 1** (a -20% rung is already wide; two would
put the average beyond any plausible rebound), decision point 0.20, hard stop 0.35 *below* the decision
point so the ladder has a floor no judgement can argue past, finalStop 0.25, maxLossNav 0.02,
maxReboundToBreakeven 0.16 (0.12 would reject the add almost every time at a -20% rung, so the branch
would never fire).

**Two bugs/interactions found while testing, both real:**
1. **Float comparison would have silently disabled the whole branch.** `80/100 - 1` is
   `-0.19999999999999996`, which is NOT `<= -0.20`, so a position sitting exactly on the threshold never
   fired. Fixed with a 1e-9 epsilon, matching the risk gate's existing 1-cent float tolerance.
2. **A position opened AT the 5% NAV cap can never be cost-averaged** — the add breaches
   `maxPositionNavFraction`, so the -20% branch collapses to exit-or-hold. For averaging to be available
   at all, core positions must open *below* the cap (~2-3%). **Open decision: this changes opening size on
   every trade and was not made unilaterally.**

**Cost model earned its keep immediately.** `recoveryProfitFraction` was 0.005 — after an add the position
exited as soon as it was 0.5% above the lowered average. A round trip on a wide-spread stock costs ~80bp
all-in, so that "profit" exit **nets a loss**. Raised to 0.02 for stocks, with a test asserting a +0.5%
bounce is not taken. `lossReductionFraction` 0.03 and `stallDays` 7: after an add at -20% the stalled exit
lands near -11% against the original entry, roughly halving the loss, which is the stated goal.

**Consequence worth knowing:** after an add, `recovery` (+2%) fires long before `take_profit` (+30%), so an
averaged position gives up its upside. Deliberate — averaging is an escape, not a profit play — and
adjustable by one number.

**Status: pure logic, no caller.** `runCryptoExits` remains the only thing that invokes `managePosition`,
and it is crypto-only and dry-run. **None of this is live.** 20 new tests; 222 passing across the monorepo;
typecheck clean.

### 2026-12-05 (cont'd) — Position cap raised 5% -> 10%, and the limit stops being a magic number

**Instruction.** "No trade has sizing more than 10 percent."

**What was wrong before the change.** The 5% cap existed as a bare `0.05` in FOUR places —
`kelly.ts` (`CORE_NAV_CAP`), `gate.ts` (`hardCap`), `gate.ts` again (asymmetric `aggregateCap`) and
`averaging.ts` (`maxPositionNavFraction`) — and the agreement between them was recorded only in a code
comment: *"matches the 5% gate cap"*. A comment enforces nothing. Had one been edited alone, the sizer
would have produced positions the gate rejects, or the gate would have waved through sizes the sizer
never intended — the same class of silent config drift that caused four separate outages in November.

**New `packages/sizer/src/limits.ts`** is now the single source of truth, imported by all three modules:
- `MAX_POSITION_NAV_FRACTION` = **0.10** (was 0.05)
- `ASYM_PER_POSITION_NAV_FRACTION` = 0.01 — **unchanged**; a longshot is flat-sized because an LLM's
  confidence on a longshot is mostly noise, and 1% is far below the 10% ceiling the instruction set
- `ASYM_AGGREGATE_NAV_FRACTION` = 0.05 — **unchanged**; this is a portfolio budget across all
  asymmetric positions, not a trade size, so "no trade more than 10 percent" does not reach it
- `KELLY_FRACTION` = 0.25

**Two consequences, both deliberate.** Maximum single-name exposure doubles — on $100k NAV that is
$10k in one stock. And cost-averaging becomes possible for the first time: at a 5% cap a position
opened at the cap could never add, so the -20% averaging branch collapsed to exit-or-hold. This
resolves the open question flagged twice earlier today about opening size; core positions no longer
need to be opened below the cap to leave room for a tranche.

**Tests.** Five tests failed on the change, all correctly — they pinned the old value. Rewritten to
assert against the constant, so they now document the invariant ("the cap is enforced") rather than
the number, and a limit change does not require editing them. One deliberate exception: a new
**CANARY test pins `MAX_POSITION_NAV_FRACTION` to 0.1** so a hard risk limit can never change
silently; if it fails, the limit was edited and that should be confirmed, not accommodated. The
averaging cap test now derives its over-cap position from the constant rather than a literal $5,500,
which had become vacuous at the higher limit. 223 passing across the monorepo, typecheck clean.

### 2026-12-13 — `packages/regime`: macro and geopolitical regime scoring (UNVALIDATED)

**Request.** Two macro strategies: (1) track what the US is doing in bonds and test whether it leads
equity sentiment the next day; (2) wars, geopolitical conflict and natural disasters -> which
industries move, up or down. Both as backtested strategies rather than prompts.

**Key decision: do not build a news scanner for the geopolitical side.** The Federal Reserve already
built one, peer-reviewed it in the *American Economic Review* (Caldara & Iacoviello 2022, AER 112(4))
and publishes it free: the **GPR index**, daily from 1985 and monthly from 1900, updated weekly, with
an AI-built variant covering 1960-2026. Five reasons it beats a custom LLM scanner here: it is
validated; ~10,000 daily observations make it actually testable; it costs nothing in tokens; it is
maintained with dated vintages so point-in-time values can be reconstructed; and above all **it is a
number**, so it cannot be contaminated by model memorisation the way scoring historical news text is
(measured penalty: 59.2% directional accuracy pre-cutoff vs 53.3% post-cutoff). The Fed has also
already published the industry-mapping work ("Measuring Geopolitical Risk Exposure Across Industries:
A Firm-Centered Approach", FEDS Note, Aug 2025).

**Key decision: continuous regime variable, not an event detector.** "War breaks out -> buy defence"
cannot be validated: perhaps 10-20 major shocks since 1985 against the ~1,100 observations needed to
separate a small edge from zero, and the events are not homogeneous (9/11, the Gulf War,
Russia-Ukraine and COVID share a label and little else). Treating GPR as continuous converts 20
events into ~10,000 daily observations, which is the whole difference between testable and not.

**Key decision: a regime score is a SIZE MULTIPLIER, never a trade.** Neither strategy picks an
instrument. Both emit a score in [-1,+1] and a multiplier in [0,1] that scales whatever a stock
strategy already proposed. Macro signals are weak stock-pickers and tolerable regime filters, and
confining them to a multiplier is what stops a 40-year-old correlation becoming a stock tip. It also
means they compose with the setups rather than competing for capital.

**Built: `packages/regime`** (44 tests), pure functions, no I/O:
- `score.ts` — shared primitives and the two rules the module exists to enforce. **Missing data is
  not a signal**: every input is nullable, every score reports which inputs were usable, and fewer
  than `MIN_INPUTS` (2) returns `unavailable` with multiplier 0.5 — deliberately NOT 1.0, because
  *unknown is not the same as calm*. This is the `vix=0` lesson encoded: an unset FRED key once made
  snapshots carry `vix: 0`, the Adversary read it as corrupted macro data, and it vetoed nearly every
  trade for a fortnight. Percentile-based rather than absolute thresholds, because no series here has
  a meaningful absolute level and a threshold calibrated on the 1990s is useless in the 2020s.
  Tests pin that a missing input neither drags the score toward zero nor counts as neutral.
- `macro.ts` — `macro-regime-v1`. Legs: credit spread (weight 3, the fastest honest risk gauge —
  credit reprices default risk before equities), VIX (2, mean-reverts hard so weighted below credit),
  term spread (2, slow — inversions lead downturns by quarters not days), TLT 20-day momentum (1,
  flight to safety; the leg most likely redundant with the term spread, and the backtest should drop
  it if it adds nothing). Series are all free FRED: `T10Y2Y`, `T10Y3M`, `BAMLH0A0HYM2`, `VIXCLS`.
  Every sign convention is pinned by its own test, because a reversed sign would invert the strategy
  and still look plausible.
- `geopolitical.ts` — `geopolitical-regime-v1`. GPR level percentile, 5-day escalation, and the
  **threats-vs-acts** split, which is the genuinely interesting part: the sub-indices are published
  separately, so the oldest piece of folklore in this area ("sell the rumour, buy the news", markets
  bottoming AT the invasion) becomes a testable hypothesis — if real, threats and acts carry opposite
  signs. A sector tilt is expressed ONLY when the regime is `risk_off`, since the entire claim is
  about behaviour under stress and asserting a tilt in calm would be inventing signal.

**Pre-registration is structural, not aspirational.** All thresholds and weights, and the
`GEO_SECTOR_MAP`, are fixed in code with comments stating they were set BEFORE any P&L was computed
and must not be tuned post-hoc. The sector map in particular is the most over-fittable object in the
package — every pairing is intuitive, which is why it is declared as data and counted as ONE variant;
a second map is two variants and doubles the deflated-Sharpe penalty. This is the most
narrative-prone strategy class in finance ("defence stocks rise in wartime" is among the most
back-fitted claims in markets), so the discipline matters more here than anywhere.

**Two bugs found and fixed during the build.** A `LOOKBACK` constant collided between the two modules
in the barrel export (TS2308) — renamed to `MACRO_LOOKBACK`/`GEO_LOOKBACK` rather than masked with an
explicit re-export, which would have left an ambiguous name. And BSD `sed` on macOS does not support
`\b` word boundaries, so the first rename attempt silently did nothing and left dangling references;
redone in Python.

**STATUS: UNVALIDATED, and the package says so in three places.** These functions produce a number;
that the number predicts anything is an open question for the backtest harness, which does not exist
yet. Nothing is wired to the council, the scheduler or the sizer. 267 tests passing across the
monorepo, typecheck clean.

**Next, and the honest dependency:** both regimes are cheap to test (free numeric series, decades of
history, no key, no LLM, no credits) but **neither can be tested until the backtest harness exists**.
That, plus a free FRED key, is what stands between this code and an answer.

### 2026-12-13 (cont'd) — Morning brief: `packages/brief` + migration 006

**Request.** A dashboard overview every morning at 08:00: how the market might behave, plus what
happened in the world.

**Finding: Alpaca already serves news on the credentials we hold.** `NewsApi.news()` in the installed
SDK returns headline, summary, content, source, author, `symbols[]`, timestamps and URL, filterable by
symbol and date range. That closes the stock-news gap for a first version without Tauric, without a new
vendor and without a new key. (Tier availability unverified — the local keys are stale.)

**Architectural constraint that shaped this: ops-web cannot build the brief.** It holds `ops_role`
(SELECT only) and its credential guard throws if an Anthropic key is present, by design, because it is
the one public-facing surface. So generation lives in control-plane, which takes no inbound traffic,
and ops-web renders a stored row.

**Decision: the brief describes conditions and exposures. It does not forecast.** "How the market might
behave" as a prediction is the single thing models are measurably worst at — verbalised confidence is
systematically overconfident, cross-model rank correlation on identical financial text is ~0.52, and
same-model different-seed runs end 5.2pp apart in terminal return. A brief saying "stocks should rise
today" invents information; one saying "credit spreads sit in their 85th percentile, the regime reads
risk-off, and NVDA is 18% below average cost, near the -20% decision point" reports it. Every number is
computed in code; a model may phrase the facts but selects none of them, and `narrativeInstruction`
forbids forecast language, inventing numbers, softening warnings, and reading an unavailable regime as
calm. Four tests pin those prohibitions, and one asserts the exposure text contains no forecast phrasing.

**Decision: combine the two regime multipliers by MINIMUM, not average.** They are independent risk
signals; averaging would let a calm bond market talk over an escalating conflict, which is backwards for
a risk control. The asymmetry is deliberate — a risk filter should be easy to trip and hard to satisfy.

**Built: `packages/brief`** (31 tests), pure, no I/O:
- `summariseMarket` — held names first regardless of move size, then by absolute move; drops unpriced
  or zero-reference symbols rather than emitting Infinity.
- `rankHeadlines` — held positions, then watchlist, then broad market, recency breaking ties. News about
  something we own is the only news that can cost money today; a brief leading with world events we have
  no exposure to is a newspaper, not an operational document. Each item records which symbols matched.
- `describeExposures` — facts about the portfolio as it stands: concentration, positions approaching the
  -20% decision point or the +30% take-profit, overnight news on held names.
- `composeBrief` — assembles the above and, importantly, populates `warnings`. A brief assembled without
  a macro regime, or with no news, is materially weaker, and saying so is the difference between an
  honest document and one that looks complete because the missing parts left no hole. The macro warning
  names the likely cause (`FRED_API_KEY`).

**Migration 006 — `morning_briefs`**, one row per trading day. Stored rather than computed on view for
three reasons: ops-web cannot generate it (above); a brief is evidence, recording what was knowable at
08:00 so a decision can be audited against the information that actually existed rather than against
what the feeds say later — a recomputed brief silently rewrites history; and refreshing the dashboard
should not re-run regime maths or spend tokens. `narrative` is nullable: the brief stays valid and
renderable if generation is skipped or fails, since every fact lives in its own column.

**Not done:** the 08:00 ET cron that gathers data and writes the row, the narrative generation call, and
the ops-web `/brief` route. The remaining work is wiring; the logic and the schema are complete and
tested. 298 tests passing across the monorepo, typecheck clean.

### 2026-12-13 (cont'd) — Committed and pushed: 7 commits, 0e77542..41b874d

Everything from the last four sessions is now on `poc/trading-council`, in seven commits split by
decision rather than by file: expert-signal feed; inbox service + roster; measurement layer; stock
risk strategy + shared limits; morning brief + regime scoring; research and log; signal prompt
wiring. 298 tests passing, typecheck clean at the pushed commit. `.claude/` left untracked (local
tooling). `.env` is gitignored and nothing sensitive was staged.

**What a Render deploy from this branch actually changes at runtime — only one thing:**
`MAX_POSITION_NAV_FRACTION` 0.05 -> 0.10, so a single position may now be twice as large. That was
the explicit instruction and it is live-affecting; everything else added here is inert until the
migrations are applied.

**What stays inert, by design.** The brief crons (07:40 news, 08:00 brief) and the signal path are
all wrapped so an unapplied migration degrades rather than crashes: `loadActiveSignals` returns []
when `expert_signals` is absent, `writeNews` warns and returns, `runMorningBrief` catches, and
`/brief` renders an empty-state page naming migration 006 as the likely cause. So the deploy is
safe but the brief will show nothing until the SQL is run.

**Still required, and all three need the operator:** apply migrations 002-006 as `postgres`
(`packages/db/manual/apply_00*.sql`); set `CRYPTO_EXIT_DRY_RUN=false` on `control-plane-crypto` to
break the deadlock that has frozen the crypto sleeve since 2026-11-13; and M0 key rotation plus
deleting the old Railway project, still open since the October breach disclosure.

### 2026-12-14 — The stock position manager finally has a caller, and a shipped bug fixed

**Bug shipped yesterday, found and fixed today: the morning brief would never have run.**
`control-plane` runs with `RUN_ONCE=true`, so `index.ts` executes its cycle and **returns before
registering any internal `node-cron` schedule**. The 08:00 ET `cron.schedule` added for the brief
was dead code in production — and nothing would have reported that it had not fired. Fixed by
handling `RUN_MODE=brief` in the run-once path and adding a `control-plane-brief` Render cron. The
long-running `execution` worker is unaffected: its internal schedules do fire, so the 07:40 news
fetch was always fine. Also added `signal-inbox` to `render.yaml`, which had never been declared,
plus `Dockerfile.signal-inbox` (which builds no workspace packages — the one internet-facing
service is deliberately standalone).

**Render cron schedules are UTC with no timezone option**, so a fixed hour drifts an hour twice a
year. The brief is scheduled at 12:00 UTC (07:00 EST / 08:00 EDT) rather than 13:00, chosen so it
is never LATER than 08:00 ET: a pre-market brief arriving near the open is worth less than one
arriving early.

**`runStockExits` — the +30% / -20% strategy now runs.** It was tested code with no caller for two
sessions; `runCryptoExits` was the only thing invoking `managePosition`, and it is crypto-only.
Now wired into `runCycle` **before** `load_portfolio`, so a position at +30% or at the -20%
decision point is resolved before capital is weighed for a new one. Wrapped so a management failure
cannot stop the council.

**The conflict that made this non-trivial: stock positions already have broker-side brackets.** The
entry submitted a stop and target that live at Alpaca and fire without us, so the manager is a
second opinion that can act earlier. Submitting a managed exit as an ordinary order would have been
actively wrong — `writeManagedIntent` sets both bracket prices to `lastPrice`, so a stock exit would
have gone down the `orders.bracket()` path as a bracket sell with take-profit and stop at the same
price, while the original legs were still live. Either rejected, or two competing exits on one
position.

Fixed in `order-submitter.ts`: a managed exit is identified by `bracket.exit_reason` (the only
channel available, since `exec_role` cannot read `decisions`) and routed to Alpaca's
**close-position endpoint, which cancels the symbol's open orders AND liquidates in one call** —
exactly the needed semantics. Crypto keeps the plain market path, having no brackets.

**Dry-run by default**, matching crypto: `STOCK_EXIT_DRY_RUN` and `STOCK_AVERAGING_DRY_RUN` must be
literally `'false'` to place anything, and the log line names the variable rather than making
someone grep for it — the crypto sleeve sat frozen for a month because its equivalent was never
flipped.

**Known limitation, stated rather than assumed away:** ladder state is not tracked per stock
position, so every position is treated as un-averaged (`adds: 0`). The first add is therefore
always available and `finalStopFraction` never applies. Tightening this needs an adds counter keyed
by position.

Also exported `STOCK_MANAGE_CONFIG` and the shared limits from the sizer barrel. 298 tests passing,
typecheck clean, `execution` builds and the managed-exit branch is present in `dist`.

### 2026-12-14 (cont'd) — Database full at 500 MB: diagnosis, reset tooling, and retention

**Diagnosis, from the schema rather than from production** (DB access is blocked in this session):
`market_snapshots` is written **every 5 minutes** — crypto 24/7 (288/day) plus stocks on weekdays
(~84/day) — and each row holds 210 daily bars per symbol as JSONB. Roughly 370 rows/day of bulk
JSON over three months is the 500 MB. The audit trail by contrast — `decisions`, `trade_intents`,
`orders`, `fills`, `nav_history` — is a few thousand small rows.

**Recommendation made, then overruled, and that is recorded here deliberately.** The surgical fix
is pruning unreferenced snapshots: it reclaims nearly all the space and loses nothing, because a
snapshot's purpose is to be the input to one decision and afterwards it is a copy of market data
Alpaca serves again for free. The operator asked for a full destructive reset instead, with a
snapshot of the history taken first. Proceeded as asked. The cost is explicit: wiping
`decisions`/`fills`/`nav_history` resets the evaluation clock to zero, and `packages/eval` measures
exactly that data.

**Built, in the order they must be run:**
- `scripts/export-history.mjs` — read-only. Dumps the audit trail to timestamped JSON plus a
  Markdown summary meant to stay readable in a year (decisions by verdict, intents **by status**,
  NAV endpoints, total LLM spend). Deliberately excludes `market_snapshots.snapshot` and
  `agent_runs.raw_output`: those are the bulk columns that caused the problem, and they are
  recoverable from the vendor, whereas the decisions made from them are not.
- `packages/db/manual/cleanup_market_snapshots.sql` — the surgical alternative, kept because it is
  still the right tool next time. Measures first, prunes unreferenced snapshots only, and documents
  that **Postgres does not return space on DELETE** — Supabase keeps showing 500 MB until
  `VACUUM FULL`, which takes an ACCESS EXCLUSIVE lock and must run while services are idle.
- `packages/db/manual/reset_all.sql` — the destructive reset. TRUNCATE rather than DROP: it keeps
  the schema, roles and grants so all four services work immediately afterwards (no re-running
  001-006, no recreating users), and it frees space **immediately**, unlike DELETE. All tables are
  truncated in one statement so the foreign keys are satisfied simultaneously. `expert_roster` is
  deliberately excluded — it is operator configuration, not history.

**Migration 007 — retention, so this cannot recur.** The rule is: delete unreferenced snapshots
older than `SNAPSHOT_RETENTION_DAYS` (3). What makes it safe is the foreign key that already
exists: `decisions.snapshot_id` references `market_snapshots`, so any snapshot a decision was made
from **cannot** be deleted — the database refuses. No judgement is required about which snapshots
matter; the ones that matter are the ones a decision cites.

The consequence is exactly the **daily-snapshot model** the operator asked for: the last three days
at full 5-minute resolution, then only the one or two rows per day a decision actually used.
~370 rows/day becomes ~2.

**Why not simply write one row per day instead**, which was the literal request: `decisions.
snapshot_id` is how you reconstruct what the council saw at the moment it decided. Upserting a
single daily row would leave every decision pointing at a row whose contents had since changed,
destroying the auditability that column exists for. Pruning the unreferenced rows keeps the
evidence and drops only the noise.

`execution` prunes after every snapshot write, so retention is maintained by construction rather
than by a cron nobody remembers to schedule. It never throws — failing to prune is a disk problem,
failing to write a snapshot stops trading — and names migration 007 in the warning when
`exec_role` lacks the DELETE grant. Migration 007 grants `DELETE ON market_snapshots` to
`exec_role` alone; `decisions` and `fills` keep their explicit REVOKE of UPDATE and DELETE from
every role, so the append-only audit trail is untouched.

**The space diagnosis was right; the measurement was premature.** After `reset_all.sql` truncated
every application table the database still reported **463 MB**, which was briefly taken as
disproof. It was not: a per-schema measurement immediately afterwards showed **~19 MB across all
schemas**, with `pg_catalog` at 13 MB (normal Supabase overhead) and `public` at **616 kB**. So the
space had in fact been freed, and the 463 MB reading was taken before Postgres released the old
files — TRUNCATE writes new empty files and marks the old ones for deletion at commit/checkpoint,
so `pg_database_size()` queried in the same breath still counts them.

Two process lessons, both mine. The original `market_snapshots` theory was inferred from the write
cadence in the schema and never measured, because DB access was blocked — it should have been
labelled a hypothesis before a destructive operation was built on it. Then, when the first number
contradicted it, it was declared wrong on equally thin evidence. One premature measurement does not
settle a question either way.

Replication slots were checked and there are none, so WAL (112 MB, normal churn) was never pinned.
Added `packages/db/manual/find_disk_usage.sql`, which measures rather than infers: per-schema and
per-relation sizes across ALL schemas, WAL size, and replication slots. The `market_snapshots` theory was
inferred from the 5-minute write cadence visible in the schema and never measured, because DB
access was blocked in that session — it should have been labelled a hypothesis and tested before a
destructive operation was built on it. Added `packages/db/manual/find_disk_usage.sql`, which
measures instead of inferring: per-schema and per-relation sizes across ALL schemas (Supabase also
ships `storage`, `auth`, `realtime`, `extensions`, `cron`), WAL size, and replication slots.

**Outcome, verified:** the reset succeeded and migrations 002-006 are now applied — every expected
table exists at 0 rows. `execution` is alive and writing snapshots again. Note that `strategies` is
also 0: `decisions.strategy_id` is a foreign key to it, so nothing can be journalled until
`ensureStrategy()` recreates the rows on the next control-plane boot. Added
`packages/db/manual/verify_migrations.sql`, which checks the OBJECTS each migration creates rather
than just table names — 004 and 006 contain guarded ALTERs that silently no-op if their
predecessor has not run, leaving a table present but missing the columns it should have gained.

**Confirmed by running it: migrations 002-006 were never applied.** `reset_all.sql` failed with
`42P01: relation "post_mortems" does not exist`. My bug — a plain `TRUNCATE a, b, c` aborts
entirely if any one table is missing, and I had assumed the migrations had landed. Rewritten as a
`DO` block that intersects the wanted list against `pg_tables` and truncates whatever exists, still
in one statement so the foreign keys are satisfied together. This also settles the long-open
question from 2026-11-12: `post_mortems` has been absent the whole time, so the post-mortem writer
has never stored a row.

**Separately confirmed this session:** `ops_user` **fails password authentication**. `ops-web`
cannot read the database at all, so the dashboard and `/brief` are down regardless of migrations.
`cp_user` and `exec_user` still authenticate. Add `ops_user` to the rotation list.

### 2026-12-14 (cont'd) — Candidate selection architecture: screen, news, and a research cache

A sequence of design decisions about where stocks come from. Recorded because several reverse
earlier assumptions.

**day-trader-skill is the screener; TradingAgents is not.** TradingAgents has no screener at all —
it takes one ticker and researches it, and cannot narrow a universe. day-trader's five setups are
real screening rules, all in Python (portable), MIT, and **four of the five need only daily closes
already in the pipeline**: `breakout_20d`, `bull_flag`, `reclaim_ma20`, `oversold`,
`oversold_bounce`. Only ORB needs intraday. The setups are unproven as strategies, but as a
*candidate generator* that is acceptable: the screen narrows, and `packages/eval` decides whether
anything it produces works.

**News supplies the universe, and the ticker extraction is free.** Alpaca's news API returns a
`symbols[]` array per article, so "which stocks are in the news" needs no model. That leaves the
LLM scoring sentiment and materiality, which is the one use with peer-reviewed support behind it
(Lopez-Lira & Tang, *JFE* 184). Caveat recorded: that result was strongest in **small caps and
negative news**, close to the opposite of the mega-cap headlines most feeds carry.

**Tauric's data pool, not its research runs — then reversed by caching.** Standard tier gives 7,000
AI credits/day against 4,587.52 reserved per research run, i.e. **~1.5 runs/day**. Initially judged
unusable downstream of a screener: 1 of 8 candidates researched is sampling, not a pipeline stage.
The operator then pointed out research barely changes, so it can be cached and reused — which
inverts the arithmetic. 1.5 runs/day becomes a *build rate*: ~30 new names/month, a 90-name
universe in a quarter, then refresh only. The scarce resource stops being consumed per-trade and
accumulates as an asset.

**Cache facts, not verdicts.** A verdict bakes in both the data and the criteria applied to it, and
the criteria here are actively being rebuilt — a cached conclusion cannot be re-examined, only
re-fetched, which spends the scarce credits again. Facts can be re-synthesised for cents. Two
layers: `research_facts` keyed by `(source, endpoint, args)` — a response cache, which Tauric's own
client notably lacks ("no database, no response cache, no TTL; every tool call hits the source") —
and a cheap, regenerable per-ticker verdict referencing the fact ids it came from.

**Provenance structure borrowed from Tauric**, the one genuinely good piece of engineering in that
codebase: every datum recorded under an id with `{tool, args, provenance{source, as_of}, inputs[]}`,
derived values referencing inputs by id to form a DAG. That is the cache key *and* the invalidation
mechanism — refreshing a filing can mark every conclusion downstream of it stale, which a flat
citation list cannot do.

**The rule to enforce: every fact carries its own `as_of`, and it propagates to the decision.** Not
a cache timestamp — the data's timestamp. A 10-Q fetched today still describes last quarter. With
`research_as_of` on the decision row, `signal_outcomes` can slice performance by research age and
measure empirically how fast research decays, rather than guessing a TTL. News is deliberately
never cached: it is the fresh layer, free from Alpaca, and a cached headline is a stale headline.

**Refresh triggers, in order of signal:** a new 10-Q/10-K (Tauric's `known_at` is exactly this),
earnings reported, price moved >~20% since research, age as a backstop, manual.

**Blocking prerequisite, found while costing this out.** `snapshot-writer.ts:304` calls
`getStockBarsFor(symbol, ...)` **once per symbol, in a loop, every 5 minutes**, each pulling 420
days and keeping 210 — then storing all of it as JSONB. At 5 symbols that is ~8 MB/day; at 100 it
is ~156 MB/day, which refills a 500 MB database in **three days** even with migration 007's 3-day
retention. So the watchlist cannot grow until daily bars are fetched once per day and the
5-minute write carries only the latest price. The screen needs exactly what that split produces,
so they are one project.

### 2026-12-14 (cont'd) — `packages/screen`: the first deterministic candidate generator

Five setups ported from day-trader-skill (MIT; the rules live in Python, so the thresholds are
facts and reimplementing them carries no licence obligation). 34 tests, pure functions over daily
closes, no I/O.

**What this changes.** Until now the only thing selecting stocks was an LLM reading a snapshot and
naming one — which cannot be replayed, since the model may answer differently tomorrow on
identical data, and therefore can never be backtested, scored or retired. `breakout_20d` either
fired or it did not, on data replayable for a decade. This is the first thing in the system that
is a *strategy* rather than a prompt.

**What it is not.** These are candidate generators, not believed edges. The ORB evidence is poor
(authors' own unfiltered result Sharpe 0.48 against the S&P's 0.78; 0 of 225 pre-registered cells
passed after costs) and day-trader's own worked example is −0.062R over 59 sessions. The header of
`setups.ts` says so, so nobody reads a firing setup as a recommendation.

**Faithfully transcribed, with the subtleties that are easy to get wrong:**
- `breakout_20d` compares against the PRIOR 20 closes, excluding today — otherwise today is its
  own high and nothing could ever fire. Strictly above, per source: equal does not fire.
- `bull_flag` measures the run over the ten sessions **ending five sessions ago**, not the last
  ten, and divides the five-day range by the LAST close. A run-up in the final five sessions is
  not a flag, because the pause has not happened yet.
- `reclaim_ma20` compares each close against **its own** trailing SMA, so yesterday uses
  yesterday's. It is a cross, not a state: a name already above does not fire.
- `oversold_bounce` requires yesterday oversold AND an up close today; a name still falling while
  oversold gets the plain `oversold` tag.
- RSI is **Wilder-smoothed**, not a simple mean, and the series is returned whole so
  `oversold_bounce` reads yesterday's value rather than recomputing on a shifted window — a
  classic off-by-one.

**One DEVIATION, marked in code:** day-trader filters on share volume (`--min-volume 1000000`);
this uses dollar volume ($5m ADV). A million shares of a $5 stock and a million of a $500 stock
are not comparable liquidity, and the sizer works in dollars.

**A test I wrote wrong and had to fix**, recorded because the correction is the interesting part. I
asserted RSI > 0 on a series of flat closes ending in one large drop. With no gains anywhere in
the window, **0 is the correct answer** — the test was wrong, not the code. Replaced with one that
actually distinguishes Wilder from a simple N-period mean: the smoothed average decays
geometrically and never fully forgets, so two series identical over their last 20 bars but
different before that must give different readings, where a simple mean would give the same. The
RSI-0 case is now pinned explicitly so nobody "fixes" it later.

Thresholds are exported as named pre-registered constants with a test asserting their published
values, so changing one is visibly a new variant that must count toward the deflated-Sharpe
penalty in a backtest.

**Still unwired**, and gated on the same prerequisite: nothing calls `screenUniverse` yet, because
a screen over a few hundred names needs the daily-bars split first. 332 tests passing, typecheck
clean.

### 2026-12-14 (cont'd) — The daily-bars split: the watchlist can finally grow

**The waste.** `writeSnapshot()` fetched 420 calendar days of bars **per symbol, every 5 minutes**,
kept 210, and embedded all 210 in the snapshot JSONB. Two costs, both from treating slow-moving
data as live: one request per symbol per cycle against a 200/min budget, and ~20 KB of stored
JSONB per symbol per snapshot. A daily bar is final once the session closes — 209 of those 210
were re-downloaded and re-stored 78 times a day.

**The discovery that made the fix small.** `snapshotForPrompt` never included `bars_1d`: the
council has never seen a raw bar, only computed technicals. Across the whole repo the only readers
are `exits.ts:176` and `stock-exits.ts:91`, both of which take ~7 recent closes to judge whether a
sell-off has stabilised. So 210 bars per symbol were being stored so that two functions could read
seven closes.

**Migration 008 — `daily_bars`**, keyed `(symbol, bar_date)`. `execution` syncs it at 16:30 ET and
on boot; the 5-minute writer reads it. The sync is incremental: after the first run a symbol needs
only the days since its newest cached bar, with a 5-day overlap re-fetched because today's bar is
provisional while the session is open and vendors occasionally revise a settled one — the upsert
makes repeats harmless. Boot sync matters because a new symbol in `WATCH_SYMBOLS` would otherwise
fail the next snapshot with "no cached bars".

**Snapshots now embed a 30-bar tail** (`SNAPSHOT_BAR_TAIL`). Technicals are still computed from the
full `KEEP_BARS` history, so nothing loses fidelity; only the stored copy shrinks. Applied to
**both** paths — the crypto writer had the identical embed and runs 288 times a day, making it the
worse offender of the two.

| Watchlist | Stored per stock day | |
|---|---|---|
| 5 symbols | 8 MB | **1 MB** |
| 100 symbols | 156 MB | **22 MB** |
| 300 symbols | 467 MB | **67 MB** |

With migration 007's 3-day retention, a 300-name universe now sits around 200 MB instead of
exceeding the entire quota in three days. Combined with the fetch change, this is what unblocks
`packages/screen` running over a real universe rather than five hardcoded names.

**Race condition shipped and fixed same day.** The first deploy logged
`no cached bars for SPY — has syncDailyBars run?`. Cause: `index.ts` fires the boot snapshot and
the boot bar-sync **concurrently**, neither awaited, so the snapshot read an empty cache. Fixed in
the snapshot writer rather than by reordering: on a cache miss it syncs that symbol on demand and
retries once. Reordering would only have fixed boot, while an on-demand sync also covers a symbol
added to `WATCH_SYMBOLS` between daily syncs — the writer is now self-healing rather than
dependent on start-up ordering.

**Deployment order matters:** apply 008 **before** the next `execution` deploy. The snapshot writer
now reads the cache and throws "no cached bars" per symbol without the table, which degrades
snapshots until it exists.

332 tests passing, typecheck clean.

### 2026-12-14 (cont'd) — The outcome writer: trades finally get scored

`packages/eval` has been 47 tests of measurement machinery with **zero callers** since it was
built. This wires it. Done now rather than later because the database is freshly empty, so every
trade from here is measured from the first one instead of accumulating months nobody can evaluate.

**Two blockers found while wiring it, both fixed in migration 009.**

`cp_role` had **no SELECT on `fills` or `orders`** — migration 001 grants those to `exec_role`
only. The writer has to run in control-plane (`signal_outcomes` is granted to `cp_role`; execution
has no access to it), so without this it could not see what it was meant to score. SELECT only;
the explicit REVOKE of UPDATE and DELETE on `fills` from every role stays.

`signal_outcomes.signal_id` was **NOT NULL**, limiting the ledger to signal-driven trades — of
which there are none, since signals are prompt context and nothing links one to a trade. So the
table could score nothing at all. `signal_id` is now optional and the row gained `source`
(`council` / `screen` / `signal` / `manual`), `setup`, `strategy_id`, `research_as_of`,
`direction`, `held_days` and the entry/exit fill counts. Kept its name rather than renaming:
a rename would break `trader_scoreboard`, the ops page and the eval package for no behavioural
gain.

**`packages/eval/positions.ts` — episodes, not fill pairs** (18 tests). `fills` records
executions; an outcome needs a round trip. A position opens when the running quantity leaves zero
and closes when it returns, and **everything between belongs to one episode with a
volume-weighted entry**. This is the case the module exists for: the position manager
deliberately adds at -20%, and a naive FIFO pairing would split one averaged position into two
trades and report a loss followed by a win — which is not what happened. A test pins the
important consequence: bought at 100, added at 80, sold at 94 scores as a **win**, because it is
a gain against the position even though it is below the original entry.

Also handled, each with a test: out-of-order fills are sorted first (`fills` is written from an
async trade stream, so arrival order is not chronological, and an out-of-order fill would
otherwise open an episode before the one that closed the previous position); a position flipping
straight through zero closes one episode and opens the next rather than recording a negative
quantity; partial exits leave the position open and unscored; fractional crypto quantities;
fractional held-days.

**Idempotency.** Outcomes are *derived* by replaying fills, so the same run twice must not write
the same episode twice. `(underlying, closed_at)` is the natural key — one position per ticker can
close at one instant — and a unique index on it makes the writer safely re-runnable, which matters
because it runs every cycle.

**What each row carries:** gross and **costed** P&L (slippage charged on both legs; judge on
costed, since paper fills sit near the quote and frictions alone flipped published results from
"beats the market" to "loses to buy-and-hold"), a **buy-and-hold benchmark** over the same ticker,
notional and window, and a **diagnosis** whose class implies a different fix.

**Both gaps closed the same day.** `exitReason` and `source` were initially null and hardcoded.
Now the fills query LEFT JOINs `orders` -> `trade_intents`, picking up `intent_id`, `decision_id`,
`strategy_id` and `bracket->>'exit_reason'`. The joins are LEFT at every step deliberately: a fill
whose order or intent is missing still needs scoring — the P&L happened — and dropping it would
make the scoreboard quietly incomplete in exactly the cases most worth examining. Missing
provenance arrives as null and is recorded as null.

`exit_reason` lives in `trade_intents.bracket` because `exec_role` cannot read `decisions`; it is
the only channel the exit path has, and it is what lets `diagnose()` tell a stop-out from a
take-profit — previously indistinguishable.

Provenance is tracked through the episode with a deliberate asymmetry: the **first** opening fill
wins (an averaging add did not start the position, so its intent must not be recorded as the
opener) and the **last** closing fill wins (a scaled exit's final sell carries the reason the
manager actually acted on). Five tests pin that, including the reversal-through-zero case.

`source` is now DERIVED from the opening strategy id rather than asserted, so a screen- or
signal-sourced trade will label itself correctly without another change to the writer.

**Column name wrong, twice in one session.** Migration 009 and the writer's dedupe query both
referenced `closed_at`, which does not exist — the column is `exit_at`. Caught by the operator
running it: `42703: column "closed_at" does not exist`. This is the second instance of the same
mistake today (the first being `post_mortems` in `reset_all.sql`), both from writing SQL against a
remembered schema rather than the real one. Fixed, and the whole INSERT and SELECT list is now
validated against migrations 005+009 programmatically rather than by eye.

Worth noting the failure mode was safe but silent-ish: `loadRecorded()` would have thrown, the
outer catch in `writeOutcomes` would have logged it, and nothing would have been scored — no bad
data, but also no measurement, and only a log line to say so.

350 tests passing, typecheck clean. **Apply migration 009 before the next control-plane deploy**,
or the writer logs an error every cycle (harmless — it never throws) and scores nothing.

### 2026-12-14 (cont'd) — First real diagnosis after the reset, and a third column-name bug

**What the pipeline check showed.** `strategies` = 2, so control-plane booted and recreated them.
`market_snapshots` = 58 and fresh. A crypto cycle ran at 08:01 UTC and **abstained** on BTC/USD
for $0.018 — the council is alive and working. No crypto positions, so the sleeve is not blocked.
All eight tables from migrations 002-009 present.

**`daily_bars` = 0 while snapshots are current.** Those two facts are contradictory under the new
code: the writer reads the cache and, since the race fix, syncs on demand when it misses. An empty
`daily_bars` alongside fresh snapshots therefore means **`execution` is still running the old
build** — it is fetching bars directly, as it did before migration 008. Nothing to fix in code;
the deploy has not happened.

**Third column-name bug, and this one was in production code.** `morning-brief.ts` queried
`WHERE asset_class = 'stock'` on `market_snapshots`, which has no such column — every brief would
have failed with 42703. `market_snapshots` distinguishes stock from crypto by whether any symbol
key contains '/', which is the idiom `scheduler.ts` has used all along; the brief now uses the same
predicate. The diagnostic script had the identical mistake and is fixed too.

That is three in one day — `post_mortems` in a TRUNCATE, `closed_at` on `signal_outcomes`,
`asset_class` on `market_snapshots` — all from writing SQL against a remembered schema rather than
reading it. Added `scripts/check-sql-columns.mjs`: it parses CREATE TABLE and ALTER TABLE ADD
COLUMN from the migrations and flags WHERE-clause column references it cannot account for.
Deliberately crude and reports candidates rather than claiming correctness — a false positive costs
ten seconds, while each of these bugs cost a deploy cycle. Currently clean across 18 tables and
166 columns.

**Expected-empty, not broken:** `news_items` (07:40 ET has not run on the new build),
`morning_briefs` (the `control-plane-brief` service does not exist yet), `signal_outcomes` (no
position has closed), and `trade_intents`/`nav_history`/`positions_snapshot` (fresh after the
reset, and the one decision was an abstain).

### 2026-12-14 (cont'd) — Render CLI, and the real reason nothing was writing: RLS

With the Render CLI authenticated, `execution` turned out to be **live on the latest commit all
along** (`380dd44`, autoDeploy on commit). The earlier inference that it was running an old build
was wrong. The logs gave the actual cause, which neither guess had reached:

```
bars-cache: upsert failed for AAPL: new row violates row-level security policy for "daily_bars"
snapshot prune skipped (migration 007 applied?): permission denied for table decisions
snapshot written: 0/5 symbols, session=closed
```

**1. Row Level Security silently denied every insert into `daily_bars`.** On Supabase a GRANT is
necessary but not sufficient: RLS is enabled on tables created in `public`, and with RLS on and no
policy every row is denied regardless of privileges. Migration 008's grant was correct and still
produced nothing. Note the shape of the failure — not an error at deploy, not a missing table, but
a per-row denial that only surfaced as "0/5 symbols".

**This was waiting for every table added after migration 001**, not just `daily_bars`:
`signal_inbox` inserts from the capture endpoint, `signal_outcomes` from the outcome writer,
`morning_briefs` from the brief, `news_items` from the news fetcher. Each would have failed
identically, at a different time, and been diagnosed separately as its own mystery.

Migration 010 disables RLS on every table these migrations created rather than writing policies,
because **this system's access control is Postgres role grants, not RLS**. The Ship Order
explicitly rejected Supabase's Data API and RLS on the grounds that it reintroduces the "public
endpoint, weak guard" failure mode the architecture exists to avoid; nothing here is reached
through PostgREST. Keeping RLS on would mean maintaining a second permission system that only ever
denies.

**2. The snapshot prune could not read `decisions`.** It checks `NOT EXISTS (SELECT 1 FROM
decisions ...)` to skip referenced snapshots, but `exec_role` deliberately cannot read that table —
a design property recorded in `journal.ts`, which is why the exit path carries its reason in
`trade_intents.bracket.exit_reason`. Rather than grant the table, 010 grants **column-level SELECT
on `decisions.snapshot_id` only**: the prune can resolve whether a snapshot is referenced and still
cannot read a verdict, a ticker, or any reasoning.

**Also confirmed from the logs:** `FRED_API_KEY is not set`, so snapshots carry `vix=0`, and all
six Render services exist with autoDeploy on commit — the Blueprint sync was already done.

**What was right about the guards:** `snapshot written: 0/5 symbols` rather than five rows of
zeroes. The 2026-11-13 fix that records a symbol as *missing* instead of writing a zero price is
what made this loud and harmless rather than silent and wrong, and the council would have skipped
the cycle with `stock_snapshot_has_no_prices` instead of abstaining on fabricated data.

### 2026-12-14 (cont'd) — The brief would have reported "no news" all winter

Asked why there was no news recap, and the answer was a scheduling bug of mine. The two jobs use
**different clocks**:

| | Schedule | EST | EDT |
|---|---|---|---|
| News fetch (`execution`, node-cron with `timezone`) | `40 7 * * 1-5` **ET** | 12:40 UTC | 11:40 UTC |
| Morning brief (`control-plane-brief`, Render cron) | `0 12 * * 1-5` **UTC** | 07:00 ET | 08:00 ET |

Render cron schedules are UTC with no timezone option, so the brief is fixed in UTC and drifts in
ET. node-cron takes a timezone, so the news fetch is fixed in ET and drifts in UTC. At 07:40 ET
they cross: in EST the news lands at 12:40 UTC, **forty minutes after** the brief has already been
written. Correct in summer, wrong every winter — and it is winter.

Fixed by moving the news fetch to **06:00 ET** (11:00 UTC in EST, 10:00 UTC in EDT), comfortably
before 12:00 UTC in both halves of the year, with a comment telling the next person to check the
ordering in BOTH halves whenever either schedule changes. `NEWS_LOOKBACK_HOURS` widened 18 -> 20 so
a 06:00 ET fetch still reaches back to 10:00 ET the previous day, covering the prior session, the
after-hours tape and the overnight move.

Worth noting what made this findable: nothing would have alerted. The brief would have rendered
every morning with an accurate `No news returned` warning, and the warning would have been read as
a data-tier problem rather than a clock problem. The failure was only visible by comparing two
schedules expressed in different timezones, in two different files, one of which cannot express a
timezone at all.

### 2026-12-15 — Exits fired for the first time, and that exposed why `fills` was always empty

**The exit path worked end to end.** With `CRYPTO_EXIT_DRY_RUN=false` (verified as the exact
5-character string before arming — a trailing character would have silently left it dry):

```
exit intent written: BTC/USD sell qty=0.061795851 reason=stop_loss
  price 44168.485 is -47.27% below avg cost 83764.91 (stop at -20.00%)
exit intent written: ETH/USD sell qty=0.448402394 reason=stop_loss
  price 1379.253 is -37.76% below avg cost 2215.86 (stop at -20.00%)
order-submitter: submitted BTC/USD sell x0.06179585 — alpaca_order_id=95b0452e...
order-submitter: submitted ETH/USD sell x0.44840239 — alpaca_order_id=4d0e3a3a...
```

Council -> intent -> claim -> Alpaca, with real order ids. The sleeve had been frozen since
2026-11-13; these were the original underwater positions, which survived the database reset because
the reset truncated `positions_snapshot` but never touched the broker — Alpaca still held them, and
`execution` repopulated the table from the authoritative fetch.

**And immediately behind it, the bug that mattered more:**

```
fill-writer: order not found for client_order_id=9d13a88b-..., ignoring (non-council order)
```

`order-submitter` never sent `clientOrderId` to Alpaca, so Alpaca generated its own. The `orders`
row stores OURS (`intent.client_order_id`), `fill-writer` matches an incoming fill against that
column, and the two could never match — so **every fill for every council order has been silently
discarded since the system was built.** That explains an anomaly nobody had chased: positions and
NAV were present (written by the authoritative position fetch and EOD reconciliation) while `fills`
stayed empty.

The consequences reach further than they first appear. No `fills` means no post-mortems — and the
outcome writer wired yesterday reads `fills`, so **it would have scored nothing, ever**, while
logging a cheerful `episodes: 0, written: 0` each cycle. The measurement layer this whole rebuild
was for would have been structurally incapable of measuring anything, and the failure would have
looked exactly like "no trades have closed yet".

Fixed by passing `clientOrderId: intent.client_order_id` on both the crypto `market()` and the
stock `bracket()` calls.

**The stock managed-exit gap was closed the same session.** That path used Alpaca's close-position
endpoint, which accepts no `clientOrderId` — so its fills would have been discarded by the very bug
just fixed, leaving the outcome writer unable to score a single stock exit. Replaced with
cancel-then-sell: list the symbol's open orders, cancel the entry's bracket legs individually
(which would otherwise compete with or reject the sell), then submit a plain market sell carrying
our own id. Two extra API calls to keep the fill matchable, which is the only reason the
measurement layer sees anything. A leg that already filled or expired cannot be cancelled and that
is tolerated — the point is only that no live leg competes with the sell.

**Also observed:** alerts fired for both exits and went nowhere —
`RESEND_API_KEY and ALERT_WEBHOOK_URL not set — alert logged`. Two stop-losses on a live account is
exactly the event that should reach a human.

### 2026-12-16 — Daily position-size audit, and why averaging those positions was declined

**The book, read from `positions_snapshot`:** AAPL 13 long @ 357.64 (-8.3%), TSLA 8 long @ 417.40
(-12.2%), MSFT 30 **short** @ 458.13 (+$1,053), NVDA 52 **short** @ 135.78 (+$876). NAV $98,325.
Both shorts profitable, all longs losing — the account was positioned long into a decline.

**Asked whether averaging AAPL and TSLA made sense. Declined, on two grounds.**

Mechanically it would not fire: `STOCK_MANAGE_CONFIG.addStepFraction` is 0.20, so the first add
needs -20% below average cost, and both sit well inside that.

More importantly it *should* not. Averaging down is a bet that the original thesis is intact and
the price is temporarily dislocated. **For these positions there is no thesis** — the reset
truncated `decisions`, `orders` and `fills`, so nothing records why they were opened or what would
invalidate them. Adding capital to a position whose reasoning no longer exists is not averaging,
it is doubling a guess. (`managePosition` is also long-only, so the shorts were never in scope.)

**The real finding: a position can sit at a size the gate would never approve.** MSFT short is
~$12,690 against $98,325 NAV — **12.9%, above the 10% cap** and more than double the 5% cap in
force when it was opened. It had been in the book unremarked, because `riskGate` checks an intent
at CREATION and nothing ever re-examines an open position. Three ways that happens, all real: the
limit moved (5% -> 10% on 2026-12-14), the position was opened outside the system, or NAV fell so
a compliant position became non-compliant without trading.

**`packages/sizer/src/audit.ts`** (13 tests) audits open positions against the shared limits, wired
into the morning brief so it runs daily and renders on `/brief`. A breach is promoted to a brief
**warning**, not a footnote.

Two deliberate design points:

**Exposure is measured as ABSOLUTE market value.** A short's risk is its size, not its negative
sign; treating -$12,690 as "less than zero exposure" is exactly how an oversized short hides from a
naive check. A test pins this, and another asserts a long and a short do not cancel in gross
exposure.

**It reports; it does not enforce.** Forcing a position back under the cap means selling into
whatever the market is doing at 08:00 — a trading decision dressed as a compliance one. The
position manager already reasons about price with stops, targets and the decision point. The
audit's job is to ensure an oversized position is never a surprise; acting on it stays a human
call. The brief says so in as many words.

371 tests passing, typecheck clean.

### 2026-12-16 (cont'd) — No position has a stop, and dust rebuilt the deadlock

Checked Alpaca directly for protective orders behind AAPL and TSLA. The answer was blunt:

```
OPEN ORDERS: 0
AAPL  qty=13   upl=-399.40   -8.6%
TSLA  qty=8    upl=-434.43   -13.0%
MSFT  qty=-30  upl=+1142.50  +8.3%
NVDA  qty=-52  upl=+962.37   +13.6%
```

**Not one position has a stop, a target, or any resting order.** They were opened outside the
current system, so they never received brackets. That inverts the risk calculus on arming the
stock manager: with `STOCK_EXIT_DRY_RUN=true` **nothing in existence can close AAPL or TSLA**, at
any price. Arming it is the risk-REDUCING action, not the risky one.

**Two gate bugs found in the same check, both in `parsePositionTickers`.**

*Dust counts as held.* Closing BTC and ETH left 0.000000001 and 0.000000004 at Alpaca. The filter
was `qty > 0`, so the gate still read both as held and `no_open_position` would reject every new
crypto decision — **recreating the month-long deadlock over a billionth of a coin**, hours after
it was cleared. Fixed with a `DUST_MARKET_VALUE_USD = 1` floor, applied in `tickers.ts`,
`exits.ts` and `stock-exits.ts`. A dollar rather than a quantity epsilon because quantities are
not comparable across instruments — 0.0001 BTC is a few dollars, 0.0001 shares is nothing — and
because a sub-$1 remainder is below any order size the broker would accept anyway.

*Shorts were never held at all.* The same `qty > 0` test excluded negative quantities, so
`no_open_position` **silently did not apply to shorts** — the gate would have allowed opening a
second short in a name already short, stacking exposure the cap was meant to prevent. Now measured
on absolute quantity. This one had been latent since migration 001 and would never have surfaced
without an account that actually held shorts.

378 tests passing, typecheck clean.

### 2026-12-16 (cont'd) — Asymmetric management: minimise losers, maximise winners

**Request:** before a loss reaches -20%, actively find a way to reduce it or exit near break-even;
and maximise profitable positions rather than capping them. The manager was PASSIVE in exactly
those two zones — between 0% and -20% it held, and at +30% it exited flat whether the move was
exhausted or still running.

(Separately declined: opening a short in the same name to "come out of the loss". Alpaca nets
positions within an account, so a short against a long simply reduces the long — there is no
second position to open. And conceptually it would FREEZE the loss at today's price rather than
reduce it: net exposure zero means no path back to break-even, plus borrow costs. A loss returns
only two ways, price recovering or average cost falling, and hedging forecloses both.)

**Two mechanisms, both deterministic and off by default for crypto.**

`breakevenEscapeAfterDrawdown` (0.08) + `breakevenEscapeBuffer` (0.02) — a position that has been
at least 8% underwater and climbs back to +2% **gets out whole** rather than holding for a target
it is unlikely to reach. The buffer exists because exiting at +0.5% books a loss and calls it flat;
2% clears a round trip.

`trailActivate` (0.15) + `trailGiveBack` (0.33) — once up 15%, the trail governs and **the flat
+30% target is suppressed**, so a position that runs to +80% is held while one that peaks at +40%
and fades to +27% is closed.

**Three ordering bugs found by the existing tests, each worth recording:**

*Break-even escape hijacked every profitable exit.* Without an upper bound it fired on any
position that had ever dipped, relabelling a +30% win as an "escape" and pre-empting both
`take_profit` and `recovery`. Now bounded above by the trail activation: the escape owns the
near-break-even band only.

*`recovery` capped averaged winners at +2%.* It is an escape mechanism too, so once a position has
run past the trail activation it is winning rather than escaping. Given the same ceiling —
otherwise averaging a position permanently caps its upside at +2%, which is the opposite of
maximising.

*The time exit was backwards.* `defaultMaxHoldDays` is 14 for a winner against
`underwaterMaxHoldDays` 45 for a loser — it forced a runner out after a fortnight while giving a
losing position six weeks. The asymmetry is kept for an un-trailed position, where a stale thesis
genuinely should expire, but **a position whose trail is active is exempt**: the trail, not the
calendar, decides when a winner is finished.

Excursion inputs (`lowestSinceEntry` / `highestSinceEntry`) are optional and fall back to the
`recentCloses` window — approximate, since that window may not reach back to entry, and documented
as such so the mechanisms degrade rather than silently never firing.

126 sizer tests passing, typecheck clean. Crypto behaviour unchanged: both mechanisms are null in
`DEFAULT_MANAGE_CONFIG`, asserted by a test.

### 2026-12-16 (cont'd) — Partial de-risk: the "short against the long", as the trade it actually is

**Request:** when a losing position looks like it will fall further, open a short of about 50% of
the holding to cap the loss.

**At Alpaca that position cannot exist.** The account NETS positions within a symbol: you cannot
hold long 8 TSLA and short 4 TSLA. Submitting a sell of 4 while long 8 reduces the long to 4.

**And it is the same trade anyway.** Long 8 then "short 4" leaves 4 shares exposed to a further
decline; selling 4 leaves 4 shares exposed. Identical P&L from that point, except the sell has no
borrow cost and actually executes. So the mechanism is a partial SELL, and the request is sound
even though the instrument is not available.

`deriskAtLoss` (0.12), `deriskFraction` (0.5), `maxDerisks` (1). Fires when the position is 12%
underwater AND the same bearish filters that would refuse an averaging add are tripped. That
pairing is the design: **when the tape says there is further to fall, halve the position; when it
says the sell-off has stabilised, the add is allowed instead.** The two can never both be right,
which is why they share one evidence computation — hoisted to the top of `managePosition` so a
de-risk and the add it pre-empts can never fire on different readings of the same tape.

**Bounded on BOTH sides, which took two fixes.** Above 12% nothing is wrong yet. Below the -20%
decision point the full exit (`no_recovery_expected`) is what the evidence calls for, and the
first version half-sold there instead — then still half-sold at *exactly* -20%, because
`80/100 - 1` is `-0.19999999999999996`, which is strictly greater than `-0.20`. Same float class as
the bug found on 2026-12-14, opposite direction; epsilon on both comparisons now, each with the
arithmetic in a comment.

**One consequence recorded where it will be seen.** The managed-exit path is cancel-then-sell, so
a partial sell cancels the symbol's open orders first: if the entry's bracket legs are live they
go away and **the remaining shares keep no broker-side stop**. The remainder stays managed in
software (`runStockExits` runs every stock cycle and still applies `hardStopFraction`), but the
protection becomes ours rather than Alpaca's. The log line says so explicitly rather than leaving
it to be discovered from an unprotected position.

396 tests passing, typecheck clean. Crypto unchanged — `deriskAtLoss` is null in
`DEFAULT_MANAGE_CONFIG`, asserted by a test.

### 2026-12-16 (cont'd) — Why the macro regime never worked: it was never called

**Reported as "still having an issue with macro economics". The cause was not configuration.**

`packages/regime` was written on 2026-12-13 with 44 passing tests and then **never wired to
anything**. `morning-brief.ts` passed `macro: null, geo: null` literally, with a comment saying
the FRED fetch was "a follow-up". Every brief since has therefore carried "Macro regime
unavailable" — not because a key was wrong, but because no code ever fetched a series or called
`scoreMacroRegime`.

**The warning text made this materially worse, and that is my doing.** It read:

> Macro regime unavailable — bond/credit inputs missing or too short. **Check FRED_API_KEY.**

The key was fine. It had been set on `execution` (for the snapshot VIX) and the operator checked
it more than once on the strength of that sentence. A warning that names a likely cause it cannot
actually distinguish does not help — it sends someone to re-verify working configuration while the
real gap (a missing call) goes unexamined. **Rule taken from this: a warning states what is
missing and points at the log; it does not guess at why.** The test that asserted the old wording
("naming the likely cause") now asserts the opposite and carries the reason.

**A second, independent reason it would have stayed broken even once wired:** the brief runs in
`control-plane-brief`, a separate cron service from `execution`. Setting `FRED_API_KEY` on
`execution` could never have reached it. Now declared in `render.yaml` on that service.

**Fixed.** `packages/regime/src/fred.ts` (11 tests) fetches `T10Y2Y`, `BAMLH0A0HYM2` and `VIXCLS`
concurrently and `morning-brief.ts` scores them. Decisions worth knowing:

- Fetched from control-plane, not execution. FRED is a public source needing no broker
  credential, so the hard invariant does not apply, and the brief is the only consumer.
- **FRED's "." missing marker maps to null, never 0.** A market holiday is a gap, not a reading;
  zero would drag every percentile and make a closed market look like a VIX collapse. Pinned by a
  test.
- **One failed series does not abort the rest.** `scoreMacroRegime` needs only MIN_INPUTS legs, so
  two of three is a real reading; the failures are returned and logged by series id.
- A FRED outage does not take the brief down — the market table, news and position audit are all
  still worth publishing.
- **TLT momentum is absent.** TLT is an ETF, not a FRED series, and the only price source here is
  Alpaca, whose credential control-plane must never hold. Three of four legs, weight 7 of 8, well
  past MIN_INPUTS. To restore it: add TLT to `WATCH_SYMBOLS` so `execution` caches its bars, then
  read `daily_bars` — a DB read, not a broker call.
- **Geopolitical stays null, deliberately.** The GPR index publishes as `.xls`, which needs a
  spreadsheet parser this repo does not have. The brief now says that in as many words — "Not a
  misconfiguration" — so it is not mistaken for another broken key.

403 tests passing, typecheck clean.

### 2026-12-17 — Absolute-level guards: a percentile cannot tell "off the tights" from "crisis"

**Found the moment the macro regime first ran on real data.** The brief scored -0.93, past
`STAND_DOWN_SCORE`, giving `size_multiplier: 0` — a total halt on new positions. The legs:

| series | value | contribution |
|---|---|---|
| T10Y2Y | 0.19 | -0.94 |
| BAMLH0A0HYM2 | **3.91%** | **-1.00** |
| VIXCLS | 25.4 | -0.83 |

The credit leg is the problem. **HY OAS at 3.91% scored the maximum possible stress reading** —
yet 3.91% is historically benign (2020 peaked near 10%, 2022 near 6%). All the percentile said was
"spreads widened off a very tight base", because `percentileRank` only knows the last 252 trading
days and the value topped that window.

`percentileRank` remains right for the term spread, whose absolute level genuinely means nothing
without context — that was the reasoning in `score.ts` and it still holds there. It is **wrong as
the sole input for credit spreads and VIX**, where the absolute level is interpretable: 3.91% vs
10% is a real difference and a percentile discards it. Two of three legs were being scored by a
method structurally unable to distinguish a correction from a crisis.

**Both fixes applied, as chosen: the guards and the threshold.** They compound deliberately, and
the consequence is stated in the code — a macro-only stand-down is now hard to reach and needs
near-unanimous extremes whose absolute levels also agree.

`MACRO_ABSOLUTE_GUARDS` (`credit_spread` benign 5.0 / severe 8.0, `vix` benign 28 / severe 40),
`BENIGN_MAX_MAGNITUDE` 0.5, `ELEVATED_MAX_CALM` 0.25, and `STAND_DOWN_SCORE` -0.75 -> **-0.90**.

**The guard is SYMMETRIC, which was not in the original diagnosis and is the more dangerous half.**
A percentile can claim maximal CALM just as wrongly as maximal stress: VIX 45 sitting at the
bottom of a 45-80 range scores +1.00. Capping only the stress side would have licensed full
position size in the aftermath of a crash — a worse failure than standing down too early, and
invisible until it cost money. Both directions are capped, each with its own test.

Thresholds are absolute levels, so they are written where they can be argued with rather than
buried in a percentile. A capped leg carries a `note` reading
`percentile -1.00 capped to -0.50 by absolute level 3.91`, so the brief never shows a number that
nothing explains.

Two tests pin the behaviour at both ends: the exact 2026-12-17 reading is reproduced and asserted
to stay `risk_off` with a non-zero multiplier (the tape IS selling off — that part was right), and
a genuine crisis (HY OAS 9%, VIX 50) is asserted to still stand down to zero.

413 tests passing, typecheck clean.

### 2026-12-17 (cont'd) — Scoring the council on the trades it REFUSED

**Request:** validate every call — approved, rejected and abstained — against whether the thesis
was right. The framing, which is correct: a refusal is a SUCCESS when the thesis it blocked would
have lost, and a FAILURE when that thesis would have won.

**The blocker was foundational: `decisions` recorded the verdict but not the prediction.** For an
approval the thesis survives in `trade_intents`. For a reject or an abstain **nothing survived** —
no direction, no horizon, no reference price; `gate_result` holds the gate's objections, not the
claim being judged. So the larger half of the council's behaviour has never been measurable, and
the question "was refusing that right?" had no answer in principle, not merely in practice.

**What already existed and what did not.** `StockRecommendation` already carries `direction`,
`horizon_days`, `thesis` and `invalidation_condition`, and it is produced even when the council
abstains. The only genuinely missing fact was the price at decision time.

**Migration 011** adds `thesis_side`, `thesis_ref_price`, `thesis_horizon_days`, `thesis_target`,
`thesis_stop` to `decisions`, and a `decision_reviews` table. Two decisions worth recording:

- **`thesis_ref_price` is denormalised, not read back through `snapshot_id`.** `market_snapshots`
  is pruned on a retention schedule (007), so the reference price would vanish precisely for the
  older decisions whose outcomes are finally knowable. A review system that loses its oldest
  evidence first biases every aggregate toward recent, unresolved calls.
- **`direction: 'flat'` maps to NULL, not to a side.** A flat call predicts nothing; scoring it
  either way would invent a claim the council never made. Reported as `unresolvable` and excluded
  from every rate.

**`packages/eval/src/counterfactual.ts`** (20 tests) does the scoring. Design points:

- **Path-dependent, pessimistically.** A thesis with a target and a stop is right only if the
  target came FIRST. A trade that stops out and then rallies was a loss — the stop would have
  closed it — and scoring the horizon's closing price alone would credit theses that never
  survived to see it. **A bar touching both levels resolves as the STOP**: daily bars carry no
  intrabar sequence, so the order is genuinely unknown, and resolving the ambiguity toward the
  winner would inflate every result in the flattering direction.
- **The same cost model as settled trades** (`applyCosts`), not a second laxer one. Scoring
  counterfactuals gross while real trades are scored net would make every refused trade look
  better than every taken one and render the comparison meaningless.
- **Precision and recall, never accuracy.** Accuracy rewards a gate that approves nothing: refuse
  everything in a market where most theses fail and accuracy looks excellent while the system
  earns nothing. `blockedMeanReturn` is the number that catches this, and the resolver warns
  explicitly when the refused theses were profitable on average.
- Bars are taken **strictly after** the decision date. A bar from the decision day includes price
  action that preceded the call, and crediting a thesis with a move it was made after is lookahead
  in the one direction that flatters it.

**A wrong justification found and corrected along the way.** A test asserting "+0.2% does not
survive a round trip" failed. The test was wrong — but it exposed worse: the comment on
`recoveryProfitFraction` claimed "a round trip costs ~80bp all-in, so a 0.5% profit exit nets a
LOSS". **Measured, the shared cost model charges ~4bp** (MIN_SLIPPAGE_BPS 2 per side), so 0.5%
nets about +0.46% — a real if small profit. Wrong by a factor of twenty. The 2% value is kept on
an honest rationale (a 46bp exit is not wrong, it is not worth spending the ladder's one add on,
and the 2bp floor is calibrated on calm large-caps rather than the tape that put a position 20%
down). Same class of error as the "Check FRED_API_KEY" warning: a plausible number in a comment,
never measured, steering later decisions.

433 tests passing, typecheck clean. **Migration 011 is not yet applied** — it needs running
against Supabase before any thesis is recorded.

### 2026-12-17 (cont'd) — Architecture diagram, and four defects found while checking it

Added `docs/architecture.html`. Checking its labels against code and production corrected several
claims in the entries above. None of the four defects below is fixed yet.

1. **Migration 011 is not applied, but `66ab19d` is live.** Production has 0 of 5 `thesis_*`
   columns, and `writeJournal` inserts into them, so council decisions cannot be journalled (and no
   intent is written) until `packages/db/manual/apply_011_decision_thesis.sql` is run.
2. **Trailing stop and break-even escape use pre-entry prices.** `runStockExits` passes no
   `highestSinceEntry`/`lowestSinceEntry`, so the 30-bar fallback applies. Reproduced: entry 100,
   price 100, old high 130 -> full exit as `trailing_stop`. **Do not set
   `STOCK_EXIT_DRY_RUN=false` until this is fixed.** This reverses the earlier advice to arm it.
3. **`maxDerisks` is not enforced.** `runStockExits` never passes `derisks`, so a position can be
   halved on every run.
4. **The regime multiplier does not affect sizing.** `size_multiplier` is only stored in and shown
   on the brief. The claims that x0 halted new positions and x0.25 allowed quarter size were wrong.

Also: stock exits run once per weekday (14:30 UTC cron), not continuously.

**Update, 05:44 UTC:** item 1 is resolved. Migration 011 was applied by hand and verified in
production (table present, cp_role can insert, RLS off) before any council run hit the gap.

### 2026-12-17 (cont'd) — Stock exits now remember the position they manage

Fixes defects 2 and 3 from the previous entry. Both had one cause: `runStockExits` kept no state.
New `services/control-plane/src/position-state.ts` derives it from existing tables (no migration):

- **Holding start** from `positions_snapshot`, walking back until the ticker is absent.
- **High/low since entry** from `daily_bars` closes strictly after that day. `managePosition` no
  longer infers them from `recentCloses`; missing history means the mechanism waits, never fires.
- **The window restarts at an add.** The add lowers the average, so an older high would have tripped
  the trailing stop straight after averaging.
- **Adds and de-risks** counted from submitted intents in this holding. `adds` was hardcoded to 0,
  so averaging could also have repeated on every run.
- **In-flight check**, as crypto already had.
- `writeManagedIntent` labelled stock exits with the crypto strategy; now chosen by ticker.

`openedAt` is deliberately not passed: it would enable a calendar time exit stocks never had.
Limits: entry dates before the database reset are unknown, so highs before it are not seen; exits
still run once per weekday. 441 tests passing.

### 2026-12-17 (cont'd) — Broker-held trailing stops for shorts

MSFT (-30) and NVDA (-52) had no exit logic at all: `managePosition` is long-only and Alpaca had no
open orders. `execution` now keeps one GTC trailing buy-stop per unprotected short, checked every
minute (`short-stops.ts`, pure logic in `short-stop-plan.ts`).

- Trails 10% above the lowest price since placement (`SHORT_STOP_TRAIL_PERCENT`), tightened so the
  first stop risks at most 20% above entry or 2% of NAV. Held by the broker, not once a day.
- Orphaned stops are cancelled: a buy-stop outliving its short would open a long.
- Orders are read before positions, two sweeps must agree before placing, and the order id repeats
  within 10 minutes, so overlapping deploys cannot double up.
- Shorts with any other open buy order (bracket legs) are left alone. `SHORT_STOPS_ENABLED=false`
  turns the sweep off.

Limits: regular hours only, so an overnight gap can fill past the stop; no fixed profit target; stop
fills have no trade intent, so they alert but are not scored, and positions refresh at 16:35 ET.

### 2026-12-17 (cont'd) — Reversal watch on held positions, every 10 minutes

Asked for: a news tracker plus day-trader to spot reversals, held positions only. The trailing stops
react to price alone. `execution` now runs `reversal-watch.ts` every 10 minutes over open positions
(no watchlist, no market scan; dust under $25 skipped).

- **Chart:** the day-trader setups on daily closes and on 30-minute closes, each with the live price
  appended. Shorts use the bullish setups; longs use bearish mirrors written here
  (`packages/screen/src/reversal.ts`). Stocks only while the market is open.
- **News:** Alpaca news tagged to the held tickers, 24h lookback, at all hours. Tone comes from
  keyword rules on events, not a model: `execution` may not hold an LLM key. Price words are
  excluded because they restate the chart.
- **Levels:** one source is `watch` (recorded only). Two agreeing sources (chart + news, or both
  timeframes) is `alert`. Each distinct signal set is recorded once per ET day.
- **It never trades.** The setups and rules have no measured edge; `reversal_signals` (migration 012)
  stores the price at each warning so that can be checked before anything acts on them.
- Shown on the ops-web home page. `REVERSAL_WATCH_ENABLED=false` turns it off. Without migration 012
  it still runs and alerts, but warnings are not stored.

Limits: the keyword rules leave many headlines unclassified; intraday bars are IEX only; alerts reach
only the logs until a webhook or Resend key is set on `execution`.

### 2026-12-17 (cont'd) — MSFT short stop tightened from 10% to 5%

The user delegated the call ("decide based on market behaviour today"). The rule was fixed before the
open: tighten only if all three held. Checked 16:02-16:12 UTC, all three did:

- MSFT's first hour closed at 437.01 and it traded at 438.84, above Wednesday's high of 426.30.
- The latest reversal check (16:10 UTC) had MSFT at `alert`. It had flickered to `watch` at 15:30,
  15:40 and 16:00, so this was the weakest of the three.
- SPY was at 712.60, above Wednesday's close of 696.15.

The broker order was replaced in place, so the short was never unprotected: buy 30, 5% trail, low-water
mark kept at 428.05, stop 449.45 (was 470.86). Entry is 458.13. The default for new stops is still
10% (`SHORT_STOP_TRAIL_PERCENT` unchanged), so a re-placed MSFT stop would go back to 10%. NVDA untouched.

### 2026-12-19 — Why no stock trades: the watchlist is almost all held

Asked "why are there no trades". Crypto is trading (BTC buy 12-17 at 45,432, ETH buy 12-18 at
1,529.90, both filled). Stocks are not, for a structural reason: the stock council runs once a
weekday and may only pick from `WATCH_SYMBOLS` (AAPL, MSFT, NVDA, TSLA, SPY), and the gate's
`no_open_position` rule refuses any ticker already held. Four of the five are held, so SPY is the
only legal trade, and the allocator keeps choosing MSFT (gate-rejected 12-17, adversary-rejected
12-18). Not changed yet: needs a decision on widening the universe.

Fixed: `writeOutcomes` crashed every stock cycle with `column f.price does not exist`; `fills`
names the columns `fill_price` and `filled_at`. Corrected query verified against production.

### 2026-12-19 (cont'd) — Day-trader screen picks the stock candidates

Follows from the previous entry: the council could only choose from five names, four of them held.
`execution` now screens a universe every weekday at 06:30 ET and feeds the picks to the council.

- **Universe:** about 100 liquid large caps, roughly the S&P 100 (`packages/screen/src/universe.ts`);
  `SCREEN_UNIVERSE` overrides it. Daily bars are cached incrementally, about 150 requests a minute.
- **Screen:** the five day-trader setups on settled daily closes, after the existing price >= $5 and
  $5m/day liquidity filters. Held and watchlist names are excluded; the top 10 by number of setups
  fired are kept (`SCREEN_MAX_CANDIDATES`, `SCREEN_ENABLED=false` turns it off).
- **Snapshot:** now watchlist + held stocks + today's picks. Picks carry `screen_setups` (optional
  contract field). Held stocks are always included, so exit checks keep a price for them.
- **Allocator:** held names are marked `held: true` and it is told not to pick them; the gate already
  refused them, which wasted the whole daily cycle. Setups are described as a reason to look, not a
  signal. Sizing, the gate and the 10% NAV cap are unchanged.
- Picks are stored in `screen_candidates` (migration 013) so they survive a restart and can be scored.
  Without the table it still works until the next restart.

First production run (Sat 12-19): 102 names, 36 setup hits, all ten picks A-C because ties broke
alphabetically. Ties now break by 20-day dollar volume.

Limits: the setups have no measured edge; still one stock decision per weekday; the universe list
is maintained by hand.

### 2026-12-19 (cont'd) — Stock council runs hourly, on live prices

Asked to run the council every hour instead of once. Three things had to change, not one:

- **Live prices.** Snapshots took `last` from the daily-bar cache, refreshed after the close, so all
  day the council saw yesterday's close. An hourly council would have re-decided identical numbers.
  The snapshot writer now fetches one IEX snapshot for all symbols while the market is open:
  `last` is the latest trade, `prev_close` the last settled close. Technicals are still daily.
- **Schedule.** `control-plane` cron `45 13-20 * * 1-5` UTC (09:45-15:45 ET in both EST and EDT);
  the trading window is now 09:30-15:50 ET. Stock exits and outcome scoring run every hour too.
- **Entry limit.** Nothing capped how many 10%-of-NAV positions a day could open. New stock entries
  are limited to `STOCK_MAX_ENTRIES_PER_DAY` (default 2); exits and adds don't count.

Cost: about 7 x $0.05 a day, inside the $4 cap shared with crypto.

Both shorts were closed by their broker stops on Fri 12-18: MSFT at 449.54 (10:56 ET, the 5% trail;
about +$258 against the 458.13 entry) and NVDA at 139.08 (12:05 ET, the 10% trail; about -$172
against 135.78). The MSFT over-cap question is moot. Held now: AAPL, TSLA, and small BTC and ETH.

### 2026-12-19 (cont'd) — Production audit of every feature, and docs/HOW_IT_WORKS.md

Asked why there are so many bugs. Checked every service's logs since 12-16 and every feature's
table in production. Working: snapshots (stock and crypto, current), daily bars (103 symbols),
news, briefs with narrative and macro regime, decision journalling, short stops, reversal watch
(migration 012 applied; an earlier note here that it was not was wrong), the screen.

Found and fixed: stock exits treated "BTCUSD" as a stock (positions store crypto without a slash).

Found, not fixed (listed in HOW_IT_WORKS.md section 7): alerts go only to logs; broker stop fills
have no trade record so outcomes cannot score them (needs schema change); order status never
finalised (mitigated by intent expiry); migration 013 unapplied; signal-inbox crash-looping;
20 crypto sell intents failed on 12-16 for coins already sold (not recurring since positions refresh
on fills). Also noted: council stock brackets (~2 ATR target) normally close a trade before the
+30%/-20% rules apply.

Why the bugs: features were built and unit-tested in isolation but never run end to end against
the real database and broker before shipping; several failed only in production (wrong column
names, unapplied migrations, ticker formats differing between Alpaca and our tables).

### 2026-12-19 (cont'd) — Record every fill, keep order status current (migration 014)

Fixes known gaps 2 and 3 from the audit, and a larger one found while fixing them: fills of orders
the council did not place were dropped. That covered short stops and also **every broker-side
bracket leg**, so no bracket stop-out or target hit on a council stock trade was ever recorded or
scored.

- Migration 014 makes `orders.intent_id` and `client_order_id` nullable and lets exec_role update
  `alpaca_status`. Council orders keep their foreign keys.
- `fill-writer` creates an `orders` row (no intent) for any untracked fill, stores the fill, and
  then refreshes positions and NAV as for council fills. Short-stop fills previously left positions
  stale until the 16:35 reconcile.
- Every trade-update event now sets the order's broker status (filled, partially_filled, canceled,
  ...). Intent status is unchanged on purpose: several exit and averaging queries read 'submitted'
  as "sent and filled". The dashboard shows the order status instead.
- Both degrade to a one-time warning until 014 is applied. `apply_013_014.sql` applies both.

**Update:** migrations 013 and 014 applied by the user and verified as exec_user (columns nullable,
status update allowed, test inserts into `orders` and `screen_candidates` succeed and were rolled
back). The four existing orders were corrected from Alpaca: pending_new -> filled.

Still yours: set `ALERT_WEBHOOK_URL` on execution (alerts reach only logs); suspend signal-inbox
(the CLI cannot suspend services or set env vars). The MSFT/NVDA stop fills of 12-18 are not
backfilled; their entries predate the database reset, so they could not be paired anyway.

## 6. Current status / what's next

*Status table last reconciled against §5 on 2026-11-27.*

**Platform:** Render (Blueprint `render.yaml`), moved from Railway on 2026-11-08 after Railway's
October 2026 breach. Four services: `control-plane` (cron, stocks, 9:30–10:30 ET), `control-plane-crypto`
(cron, `0 */2 * * *`), `execution` (worker), `ops-web` (web, Basic auth, SELECT-only role).
Database: Supabase Pro, Supavisor session-mode pooling.

| Milestone | Status |
|---|---|
| M0 — Rotate every secret ever stored in Railway, delete the Railway project | **Not done** — the longest-standing open item; required before real capital, and overdue since the 2026-10-21 breach disclosure |
| M1 — Foundations | **Done** |
| M2 — Audit spine & safety primitives | **Not started** |
| M3 — Deterministic core (Kelly sizer, risk gate) | **Done** — 82 tests in `packages/sizer` |
| M4 — Execution service | **Done** — claim loop, bracket/market orders, trade stream, fills, EOD reconciliation |
| M5 — Control plane (specialist, council, scheduler) | **Done** — with cycle logging (`log.ts`), preflight env checks, Anthropic key probe per run |
| M5+ — Crypto trading | **DEADLOCKED** — `CRYPTO_EXIT_DRY_RUN` defaults true so exits never sell; held BTC/ETH then fail `no_open_position` forever. The whole sleeve is frozen. One env var fixes it |
| M5+ — Stock trading | **Code done, not yet confirmed working end to end.** The first three stock decisions (11-17/18/19) were all approved and all failed at Alpaca; the fractional-share and cent-rounding fixes landed 11-19 but no successful stock fill has been observed since |
| Phase 2 — Alerting (`packages/alerts`) | **Done** — Resend email + `ALERT_WEBHOOK_URL`, `sendAlertOnce`; triggers on order failure, NAV drawdown ≥5%/≥10%, EOD P&L, spend cap, Anthropic 401/403, Alpaca auth errors |
| Phase 2 — Macro/news context | **Done in code** — Fear & Greed + CryptoPanic headlines; FRED VIX path present but keyless (see open items) |
| Phase 2 — ops-web dashboard + `/decisions` | **Done** — NAV, positions, every council run incl. abstains with full reasoning |
| Phase 2 — Post-mortems | **Code done, inert** — migration 002 was never applied as of 2026-11-13 |
| Crypto exits & cost-averaging | **Code done, dry-run** — `CRYPTO_EXIT_DRY_RUN` / `CRYPTO_AVERAGING_DRY_RUN` default `true`; nothing exits until deliberately flipped |
| Expert-signal feed (manual paste) | **Built and pushed, unproven** — 26 tests against a stubbed model, never run against a live one; migration 003 not applied |
| Morning brief (`packages/brief` + migration 006) | **Logic + schema complete, tested (31 tests), unwired** — no 08:00 cron, no narrative call, no `/brief` route. Alpaca's own news API closes the stock-news gap on existing credentials |
| Screening (`packages/screen`) | **Wired: picks the stock candidates each morning (2026-12-19) and checks held positions for reversals** — five day-trader setups as pure functions over closes. Candidate generators, not believed edges; needs the daily-bars split before it can run over a real universe |
| Reversal watch (held positions) | **Wired, alert-only** — every 10 min in `execution`, chart setups plus news. Unproven; needs migration 012 to store warnings |
| Regime scoring (`packages/regime`) | **Code complete, tested (44 tests), UNVALIDATED and unwired** — `macro-regime-v1` (bonds/credit/VIX) and `geopolitical-regime-v1` (Fed GPR index). Emit size multipliers, not trades. No backtest harness yet, so no evidence either way |
| Stock risk strategy (+30% / -20% + averaging escape) | **Wired and deployed, DRY RUN** — `runStockExits` runs at the start of every stock cycle; managed exits route through Alpaca's close-position endpoint so bracket legs are cancelled. Set `STOCK_EXIT_DRY_RUN=false` to arm |
| Evaluation layer (`packages/eval` + migrations 005/009) | **WIRED** — `writeOutcomes` runs every stock cycle, scoring closed positions with costed P&L, benchmark and diagnosis. 65 tests. Needs migration 009 applied |
| ~~Evaluation layer (unwired)~~ | ~~**Code complete, tested (47 tests), unapplied**~~ — cost model, refusing-verdict scorer, failure taxonomy, `signal_outcomes` ledger |
| Expert-signal feed (autonomous capture) | **Partially built** — migration 004, `signal-inbox` service and control-plane inbox helpers are code-complete and tested (35 new tests); the inbox processor, cadence rewrite, dynamic watchlist, stock exit path and the Chrome extension itself are **not written**. Nothing deployed |
| Tier 2 — TimesFM forecaster | **Sidecar + wiring exist, disabled** — `services/forecaster` (Python), `fm_forecast` plumbed through contracts and prompts; off unless `FORECASTER_URL` is set |
| Tier 2 — Kalshi prediction markets | **Not started** |
| M6 — Observability & go-live | **Not started.** The 30-day unattended clock has not begun |

**Open items, in the order they block progress.** Items 2–6 are "last known from the entry that
raised them" — they are environment/database state, not code, and no later §5 entry records them as
resolved; re-check production before trusting this list.

1. **M0 key rotation + Railway project deletion.** Operational, never done.
2. **Migrations 002 (`post_mortems`), 003 (`expert_signals`) and 004 (`signal_inbox`) not applied.** Pasteable SQL lives in
   `packages/db/manual/`; both need super-user in the Supabase SQL Editor (there is no `pgmigrations` table).
   Post-mortem learning and the entire signals feature stay inert until then.
3. **`CRYPTO_EXIT_DRY_RUN=true`.** A dry run against production data showed both open positions would be
   stopped out (BTC −14.9%, ETH −9.1%, ≈ −$860 realised). Crypto still has no broker-side stop — Alpaca paper
   has no crypto brackets — so exits depend entirely on this path.
4. **`FRED_API_KEY` unset** → snapshots carry `vix=0, stale_days=999`. The prompt layer now presents this as an
   explicit data gap rather than a signal, so it no longer triggers spurious vetoes, but the macro input is
   genuinely missing.
5. **Alerts may be log-only.** With neither `ALERT_WEBHOOK_URL` nor `RESEND_API_KEY` set on a service, every
   alert path degrades to logs — the exact condition that hid the 2-day council outage in November.
6. **Unreconciled BTC position.** The old shared try/catch left the BTC position at roughly 5x its sized
   notional; the `orders` table still needs to be checked against Alpaca.
7. **Two fake `schema_failure` rows** in production `decisions` (written by a dry run with a fake key) must be
   deleted as super-user — `decisions` is append-only for `cp_role`.
8. **Uncommitted work on `poc/trading-council`.** The expert-signal feed, a root `Dockerfile`, and
   `scripts/setup-db.mjs` were on disk only at the time of writing; committed and pushed 2026-12-13.

**Standing lesson from November.** The council "worked" for days while 100% of its stock output failed
downstream, and died for two days without anyone noticing. Monitor intent *outcomes* and fills, not decision
counts; a green cron is not a working system.

**Open as of 2026-12-17:** stock exits remain in dry-run pending a decision to arm them; regime multiplier is not connected to sizing.
