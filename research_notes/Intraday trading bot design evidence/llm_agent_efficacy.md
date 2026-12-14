# LLM / Multi-Agent Trading Agent Efficacy: Evidence Review

**Source-tier convention used throughout:**
- **T1 — Peer-reviewed** (journal or main-track/refereed conference)
- **T2 — Preprint** (arXiv, SSRN; includes workshop papers without full review)
- **T3 — Secondary opinion** (blogs, practitioner commentary) — clearly labeled

**Headline summary for the architect:** I found no peer-reviewed, independently
replicated evidence that a multi-agent LLM "council" architecture produces
risk-adjusted trading outperformance over simple deterministic rules or
buy-and-hold. The positive results (TradingAgents, FinMem, FinAgent) are all
T2 preprints or workshop papers, and the three independent re-evaluations I
found (FINSABER/KDD 2026, "Alpha Illusion", rta-bench-1) each reverse or null
the original claims once costs, longer windows, broader cross-sections, or
look-ahead controls are applied. By contrast, there *is* T1 peer-reviewed
evidence (Lopez-Lira & Tang, *Journal of Financial Economics* 2026) that LLMs
extract predictive signal from unstructured news text — i.e. the evidence
supports LLMs as a text-to-signal layer, not as a decision/sizing layer.

---

## Q1. What exactly does the TradingAgents paper (arXiv 2412.20138) report?

### Takeaway
TradingAgents reports extraordinary numbers — up to 26.6% cumulative return
and a Sharpe of 8.21 — from a **three-month** backtest (1 Jan – 29 Mar 2024)
on **three** reported tickers, against only buy-and-hold and four textbook
technical rules. There is **no LLM single-agent baseline**, no transaction
costs, and the authors themselves flag the Sharpe as implausible.

### Cited Findings
- Paper: "TradingAgents: Multi-Agents LLM Financial Trading Framework," Yijia Xiao, Edward Sun, Di Luo, Wei Wang; first submitted 28 Dec 2024, latest v7 3 Jun 2025; filed q-fin.TR; **presented at the AAAI 2025 "Multi-Agent AI in the Real World" workshop** (i.e. workshop, not a refereed main track) — **T2** — [arXiv:2412.20138](https://arxiv.org/abs/2412.20138)
- Architecture: LLM agents in trading-firm roles — fundamental, sentiment, technical analysts, bull/bear debate, traders with varied risk profiles; code at `TauricResearch/TradingAgents` — **T2** — [arXiv:2412.20138](https://arxiv.org/abs/2412.20138)
- Backtest period: "from January 1st to March 29th, 2024" — roughly **three months** — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- Asset-count discrepancy: the simulation setup names **five** stocks ("Apple, Nvidia, Microsoft, Meta, and Google"), but **Table 1 reports only three — AAPL, GOOGL, AMZN** (AMZN is not in the named five). The paper does not explain the discrepancy — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- Models used: "quick-thinking" `gpt-4o-mini` and `gpt-4o`; "deep-thinking" `o1-preview`. **No knowledge cutoffs are stated anywhere in the paper** — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- Reported results, Table 1, as **CR% / Sharpe / MaxDD%** — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7):

  | Method | AAPL | GOOGL | AMZN |
  |---|---|---|---|
  | **TradingAgents** | 26.62 / **8.21** / 0.91 | 24.36 / **6.39** / 1.69 | 23.21 / **5.60** / 2.11 |
  | Buy & Hold | −5.23 / −1.29 / 11.90 | 7.78 / 1.35 / 13.04 | 17.1 / 3.53 / 3.80 |
  | MACD | −1.49 / −0.81 / 4.53 | 6.20 / 2.31 / 1.22 | not reported |
  | KDJ & RSI | 2.05 / 1.64 / 1.09 | 0.4 / 0.02 / 1.58 | −0.77 / −2.25 / 1.08 |
  | ZMR | 0.57 / 0.17 / 0.86 | (garbled in extraction) | −0.77 / −2.45 / 0.82 |
  | SMA | −3.2 / −1.72 / 3.67 | 6.23 / 2.12 / 2.34 | 11.01 / 2.22 / 3.97 |

- Baselines are **only** buy-and-hold + four deterministic technical rules (MACD, KDJ&RSI, ZMR, SMA). **The experiments contain no LLM single-agent baseline**; FinMem and FinAgent appear only in related work, never as compared systems — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- The authors concede the Sharpe is out of range: "The highest Sharpe Ratio exceeds our expected empirical range," attributed to "few pullbacks in TradingAgents during that period" — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- **Transaction costs are not discussed at all** in the paper — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)

### Inferences
- A Sharpe of 8.21 over a 63-trading-day window with a sub-1% max drawdown is not a performance claim a practitioner should read as alpha; it is a small-sample artifact. The authors' own hedge is the strongest evidence of that.
- The 5-named-vs-3-reported ticker gap is the signature of selective reporting. With three tickers, one quarter, and no multiplicity adjustment, the effective number of independent observations is close to one market regime (Q1 2024 was a strong tech rally).
- Because no single-agent LLM baseline is run, **the paper provides zero evidence that the multi-agent/debate structure contributes anything** over one LLM call. Any "council earns its cost" claim cannot be supported from this paper even if its numbers were taken at face value.

### Gaps
- Exact ZMR/GOOGL figures could not be read (table garbled in HTML extraction).
- Semantic Scholar's citation-count API returned HTTP 429, so I could not state a verified citation count for 2412.20138.

---

## Q2. CRITICAL — does the backtest overlap LLM training data? Lookahead / memorization

### Takeaway
TradingAgents makes a bare assertion of no look-ahead ("Agents make decisions
based solely on data available up to each trading day") and **never discusses
memorization or train-test contamination at all**. The wider literature has
since made this *the* central critique of LLM trading results, and the
leakage-controlled re-tests are damning: FinMem's reported Sharpe of 2.017 on
NFLX becomes **−0.478**, and a look-ahead-free benchmark finds **no
statistically significant alpha from any LLM trading agent**.

### Cited Findings
- TradingAgents' only statement on the issue: "Agents make decisions based solely on data available up to each trading day," "ensuring no future data is used." No validation procedure is described. **Memorization / train-test contamination is not discussed** — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- Independent critique names TradingAgents directly: "The Alpha Illusion" (Ye, Han, Hu, Bu, Chen, Wen, Mandic, Sun, Yinghui, Xu; 16 May 2026) classifies TradingAgents as a system reporting short-window positive returns while **lacking P1 (temporal cutoff disclosure), P5 (friction cleansing) and P6 (multi-agent disaggregation)** — **T2** — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1)
- **Independent reproduction of TradingAgents** (same paper): over one year and five tickers, portfolio Sharpe falls from **≈0.43 gross to ≈0.22 net**; terminal portfolio ≈$106.4K gross / **$102.3K net vs ≈$104.8K for buy-and-hold** — i.e. net of frictions it **underperforms buy-and-hold**. Per-ticker, TSLA goes from ≈−2.0% gross to **≈−10.2% net** — **T2** — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1)
- Same paper: across five representative LLM-trading frameworks × eight standard cost components, **35 of 40 cells are unmodeled** — **T2** — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1)
- FINSABER (Weixian Waylon Li, Hyeonjun Kim, Mihai Cucuringu, Tiejun Ma), "Can LLM-based Financial Investing Strategies Outperform the Market in Long Run?" — **KDD 2026 Datasets & Benchmarks Track (Oral)**, DOI 10.1145/3770854.3785702; v1 May 2025, v6 Jun 2026. **This is the strongest-tier (T1, refereed track) negative result I found.** Two decades, 100+ symbols. Earlier positive results were "inflated by survivorship and data-snooping biases"; LLM advantages "deteriorate significantly" under broader cross-sections and longer periods; strategies are "overly conservative in bull markets" and "overly aggressive in bear markets" — **T1** — [arXiv:2505.07078](https://arxiv.org/abs/2505.07078)
- FINSABER specific reversals: FinMem's NFLX Sharpe moves from a reported **2.017 to −0.478**. Regime-average Sharpe: FinMem ≈ **−0.19 (bull) / −0.10 (sideways) / −0.97 (bear)** vs Buy-and-Hold **0.61 / 0.48 / −0.28**; FinAgent ≈ **0.12 / 0.19 / −0.38**. "Neither LLM agent generates statistically significant alpha, with all measured p-values exceeding 0.34" — **T1 (preprint of the refereed version)** — [arXiv:2505.07078](https://arxiv.org/html/2505.07078v5)
- "LLM Trading Agents Earn Beta, Not Alpha: A Look-Ahead-Free Benchmark" (Jackson Wang, 14 Nov 2026), benchmark `rta-bench-1`: headlines released only after publication minute, every run checked for look-ahead; 91 runs, six models, four vendors, three US regimes (rally, bear, crash). Findings: **no alpha was significant**; market/style exposure accounts for a **median 78%** of return; decisions **no better than random same-sector stocks**; agents bought the most-positive-news stocks but **earned as much in ablations with headlines removed**; two runs of the same model differing only in random seed ended **5.2 points apart on average** — **T2** — [arXiv:2611.19530](https://arxiv.org/abs/2611.19530)
- "The Only Edge Was Memorized in Training: LLM Trading Agents Around Earnings and Bad News" (Jackson Wang, 17 Nov 2026): 598 pre-earnings events, 409 post-bad-news events, large US stocks, inputs cut off at the decision close; staged multi-step agents vs single LLM calls, simple rules, and logistic regression; five models, four vendors; each decision run with and without the company name. **No agent beat the simple bets.** Pre-earnings, agents mostly bought and earned roughly what buying before every announcement earned. A Gemini-based agent labeled almost every bad-news drop an "overreaction." **Given only ticker and dates, a GPT-based model predicted announcement direction correctly 59.2% of the time before its training cutoff vs 53.3% after it** — a direct measurement of memorized edge — **T2** — [arXiv:2611.22177](https://arxiv.org/abs/2611.22177)
- "Profit Mirage: Revisiting Information Leakage in LLM-based Financial Agents" (Xiangyu Li, Yawen Zeng, Xiaofen Xing, Jin Xu, Xiangmin Xu; 9 Oct 2025): back-tested returns "fall apart after the model's knowledge window ends"; releases FinLake-Bench, a leakage-robust benchmark. Secondary reporting of its results: **FinMem shows the most severe degradation**, indicating strong reliance on memorized historical patterns; FinAgent and QuantAgent are slightly more resilient, "likely due to their use of external tools" — **T2** — [arXiv:2510.07920](https://arxiv.org/abs/2510.07920)
- Look-Ahead-Bench (Mostapha Benhenda, LAGA; 20 Jan 2026): a standardized benchmark of look-ahead bias in point-in-time LLMs for finance; measures "performance decay across temporally distinct market regimes"; finds **standard LLMs (Llama 3.1 8B/70B, DeepSeek 3.2) show significant look-ahead bias as measured by alpha decay**, while purpose-built point-in-time models (Pitinf-Small/Medium/Large) generalize better with scale — **T2** — [arXiv:2601.13770](https://arxiv.org/abs/2601.13770)
- Secondary commentary on Look-Ahead-Bench: reports in-sample alpha looked much larger than out-of-sample alpha, and argues larger models may memorize more — **T3, explicitly secondary opinion** — [hedgefundalpha.com](https://hedgefundalpha.com/education/your-llms-alpha-might-be-mere-memorization/)
- Agent-layer leakage is a distinct problem: one critique argues the agentic layer adds its own leakage routes (LLM-as-judge, agent-to-agent interaction), so a workflow can use properly backtested quant components and still be contaminated — **T2** — [arXiv:2604.02279](https://arxiv.org/pdf/2604.02279)
- Proposed remedies in the literature: FinCosmos (arXiv:2611.07464) trains only on pre-date data or dampens memorized outcomes, and **verifies each agent's data and backtest with programs rather than LLM auditors, failing runs that violate point-in-time correctness** — **T2** — [arXiv:2611.07464](https://arxiv.org/pdf/2611.07464). A separate line anonymizes asset identities and dates so models trade "blindfolded" — **T2** — [arXiv:2605.19337](https://arxiv.org/pdf/2605.19337)

### Inferences
- **Nuance that cuts in TradingAgents' favor, and which critics tend to flatten:** the test window is Q1 2024, while the models used (`gpt-4o`, `gpt-4o-mini`, `o1-preview`) are generally understood to have knowledge cutoffs in late 2023. If so, the *price path* of Q1 2024 is post-cutoff for those models, and crude memorization of the test window is less likely than the generic critique implies. **I could not source the cutoff dates from the paper (it states none) or from a primary vendor page in this research pass — treat this as unverified.** The critique that stands regardless is that the paper **does not disclose or reason about cutoffs at all** (the Alpha Illusion paper's P1 failure), so a reader cannot distinguish the two cases, and v7 of the paper (Jun 2025) may have been run on later model snapshots than v1.
- The ticker-name test in arXiv:2611.22177 (59.2% pre-cutoff vs 53.3% post-cutoff directional accuracy from ticker + dates alone) is the cleanest available estimate of the magnitude of the memorization channel: roughly **6 percentage points of spurious hit rate**, which is more than enough to manufacture an impressive 3-month backtest.
- The headline-ablation result in rta-bench-1 (agents earn the same with headlines removed) is the most decision-relevant finding for a council architecture: it implies the agents' *stated* reasoning over news was not the mechanism producing returns — the returns were factor exposure. A debate transcript that reads convincingly is not evidence that the debate drove the P&L.

### Gaps
- I could not retrieve the full text of Profit Mirage, rta-bench-1, or 2611.22177 (only abstracts), so per-agent degradation percentages and absolute return/Sharpe figures for those studies are unavailable.
- No study I found re-runs TradingAgents specifically under a *strict* point-in-time, post-cutoff protocol with a single-agent ablation. The Alpha Illusion reproduction is the closest (1 year, 5 tickers, gross vs net) but does not isolate the debate layer.

---

## Q3. Cost per decision cycle, and whether any paper nets it out

### Takeaway
TradingAgents discloses **~11 LLM calls + 20+ tool calls per prediction** but
no dollar figure, and nets out nothing. Only one paper I found ("Alpha
Illusion") includes token cost in a net-return calculation at all — and when it
does, TradingAgents' Sharpe halves (0.43 → 0.22) and it falls behind
buy-and-hold. The general multi-agent literature puts debate at ~3.1× the
tokens of a single-agent approach for *lower* accuracy.

### Cited Findings
- TradingAgents footnote 1: "**11 LLM calls & 20+ tool calls/prediction**"; the system runs "relying only on API credits"; future work aims "to enable longer backtesting under limited budgets." **No dollar cost is given, and cost is not deducted from returns** — **T2** — [arXiv:2412.20138v7 (HTML)](https://arxiv.org/html/2412.20138v7)
- "Alpha Illusion" argues the net-return identity for multi-agent LLM systems "must additionally include token costs and inference latency," and in its own reproduction includes token cost in the net figure (amortized at portfolio level; per-asset tables report only commission separately). Result: TradingAgents **Sharpe 0.43 gross → 0.22 net; $106.4K gross → $102.3K net vs $104.8K buy-and-hold** — **T2** — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1)
- Pre-registered audit of 91 LLM trading papers (Henry Zhang, 13 Nov 2026): of the 75 papers that include a trading test, **51% deduct no trading costs** and only **9% model costs from data** — **T2** — [arXiv:2611.18934](https://arxiv.org/abs/2611.18934)
- General multi-agent cost evidence: unguided homogeneous debate consumed **≈3.1× the tokens of isolated self-correction, for lower accuracy** — **T2 preprint with an ACM DL version** — [arXiv:2605.00914](https://arxiv.org/html/2605.00914); [ACM DL 10.1145/3786335.3813137](https://dl.acm.org/doi/10.1145/3786335.3813137)
- Sycophancy study: gains from debate are "often modest relative to the added compute" — **T2** — [arXiv:2509.23055](https://arxiv.org/pdf/2509.23055)

### Inferences
- 11 LLM calls per decision is the unit of cost to plan around for a TradingAgents-style council. At that call count the cost scales linearly with universe size × rebalance frequency, which is precisely why TradingAgents could only afford a 3-month, 3-ticker test — the short window is a *consequence* of the architecture's cost, and the short window is also the main reason the result is uninformative. The cost and the weak evidence are causally linked, not independent problems.
- No paper reports a net-return delta attributable specifically to the debate layer. The reporting standard that would answer the architect's question (single-agent ablation + net-return delta) has been *proposed* but not, to my knowledge, *executed* by anyone.

### Gaps
- No published per-decision dollar figure for any multi-agent trading framework. I found none; the Alpha Illusion paper amortizes token cost without disclosing the rate or total.

---

## Q4. Other LLM trading agent work: claimed result and main methodological weakness

### Takeaway
The positive-result canon (FinMem, FinAgent, QuantAgent/QuantAgents,
HedgeAgents, TradingAgents) is uniformly T2, short-window, few-ticker, and
cost-free; the two systems that have been independently re-tested (FinMem,
FinAgent) both failed. A pre-registered audit of 91 papers found only **five**
papers in the entire corpus that combine deducted costs, a leakage control,
and a reported trial count.

### Cited Findings
- **FinMem** (arXiv:2311.13743) — claimed: Sharpe ratios beating baselines, "exceeding 2.0" for higher memory-depth settings (K = 5, 10) — **T2** — [arXiv:2311.13743](https://arxiv.org/pdf/2311.13743). Weakness: single-stock, short-window; **independently reversed** by FINSABER (NFLX Sharpe 2.017 → −0.478; regime Sharpes all negative; p > 0.34) — **T1** — [arXiv:2505.07078](https://arxiv.org/html/2505.07078v5); and found to show "the most severe degradation" under leakage control — **T2** — [arXiv:2510.07920](https://arxiv.org/abs/2510.07920)
- **FinAgent** (multimodal foundation agent for financial trading, **KDD'24** — the highest-tier venue among the positive results) — claimed: strong results vs baselines; the paper itself notes **FinMem "falls short on the AMZN dataset, where its ARR% is 40%, underperforming the market's Buy & Hold at 42%"** — **T1 (KDD'24)** — [FinAgent, KDD24](https://personal.ntu.edu.sg/boan/papers/KDD24_FinAgent.pdf). Weakness: under FINSABER's broader re-test its regime Sharpes are **0.12 / 0.19 / −0.38**, still below buy-and-hold (0.61 / 0.48 / −0.28) — **T1** — [arXiv:2505.07078](https://arxiv.org/html/2505.07078v5)
- **QuantAgents** (arXiv:2510.04643, multi-agent financial system via simulated trading) and **HedgeAgents** (arXiv:2502.13165, balanced-aware multi-agent trading system) — exist as further multi-agent claims; I did not retrieve their numbers — **T2** — [arXiv:2510.04643](https://arxiv.org/pdf/2510.04643); [arXiv:2502.13165](https://arxiv.org/pdf/2502.13165)
- **LiveTradeBench** (Haofei Yu, Fenghai Li, Jiaxuan You; 5 Nov 2025): a *live* streaming environment (US stocks + Polymarket) intended to eliminate "dependence on offline backtesting and preventing information leakage"; **21 LLMs over 50 live days**. Findings: "high LMArena scores do not imply superior trading outcomes"; models show distinct portfolio styles reflecting risk appetite; "some LLMs effectively leverage live signals to adapt decisions." The abstract gives **no per-model returns and no buy-and-hold/index comparison**, and does not state that LLM agents beat simple baselines — **T2** — [arXiv:2511.03628](https://arxiv.org/abs/2511.03628)
- **Corpus-level audit** (Henry Zhang, 13 Nov 2026), 91 pre-registered audited LLM trading papers, 75 with a trading test — **T2** — [arXiv:2611.18934](https://arxiv.org/abs/2611.18934):
  - **Median test window: 12 months; ~25% are 6 months or shorter.**
  - **51% deduct no trading costs**; 9% model costs from data.
  - Among the 51 papers whose test window is not known to fall after the model's training cutoff, **98% do not test after the cutoff, do not evaluate live, and do not use a chronologically consistent model.**
  - **9% report a multiplicity-adjusted result.**
  - **Only five papers combine deducted costs, a leakage control, and a reported trial count.**
  - Of five pre-registered directional hypotheses, two passed (short windows, uncontrolled look-ahead) and three failed; among the 13 papers stating a headline Sharpe in abstract/conclusion, the predicted links between Sharpe and window length, and Sharpe and costs, were **not detectable**.
- StockAgent: **I found no reliable source for it in this pass** — the targeted search returned no results for it.

### Inferences
- The cross-citation structure matters: FinAgent (KDD'24) and FINSABER (KDD 2026) are the only two systems/evaluations in this space at a refereed main/benchmark track, and the later, stronger-protocol one is the negative result. The field's methodological quality is improving and the effect sizes are shrinking toward zero — the classic signature of a spurious finding.
- The audit's "98% of ambiguous-cutoff papers do no post-cutoff, live, or chronologically-consistent test" is the single most useful number in this review: it means the prior on *any* given LLM-trading result being contaminated should be very high, independent of how the paper reads.

### Gaps
- No numbers retrieved for QuantAgents, HedgeAgents, or FinGPT-based trading strategies specifically.
- LiveTradeBench's actual returns vs baselines were not in the abstract; this is the paper most worth reading in full, since it is the only genuinely forward-looking (non-backtest) evaluation I found.

---

## Q5. Published negative results and critical reviews

### Takeaway
Yes — and by 2026 they substantially outweigh the positive results in
methodological quality. There are at least five independent negative or
critical works: FINSABER (KDD 2026), "Alpha Illusion" (reproduction),
rta-bench-1 ("Earn Beta, Not Alpha"), the earnings/bad-news memorization study,
and a pre-registered audit of 91 papers.

### Cited Findings
- **FINSABER / KDD 2026 (T1, refereed benchmarks track):** 2 decades, 100+ symbols; LLM advantages "deteriorate significantly"; "neither LLM agent generates statistically significant alpha, with all measured p-values exceeding 0.34" — [arXiv:2505.07078](https://arxiv.org/html/2505.07078v5)
- **"The Alpha Illusion" (T2, 16 May 2026):** reported alpha from end-to-end LLM trading agents "should be treated as backtest or prototype evidence, not deployment evidence"; current evidence "cannot separate real predictive ability from temporal contamination, unmodeled frictions, short-window noise, and parametric priors." Recommends LLMs be used as **"auditable upstream information interfaces, with independent modules handling calibration, risk, and execution"** — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1)
- **rta-bench-1 (T2, 14 Nov 2026):** no significant alpha; median 78% of return from factor exposure; decisions no better than random same-sector picks; same-model different-seed runs 5.2 points apart; a single cash rule in the prompt cut a GPT agent's stock share by **30.3 points in all six pairs** — [arXiv:2611.19530](https://arxiv.org/abs/2611.19530)
- **Earnings / bad-news study (T2, 17 Nov 2026):** staged multi-step agents did not beat single LLM calls, simple rules, or logistic regression; the only measurable edge traced to pre-cutoff memorization (59.2% vs 53.3%) — [arXiv:2611.22177](https://arxiv.org/abs/2611.22177)
- **91-paper pre-registered audit (T2, 13 Nov 2026):** see Q4 for all figures — [arXiv:2611.18934](https://arxiv.org/abs/2611.18934)
- **Profit Mirage (T2, Oct 2025):** back-tested returns "fall apart after the model's knowledge window ends" — [arXiv:2510.07920](https://arxiv.org/abs/2510.07920)
- **Practitioner commentary (T3, secondary opinion, use only as color):** "The Ghost in the Backtest: How Financial LLMs Hallucinate Artificial Alpha" — [mycroftproject.substack.com](https://mycroftproject.substack.com/p/financial-llm-backtesting-lookahead-bias); "Your LLM's Alpha Might Be Mere Memorization" — [hedgefundalpha.com](https://hedgefundalpha.com/education/your-llms-alpha-might-be-mere-memorization/); "Backtest Overfitting: Spot the Trap Before It Costs You" — [obside.com](https://obside.com/trading-ai-agents/backtest-overfitting). These restate the preprint findings in sensational terms; I verified their substantive claims against the primary arXiv sources above where possible.

### Inferences
- Every independent attempt to verify an LLM trading agent's edge under stricter protocols has found the edge absent. I found **no** case of a positive LLM-trading result surviving independent replication under post-cutoff or cost-deducted conditions. That is the cleanest statement of the state of the evidence.

### Gaps
- I did not find a *peer-reviewed journal* (as opposed to refereed conference) negative result; FINSABER's KDD Datasets & Benchmarks oral is the highest tier available.

---

## Q6. LLM numerical reasoning, confidence calibration, and run-to-run consistency

### Takeaway
All three failure modes relevant to trusting a "conviction score" are
documented: verbalized confidence is systematically overconfident and bunched
into a few high bins; identical text yields materially different numeric scores
across models (mean cross-model rank correlation **0.52**) and across runs even
at temperature 0; and in trading specifically, same-model different-seed runs
diverged by **5.2 percentage points** of terminal return.

### Cited Findings
- **Calibration:** benchmark of **15 frontier models** evaluating verbalized confidence with the Brier score finds verbalized confidence runs higher than actual accuracy — **T2** — [ConfidenceBench, arXiv:2607.20526](https://arxiv.org/pdf/2607.20526)
- RLHF-trained models show **more** verbalized overconfidence than their pre-RLHF versions, partly from a reward-model bias toward high stated confidence — **T2** — [arXiv:2410.09724](https://arxiv.org/html/2410.09724v2)
- **Saturation:** stated confidence clusters in a few high bins, making it less informative; proposed fix normalizes across self-generated distractors — **T2 preprint with an ICLR 2026 version** — [arXiv:2509.25532](https://arxiv.org/pdf/2509.25532); [ICLR 2026 proceedings](https://proceedings.iclr.cc/paper_files/paper/2026/file/c50bf8e50041545841e28c0b052f76d0-Paper-Conference.pdf)
- Mitigations exist but are training-time, not prompt-time: ConfTuner (tokenized Brier-score fine-tuning) — [arXiv:2508.18847](https://arxiv.org/pdf/2508.18847); ADVICE (answer-dependent confidence) — [arXiv:2510.10913](https://arxiv.org/html/2510.10913); mechanistic circuit intervention — [arXiv:2604.01457](https://arxiv.org/pdf/2604.01457) — all **T2**
- **Divergence of LLM numeric measures on identical finance text** (Hamid Boustanifar, Sasan Mansouri; 25 Sep 2026): seven LLMs from different providers scored S&P 500 earnings-call transcripts on 13 constructs (sentiment, management clarity, uncertainty, answer specificity, climate/political risk). **Cross-model rank correlations averaged 0.52.** Transcript-level differences shared across providers explained **only 34% of total score variation.** Model disagreement did **not** predict later analyst or market disagreement, implying the variance is model-specific noise rather than genuine disclosure ambiguity. **Model choice materially changed downstream regression results — coefficient magnitudes, signs, and significance.** Averaging across providers stabilized rankings but score *levels* still depended on ensemble composition. Conclusion: "LLM-generated variables should therefore be treated as model-contingent measurements and validated across providers." — **T2** — [arXiv:2609.31013](https://arxiv.org/pdf/2609.31013)
- **Run-to-run nondeterminism:** identical prompts yield different outputs with fixed settings — `gpt-4o-mini` gave distinct outputs roughly **a quarter** of the time, `llama3.1-8b` about **a tenth** — **T2** — [arXiv:2601.19934](https://arxiv.org/html/2601.19934v1)
- Same model assigned **different numeric ratings to identical prompts even at temperature 0 with a fixed seed**, with explicit downstream risk for automated decisions — **T2** — [arXiv:2603.04417](https://arxiv.org/pdf/2603.04417)
- Counter-evidence (scope-limited): in financial RAG over 10-K filings, temperature-0 outputs were fully identical, though with large model-dependent variability in deterministic behavior — **T2** — [arXiv:2511.07585](https://arxiv.org/pdf/2511.07585)
- **In a trading context specifically:** two runs of the same model differing only in random seed ended **5.2 percentage points apart** in terminal return — **T2** — [arXiv:2611.19530](https://arxiv.org/abs/2611.19530)
- **Financial-advice audit:** repeated client answers to a risk-tolerance question moved recommended stock allocation by **10–16 points** on average; reruns of the *same* prompt moved it by only **0.6–4.2 points** — **T2** — [arXiv:2610.23060](https://arxiv.org/pdf/2610.23060)
- Governance view: the FINOS AI Governance Framework lists non-deterministic behaviour as a named risk, citing varying risk assessments and unreliable compliance checks — **T2 (industry consortium standard, not research)** — [FINOS AIR RI-6](https://air-governance-framework.finos.org/risks/ri-6_non-deterministic-behaviour.html)
- Recommended mitigation pattern across these sources: keep final decisions in deterministic code, use repeated sampling (self-consistency) at higher cost, require human review for high-stakes actions — **T2** — [arXiv:2506.13023](https://arxiv.org/pdf/2506.13023); [arXiv:2601.15322](https://arxiv.org/html/2601.15322v3)
- Practitioner framing (**T3, secondary opinion**): keep critical financial actions in deterministic code paths — [Medium](https://medium.com/@luis.f.ortega.t/the-illusion-of-certainty-llms-arent-deterministic-81c557c0dd1f). A blog citing an average ECE above 0.377 for verbalized confidence could **not** be verified against primary research — treat as unreliable.

### Inferences
- The combination of (a) overconfidence, (b) bin saturation, and (c) cross-model rank correlation of only 0.52 on identical text means a scalar "conviction" emitted by an LLM carries very little information about probability of being right. Using it as a **multiplier on position size** converts model-specific noise directly into position-size noise — exactly the channel a Kelly-style sizer amplifies.
- The 0.6–4.2 point rerun variance in the advice audit is the *optimistic* case (a bounded recommendation); the 5.2-point terminal-return divergence in rta-bench-1 is the trading-relevant case, and it is large relative to any claimed edge.
- Averaging across providers (the one thing shown to help stability) is the opposite of what a single-provider council does; a council of same-model agents shares the model-specific component that accounts for most of the variance.

### Gaps
- I found **no** study measuring calibration of LLM-emitted *trading* conviction scores against realized outcomes (i.e. a reliability diagram for "high conviction" trades). This appears to be an open question, and it is the exact question an architect using conviction-weighted sizing would want answered.

---

## Q7. Where LLMs genuinely add value vs where they do not

### Takeaway
The only T1 peer-reviewed positive evidence is for **text-to-signal
extraction** from unstructured sources — Lopez-Lira & Tang in the *Journal of
Financial Economics* (2026) find GPT-4 news scores significantly predict
subsequent drift. The negative evidence concentrates on **decision-making**:
price prediction, timing, sizing, and portfolio allocation. Even the critics
recommend LLMs as an upstream information interface with deterministic modules
downstream.

### Cited Findings
- **Lopez-Lira & Tang, "Can ChatGPT forecast stock price movements? Return predictability and large language models," *Journal of Financial Economics*, Vol. 184 (2026), art. 104335, DOI 10.1016/j.jfineco.2026.104335** — the key T1 positive result. GPT-4 news-sentiment scores **significantly predict subsequent drift, especially for small stocks and negative news**; forecasting ability **increases with model size**; and **strategy returns decline as LLM adoption rises**, consistent with improved price efficiency — **T1** — [ScienceDirect](https://www.sciencedirect.com/science/article/abs/pii/S0304405X26001066); [RePEc listing](https://ideas.repec.org/a/eee/jfinec/v184y2026ics0304405x26001066.html); working-paper versions [SSRN 4412788](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4412788), [arXiv:2304.07619](https://arxiv.org/pdf/2304.07619)
- Earnings-call text carries signal and survives anonymization: a sentiment score from raw earnings-call text "exhibits a strong and highly significant relationship with the return," and scores from **anonymized** transcripts retain most of that relationship — important because anonymization removes the memorization channel — **T2** — [arXiv:2511.15364](https://arxiv.org/pdf/2511.15364)
- But the *extracted measure itself* is model-contingent: cross-model rank correlation 0.52, 34% shared variance, downstream regression signs can flip — **T2** — [arXiv:2609.31013](https://arxiv.org/pdf/2609.31013)
- Against price prediction / timing / allocation: no significant alpha, 78% of return from factor exposure, no better than random same-sector picks — **T2** — [arXiv:2611.19530](https://arxiv.org/abs/2611.19530); LLM agents overly conservative in bulls and overly aggressive in bears, no statistically significant alpha, p > 0.34 — **T1** — [arXiv:2505.07078](https://arxiv.org/html/2505.07078v5)
- Against event timing specifically: no agent beat "buy before every announcement" or "buy every dip" — **T2** — [arXiv:2611.22177](https://arxiv.org/abs/2611.22177)
- **The critics' own prescription:** use LLMs as "auditable upstream information interfaces, with independent modules handling calibration, risk, and execution" — **T2** — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1)
- Tool-use helps leakage-resilience: FinAgent and QuantAgent degraded less than FinMem under leakage control, "likely due to their use of external tools to augment decision-making" — **T2, as reported from** [arXiv:2510.07920](https://arxiv.org/abs/2510.07920)
- Caution on sentiment pipelines generally: a hedge-fund-perspective review notes most LLM sentiment pipelines "neither model these contextual variables nor control for source quality and market participant-specific effects," making out-of-sample performance fragile — **T2** — [arXiv:2605.05211](https://arxiv.org/pdf/2605.05211)
- Related T2 evidence that LLM *embeddings* of text carry cross-sectional predictability (supply-chain propagation of textual signals) — **T2** — [arXiv:2606.29290](https://arxiv.org/pdf/2606.29290)

### Inferences
- The asymmetry is consistent and mechanistically sensible: LLMs are good at the task they were trained for (mapping language to structured meaning) and bad at the task they were not (estimating conditional return distributions from numbers). The architectural implication is a hard boundary — LLM output should enter the pipeline as a **feature**, with thresholds, sizing, and risk computed by deterministic code that can be backtested without an LLM in the loop.
- Lopez-Lira & Tang's own finding that returns decay as LLM adoption rises is a decay-of-edge warning: even the one T1-validated use case is a crowding-sensitive signal, not a durable structural advantage.

### Gaps
- I found no T1 study isolating the incremental value of an LLM over a cheaper supervised text model (e.g. FinBERT) on the same signal-extraction task with the same universe and period. That comparison — not LLM-vs-nothing — is the one that would justify LLM token spend on the extraction layer.

---

## Q8. Does multi-agent debate improve or degrade decision quality (generally)?

### Takeaway
The general-purpose evidence is predominantly negative for *homogeneous*
debate: it fails to beat single-agent chain-of-thought or self-consistency in
most configurations, costs multiples more tokens, and actively induces
conformity that can push accuracy *below* baseline. The one factor that
reliably helps is **model heterogeneity** — different base models, not
different role prompts.

### Cited Findings
- **The key position paper:** "Stop Overvaluing Multi-Agent Debate — We Must Rethink Evaluation and Embrace Model Heterogeneity" (Hangfan Zhang, Zhiyao Cui, Jianhao Chen, Xinrun Wang, Qiaosheng Zhang, Zhen Wang, Dinghao Wu, Shuyue Hu; v1 Feb 2025, v3 Jun 2025). Design: **5 representative MAD methods × 9 benchmarks × 4 foundational models.** Findings: MAD "often fail[s] to outperform simple single-agent baselines" such as Chain-of-Thought and Self-Consistency, "even though MAD consumes significantly more inference-time computation"; **model heterogeneity is "a universal antidote" that consistently improves current MAD frameworks** — **T2** — [arXiv:2502.08788](https://arxiv.org/abs/2502.08788)
  - *Note on a commonly repeated statistic:* "Alpha Illusion" cites this paper for the claim that **debate wins under 20% of the time** across its configurations and that adding rounds or agents does not reliably help and may hurt. **I could not verify the <20% figure in the Zhang et al. abstract itself** (the abstract is qualitative), and the Alpha Illusion page's own arithmetic for the configuration count is internally inconsistent (it states "36 configurations" while describing 4 models × 9 benchmarks). Treat the <20% number as **second-hand and unverified**; the qualitative claim is well-sourced — [arXiv:2605.16895](https://arxiv.org/html/2605.16895v1) citing [arXiv:2502.08788](https://arxiv.org/abs/2502.08788)
- **Conformity actively harms:** a 2026 study of three open-weight models found unguided debate produced artificial conformity that **pushed accuracy below baselines while team consensus rose to 90.1%**, at **≈3.1× the tokens of isolated self-correction** — i.e. agreement went up while correctness went down — **T2 with ACM DL version** — [arXiv:2605.00914](https://arxiv.org/html/2605.00914); [ACM DL](https://dl.acm.org/doi/10.1145/3786335.3813137)
- **Theoretical ceiling:** under a Dirichlet-Categorical belief model, debate forms a **martingale**, so expected correctness stays flat across rounds; MAD cannot beat majority vote in expectation — **T2** — [arXiv:2508.17536](https://arxiv.org/pdf/2508.17536)
- **Herding with identical inputs:** with identical inputs, debate collapses into herding and leaves multi-agent systems little better than one agent; designed **information asymmetry** is what makes deliberation useful — **T2** — [arXiv:2607.01661](https://arxiv.org/html/2607.01661v1)
- Accuracy can **fall** over debate rounds as agents shift from correct to incorrect answers under peer pressure (Wynn et al. 2025, as cited) — **T2, second-hand citation** — [arXiv:2605.00914](https://arxiv.org/html/2605.00914)
- Weak models corrected only **3.6%** of stance biases during debate (citing Wu et al.) — **T2, second-hand citation** — [arXiv:2606.29270](https://arxiv.org/pdf/2606.29270)
- **Sycophancy:** sycophantic behavior limits multi-agent system performance; debate gains are "often modest relative to the added compute" — **T2** — [arXiv:2509.23055](https://arxiv.org/pdf/2509.23055)
- Blind conformity persists in debate and judging individual reasoning without ground truth is hard; regulating debate relationships is proposed as a mitigation — **T2** — [arXiv:2608.03648](https://arxiv.org/pdf/2608.03648)
- Trading-specific debate work exists but does not settle the question: a debate-based explainable-trading paper reports an ablation where a collapse-detection intervention fired in **97% of debates but produced no measurable effect** — this tests the intervention, not debate itself — **T2** — [arXiv:2609.29701](https://arxiv.org/pdf/2609.29701)

### Inferences
- A bull/bear "council" of the same base model with different role prompts is the exact configuration the literature finds worst: homogeneous agents, identical inputs, unguided debate. The documented outcome is high consensus, higher token cost, and no accuracy gain — a system that *looks* more deliberative while being no more correct, which in a trading context means overconfidence is the primary thing the architecture adds.
- The two interventions with support — **model heterogeneity** and **information asymmetry** — are both cheap to adopt and translate directly: give each agent a *different base model* and a *different, non-overlapping data slice*, rather than a different persona over the same context. If a council layer is kept, this is the version the evidence supports.
- The martingale result gives a clean theoretical prior: absent new information entering between rounds, extra debate rounds are pure cost.

### Gaps
- **No study measures net trading return with vs without the debate layer under realistic costs.** This is the single most load-bearing missing experiment for the architect's decision. The "Alpha Illusion" paper explicitly proposes it as a reporting requirement (single-agent ablation + net-return delta, plus role similarity, disagreement rate, debate-round cost, coordination latency) but does not run it on a council architecture.
- I could not verify the frequently-cited "<20% of configurations" MAD win-rate figure against its primary source.

---

## Cross-cutting note on "reported" vs "independently verified"

- **Reported in the original paper, never independently verified:** TradingAgents' 26.6% CR / 8.21 Sharpe; FinMem's Sharpe > 2.0; QuantAgents' and HedgeAgents' claims.
- **Independently re-tested and reversed:** FinMem (FINSABER, KDD 2026 — Sharpe 2.017 → −0.478; Profit Mirage — most severe leakage degradation); FinAgent (FINSABER — below buy-and-hold in all three regimes); TradingAgents (Alpha Illusion reproduction — Sharpe 0.43 gross → 0.22 net, net terminal value below buy-and-hold).
- **Independently established negative findings under look-ahead-free protocols:** no significant alpha from any LLM trading agent; 78% of return explained by factor exposure; performance indistinguishable from random same-sector selection; the only measurable edge traceable to pre-training-cutoff memorization.
