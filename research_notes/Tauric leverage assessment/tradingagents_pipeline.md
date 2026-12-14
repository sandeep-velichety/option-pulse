# TradingAgents — actual pipeline design (arXiv 2412.20138)

Research note for the Tauric leverage assessment. Question answered here: **what is the
design**, so we can decide which sub-patterns are worth borrowing. Whether it works is
settled elsewhere and is not re-derived.

## Sources and how they were read

| Source | Status |
|---|---|
| `arxiv.org/pdf/2412.20138` (v7, Jun 2025) | **Retrieved.** 38 pages, text extracted with pypdf. Primary source for all quotes below. |
| `arxiv.org/html/2412.20138v7` (LaTeXML render) | **Retrieved.** Used for clean section boundaries. Body text matches the PDF. |
| `arxiv.org/html/2412.20138v6` | Retrieved, spot-checked for a wording difference (see §B1). |
| `TauricResearch/TradingAgents` git history | **Retrieved** via GitHub API: tags, releases, branches, trees, raw blobs at `cc97cb6d5d` (v0.1.0) and `c4544913a1` (v0.7.1). |
| Papers With Code / Semantic Scholar | Not needed; the authoritative artifacts above were all reachable. One web search was run for a separate reference implementation — see §C4. Its summary conflated the repo README with the paper and is **not** relied on. |

Everything labelled as a quote below is verbatim from the paper body unless explicitly
marked `[README]` or `[CODE]`. Nothing in this note is reconstructed from a secondary
summary.

The paper has **no Limitations section**. Its section list is: 1 Introduction, 2 Related
Work, 3 Role Specialization, 4 Agent Workflow, 5 Experiments, 6 Results and Analysis
(6.2 Discussion), 7 Conclusion, 8 Supplementary Materials. §D below quotes the nearest
equivalents in full.

---

## A. The exact pipeline

### A1. Roles

The paper names **seven roles** in §3 and **five stages** in Figure 1. The two lists do
not agree with each other, and neither fully agrees with the code.

> "Inspired by this organizational structure, TradingAgents defines seven distinct agent
> roles within a simulated trading firm: Fundamentals Analyst, Sentiment Analyst, News
> Analyst, Technical Analyst, Researcher, Trader, and Risk Manager." (§3)

Figure 1 caption (the paper's own summary of the pipeline):

> "TradingAgents Overall Framework Organization. I. Analysts Team: Four analysts
> concurrently gather relevant market information. II. Research Team: The team discusses
> and evaluates the collected data. III. Trader: Based on the researchers' analysis, the
> trader makes the trading decision. IV. Risk Management Team: Risk guardians assess the
> decision against current market conditions to mitigate risks. V. Fund Manager: The fund
> manager approves and executes the trade."

Counting the actual distinct agents the workflow instantiates (§4.2 + appendix 8.4 +
code), there are **twelve**, not seven: 4 analysts, 2 researchers (bull/bear), 1 research
manager / debate facilitator, 1 trader, 3 risk debaters (risky/neutral/safe), 1 risk judge
— plus, outside the graph, a reflector and a signal extractor.

### A2. Sequence — paper vs. implementation

The paper claims the analysts run **concurrently** (Figure 1, "Four analysts concurrently
gather relevant market information").

**The reference implementation runs them in series.** `graph/setup.py` at v0.1.0 wires
analyst *i* to analyst *i+1* with a plain edge:

```python
if i < len(selected_analysts) - 1:
    next_analyst = f"{selected_analysts[i+1].capitalize()} Analyst"
    workflow.add_edge(current_clear, next_analyst)
else:
    workflow.add_edge(current_clear, "Bull Researcher")
```

`START → Market Analyst → Social Analyst → News Analyst → Fundamentals Analyst → Bull
Researcher`. There is no fan-out and no join anywhere in the graph. **Everything in
TradingAgents is strictly sequential.** This is the single largest paper/code discrepancy
and it matters for us: the "concurrency" that makes the 11-LLM-call budget sound
affordable does not exist — it is 11 calls of wall-clock latency in a chain.

Actual order, as compiled by LangGraph `[CODE]`:

```
START
 → Market Analyst       ⇄ tools_market        → Msg Clear Market
 → Social Analyst       ⇄ tools_social        → Msg Clear Social
 → News Analyst         ⇄ tools_news          → Msg Clear News
 → Fundamentals Analyst ⇄ tools_fundamentals  → Msg Clear Fundamentals
 → Bull Researcher ⇄ Bear Researcher          (counter-terminated)
 → Research Manager          (writes investment_plan)
 → Trader                    (writes trader_investment_plan)
 → Risky Analyst → Safe Analyst → Neutral Analyst   (counter-terminated)
 → Risk Judge                (writes final_trade_decision)
 → END
```

Each analyst's tool loop is a ReAct cycle (`should_continue_*` returns `tools_<x>` while
the last message has tool calls). On exit, a `Msg Clear <X>` node **wipes the entire
message channel**:

```python
def delete_messages(state):
    """To prevent message history from overflowing, regularly clear message history
    after a stage of the pipeline is done"""
    return {"messages": [RemoveMessage(id=m.id) for m in messages]}
```

So the analysts are serial in *execution* but isolated in *context* — each starts with an
empty buffer. This is the cleanest borrowable idea in the whole design (see §B2).

### A3. What each stage consumes and emits

| Stage | Consumes | Emits (state key) | Format |
|---|---|---|---|
| Market analyst | its own tools only (prices, indicators) | `market_report` | free prose + a trailing Markdown table |
| Social analyst | its own tools only (Reddit/sentiment) | `sentiment_report` | same |
| News analyst | its own tools only (news feeds) | `news_report` | same |
| Fundamentals analyst | its own tools only (filings, insider) | `fundamentals_report` | same |
| Bull / Bear researcher | **all four reports** + debate history + last opponent turn + retrieved memory | appends to `investment_debate_state.history`, increments `count` | prose, prefixed `"Bull Analyst: "` / `"Bear Analyst: "` |
| Research Manager (facilitator) | debate history + all four reports + memory | `judge_decision`, `investment_plan` | prose; prompt asks for Recommendation / Rationale / Strategic Actions, explicitly "without special formatting" |
| Trader | `investment_plan` + all four reports + memory | `trader_investment_plan` | prose ending `FINAL TRANSACTION PROPOSAL: **BUY/HOLD/SELL**` |
| Risky / Safe / Neutral debaters | trader plan + reports + debate history | appends to `risk_debate_state` | prose |
| Risk Judge | risk debate history + reports + trader plan + memory | `final_trade_decision` | prose containing Buy/Sell/Hold |
| Signal processor (outside graph) | `final_trade_decision` | one token | `BUY` \| `SELL` \| `HOLD` |

Note the state is a flat dict of prose blobs. The paper's "structured communication
protocol" (§4.1) means *named slots holding prose*, not typed/validated output. There is
no JSON schema, no function-calling for the decision, no enum. The discrete signal is
recovered at the very end by **a second LLM call that re-reads the prose** `[CODE]`:

```python
"You are an efficient assistant designed to analyze paragraphs or financial reports
 provided by a group of analysts. Your task is to extract the investment decision:
 SELL, BUY, or HOLD. Provide only the extracted decision ..."
```

That is a parser implemented as an LLM. It is the only thing standing between prose and
the signal, it has no fallback, and nothing validates that the returned token is one of
the three.

### A4. Bull vs. Bear debate

**Paper:**

> "They engage in natural language dialogue for n rounds, as determined by the debate
> facilitator agent. At the conclusion, the facilitator reviews the debate history,
> selects the prevailing perspective, and records it as a structured entry in the
> communication protocol." (§4.2, III)

**Code** — `n` is not determined by any agent. It is a hard counter, and the default is
**one round**:

```python
def should_continue_debate(self, state) -> str:
    if state["investment_debate_state"]["count"] >= 2 * self.max_debate_rounds:
        return "Research Manager"
    if state["investment_debate_state"]["current_response"].startswith("Bull"):
        return "Bear Researcher"
    return "Bull Researcher"
```

with `max_debate_rounds = 1` in `default_config.py`. `2 × 1 = 2` turns total: **one bull
turn, one bear turn, then the judge.** The inline comment says "3 rounds of back-and-forth
between 2 agents", which contradicts the arithmetic directly above it.

Worse, at v0.1.0 the config key is dead: `trading_graph.py` does
`self.conditional_logic = ConditionalLogic()` with no arguments, so
`config["max_debate_rounds"]` is never read and the count is pinned at 1 regardless of
what you set. (Fixed by v0.7.1, where the key is plumbed through — default still 1.)

- **Rounds:** 1 by default (one turn each).
- **Terminator:** an integer counter, not an agent.
- **Adjudicator:** Research Manager — an LLM, given the debate transcript, all four
  reports, and its own retrieved memory. Prompt: *"your role is to critically evaluate
  this round of debate and make a definitive decision: align with the bear analyst, the
  bull analyst, or choose Hold only if it is strongly justified"* and *"Avoid defaulting
  to Hold simply because both sides have valid points."*
- **Output:** prose. Written to both `judge_decision` and `investment_plan`.

So the headline "multi-round adversarial debate" is, as shipped, a single bull paragraph
and a single bear paragraph summarised by a third model. There is no iteration to
convergence and no stopping criterion tied to content.

### A5. Risk management team — what it checks, and whether it can veto

**What it checks:** nothing measurable. The paper lists what the team is *responsible
for*:

> "Assessing factors such as market volatility, liquidity, and counterparty risks.
> Implementing risk mitigation strategies, such as setting stop-loss orders or
> diversifying holdings. Providing feedback to Trader Agents on risk exposures and
> suggesting adjustments to trading strategies. Ensuring that the overall portfolio aligns
> with the firm's risk tolerance and investment objectives." (§3.4)

None of this is implemented as a check. The three debaters are three prompts — risk-
seeking, neutral, conservative — reading the same reports and arguing in prose. There is
no portfolio state, no exposure number, no volatility threshold, no stop-loss field, no
position limit, no constraint of any kind that the code evaluates. In the paper's own
appendix trace the "mitigation" is a sentence: *"A more balanced approach would involve
setting stop-loss orders or considering options strategies"* — advice in prose that
nothing downstream consumes.

**Rounds:** `count >= 3 * max_risk_discuss_rounds`, default 1 → three turns, one each,
fixed order Risky → Safe → Neutral.

**Can it veto? No — it does something strictly worse. It overwrites.**

The Risk Judge does not accept or reject the trader's call. It re-decides from scratch and
its own answer becomes the output:

```python
return {
    "risk_debate_state": new_risk_debate_state,
    "final_trade_decision": response.content,
}
```

Its prompt: *"your goal is to evaluate the debate between three risk analysts ... and
determine the best course of action for the trader. Your decision must result in a clear
recommendation: Buy, Sell, or Hold."* The trader's proposal is injected merely as
something to "**Refine**": *"Start with the trader's original plan, **{trader_plan}**, and
adjust it based on the analysts' insights."*

**The veto is an LLM, and it is not a veto — it is a fourth opinion with last-write-wins
authority.** There is no code-level guard anywhere in the pipeline. Nothing can be
rejected on a number. For our purposes this is the most important finding in the paper:
the architecture diagram shows a risk gate, and there is no gate.

There is also a **live bug** in `risk_manager.py` at v0.1.0 — the risk judge never sees
the fundamentals report, because news is assigned to it twice:

```python
market_research_report = state["market_report"]
news_report            = state["news_report"]
fundamentals_report    = state["news_report"]   # <-- should be state["fundamentals_report"]
sentiment_report       = state["sentiment_report"]
```

`fundamentals_report` then feeds `curr_situation`, which is the **memory retrieval key**,
so the final decision maker both loses the fundamentals and queries memory on a corrupted
key. This shipped in the public release the paper points at.

### A6. Trader / fund manager — what decision is emitted

A discrete signal and nothing else. No size, no price, no order.

The trader's system prompt `[CODE]`:

> "You are a trading agent analyzing market data to make investment decisions. Based on
> your analysis, provide a specific recommendation to buy, sell, or hold. End with a firm
> decision and always conclude your response with 'FINAL TRANSACTION PROPOSAL:
> **BUY/HOLD/SELL**' to confirm your recommendation."

The paper nonetheless lists among the trader's tasks: *"Deciding on the timing and size of
trades to maximize trading returns"*, *"Placing buy or sell orders in the market"*, and
*"Adjusting portfolio allocations in response to market changes"* (§3.3). None of these
exist. The words "position size", "shares to buy", "quantity", "transaction cost",
"commission" and "slippage" appear nowhere in the paper body in a methodological sense.

**The Fund Manager role has no node in the graph.** `workflow.add_edge("Risk Judge", END)`
is the last edge; the Risk Judge *is* the fund manager. The paper's Figure 1 stage V
("The fund manager approves and executes the trade") and §4.2 V ("The fund manager reviews
the discussion from the risk management team, determines the appropriate risk adjustments,
and updates the trader's decision") describe a role that was collapsed into the risk judge
in code. The appendix's own "Fund Manager" trace confirms it emits prose:

> "Based on the investment plan provided and the analysis of both bullish and bearish
> perspectives, I concur with the recommendation to **Buy** Apple (AAPL) shares."
> … "Therefore, considering the comprehensive analysis and the investment plan's emphasis
> on long-term growth and resilience, I recommend a **Buy** for Apple shares."

"I concur with" — in the paper's own showcase example, the risk/fund layer rubber-stamps.
Note also that appendix 8.4 has trace sections for the four analysts, bull, bear, the
three risk debaters and the fund manager, but **no trace for the Research Manager and none
for the Trader** — the two stages that actually produce the plan and the signal.

### A7. Memory and reflection

Five separate per-role stores are created `[CODE]`:

```python
self.bull_memory          = FinancialSituationMemory("bull_memory")
self.bear_memory          = FinancialSituationMemory("bear_memory")
self.trader_memory        = FinancialSituationMemory("trader_memory")
self.invest_judge_memory  = FinancialSituationMemory("invest_judge_memory")
self.risk_manager_memory  = FinancialSituationMemory("risk_manager_memory")
```

- **What is stored:** `(situation, lesson)` pairs. The *lesson* is the output of a
  reflection LLM call; the *situation* is the concatenation of all four analyst reports.
- **Retrieval:** `text-embedding-ada-002` over the situation string, ChromaDB cosine
  nearest-neighbour, `n_matches=2`, injected into the prompt as plain text
  (`"Reflections from similar situations and lessons learned: {past_memory_str}"`).
- **Reflection:** `Reflector.reflect_*` is given the realized `returns_losses` and asked
  to judge the decision after the fact — *"determine whether it was correct or incorrect.
  A correct decision results in an increase in returns"* — then to summarise lessons and
  *"Extract key insights from the summary into a concise sentence of no more than 1000
  tokens."*

Three structural problems, all of which we should avoid copying:

1. **Memory does not persist across runs.** `FinancialSituationMemory.__init__` calls
   `chromadb.Client(Settings(allow_reset=True))` — the **in-memory** client — and then
   `create_collection(name=name)` unconditionally (not `get_or_create`). Every process
   starts with five empty stores, and a second instantiation with the same name in one
   process would raise. Nothing is written to disk. The "memory" is per-process scratch.
2. **Reflection is never driven by anything public.** `reflect_and_remember(returns_losses)`
   is a method the caller must invoke with a realized return. At v0.1.0 there is no loop
   anywhere in the repo that calls it. The learning loop is wired but unplugged.
3. **All five stores share one retrieval key.** Bull, bear, trader, invest judge and risk
   judge all build `curr_situation` as the same four-report concatenation. Only the stored
   advice differs; the query is identical. So the per-role memories are not
   role-conditioned retrieval — they are one index partitioned by write path.

Also worth noting: the retrieval key is an embedding of ~four long prose reports. Nearest
neighbour over a blob that size is dominated by topic and register ("tech stock, mixed
signals"), not by the market state that would make a past lesson applicable. The
similarity score is computed and returned but never thresholded — the two nearest matches
are injected however far away they are.

---

## B. Heterogeneity and data partitioning — the part that matters

### B1. Different base models per agent? **No. Same family, two tiers by task cost.**

The paper's only statement on model selection is §4.3, quoted in full:

> "To meet the diverse complexity and speed demands of tasks in our framework, we
> strategically select Large Language Models (LLMs) based on their strengths.
> Quick-thinking models, such as gpt-4o-mini and gpt-4o, efficiently handle fast, low-depth
> tasks like summarization, data retrieval, and converting tabular data to text (OpenAI et
> al., 2024). In contrast, deep-thinking models like o1-preview excel in reasoning-intensive
> tasks such as decision-making, evidence-based report writing, and data analysis. These
> models leverage their architectures for multi-round reasoning, producing logically sound,
> in-depth insights (Zhong et al., 2024; Wang et al., 2024a; OpenAI, 2024). Additionally, we
> prioritize models with proven reliability and scalability to ensure optimal performance
> across various market conditions. We also employ auxiliary expert models for specialized
> tasks like sentiment analysis.
>
> Specifically, all analyst nodes rely on deep-thinking models to ensure robust analysis,
> while quick-thinking models handle data retrieval from APIs and tools for efficiency.
> Researchers and traders use deep-thinking models to generate valuable insights and support
> well-informed decisions. By aligning the choice of LLMs with the specific requirements of
> each task, our framework achieves a balance between efficiency and depth of reasoning,
> which is crucial for effective trading strategies."

Read that carefully. The axis is **task depth, not role diversity**: one "quick" model and
one "deep" model, both OpenAI, assigned by how hard the step is. Every agent in a given
tier is the *same* model with a *different system prompt*. There is no mixing of providers
or architectures, no per-role model assignment, and no claim that disagreement between
agents comes from anything but prompt wording. The one gesture at genuine heterogeneity —
*"auxiliary expert models for specialized tasks like sentiment analysis"* — is a single
clause, named no model, and has no counterpart in the code.

On the bull/bear debate specifically: **the bull and the bear are the same model.** Their
only difference is "You are a Bull Analyst advocating for..." vs. "You are a Bear
Analyst...". Two samples from one distribution, instructed to disagree.

Three further caveats:

- **The paper never states which models produced the reported results.** §4.3 is
  illustrative throughout — "such as", "like". No experiments section fixes a model. I
  checked v6 and v7: neither contains a sentence naming the models used for the backtest.
  The commonly-cited "o1-preview and gpt-4o" figure comes from the **repository README**,
  not the paper `[README, v0.1.0]`: *"We built TradingAgents with LangGraph to ensure
  flexibility and modularity. We utilize `o1-preview` and `gpt-4o` as our deep thinking and
  fast thinking LLMs for our experiments."* If you see that attributed to the paper, it is
  mis-sourced.
- **The code contradicts §4.3.** The paper says analysts, researchers and traders all use
  deep-thinking models. In `setup.py` at v0.1.0, the analysts, bull, bear and trader are
  all constructed with `self.quick_thinking_llm`; only the Research Manager and Risk Judge
  get `self.deep_thinking_llm`. The shipped default config is
  `deep_think_llm: "o4-mini"`, `quick_think_llm: "gpt-4o-mini"` — i.e. the cheap pair, both
  OpenAI mini models. This arrangement is deliberate and stable: v0.7.1's config still
  comments *"the quick tier serves the analysts, researchers, debaters and trader, the deep
  tier the managers."*
- v0.7.1 added `quick_think_provider` / `deep_think_provider`, so you *can* now point the
  two tiers at different vendors. That is still two tiers, not per-role heterogeneity, and
  it postdates the paper by well over a year.

**Verdict for our purposes: TradingAgents provides no evidence on heterogeneous models,
because it does not use them.** Whatever its results mean, they are not a data point for
the one debate-literature intervention that has support. If we want heterogeneity, we are
building it ourselves, and this paper is not prior art for it.

### B2. Different data slices per agent? **Yes at the gathering layer. No below it.** This is the one real idea.

Partitioning is asserted in §3:

> "Each agent is assigned a specific name, role, goal, and set of constraints, alongside
> predefined context, skills, and tools tailored to their function. For example, a Sentiment
> Analyst is equipped with tools like web search engines, Reddit search APIs, X/Twitter
> search tools, and sentiment score calculation algorithms, while a Technical Analyst can
> execute code, calculate technical indicators, and analyze trading patterns." (§3)

And the communication protocol is explicitly a narrowing mechanism:

> "Our model introduces a structured communication protocol to govern agent interactions. By
> clearly defining each agent's state, we ensure that each role only extracts or queries the
> necessary information, processes it, and returns a completed report. This streamlined
> approach reduces unnecessary steps, lowers the risk of message corruption, and keeps
> interactions focused and efficient, even in complex, long-horizon tasks." (§4.1)

> "These documents encapsulate the agents' insights in concise, well-organized reports that
> preserve essential content while avoiding irrelevant information. By utilizing structured
> reports, agents can query necessary details directly from the global state, eliminating
> the need for lengthy conversations that risk diluting information, extending the message
> state indefinitely, and causing data loss." (§4.2)

The per-role scopes in §3.1, verbatim:

> "**Fundamental Analyst Agents**: These agents evaluate company fundamentals by analyzing
> financial statements, earnings reports, insider transactions, and other pertinent data."
>
> "**Sentiment Analyst Agents**: These agents process large volumes of social media posts,
> sentiment scores, and insider sentiments derived from public information and social media
> activity."
>
> "**News Analyst Agents**: These agents analyze news articles, government announcements, and
> other macroeconomic indicators to assess the market's macroeconomic state, major world
> events, and significant company changes."
>
> "**Technical Analyst Agents**: These agents calculate and select relevant technical
> indicators, such as Moving Average Convergence Divergence (MACD) and Relative Strength Index
> (RSI), customized for specific assets."

**This is genuinely implemented, and it is strict.** Each analyst gets a disjoint tool list
bound to its own LLM `[CODE]`:

| Analyst | Tools bound (v0.1.0, `online_tools=False`) |
|---|---|
| Market | `get_YFin_data`, `get_stockstats_indicators_report` |
| Social | `get_reddit_stock_info` |
| News | `get_finnhub_news`, `get_reddit_news`, `get_google_news` |
| Fundamentals | `get_finnhub_company_insider_sentiment`, `get_finnhub_company_insider_transactions`, `get_simfin_balance_sheet`, `get_simfin_cashflow`, `get_simfin_income_stmt` |

No overlap. The paper's own appendix trace confirms it in practice — Market calls
`get_YFin_data` and `get_stockstats_indicators_report`; News calls `get_EODHD_news`; Social
calls `get_reddit_stock_info`; Fundamentals calls `get_finnhub_company_profile` and
`get_finnhub_company_financials_history`. Each analyst literally cannot reach the others'
data.

And the isolation is enforced by more than tool binding: the `Msg Clear <X>` node wipes the
shared message channel after each analyst, so analyst *n+1* cannot read analyst *n*'s tool
results or reasoning, only the named report slot it chooses to read. **A serial chain with
a context wipe between links is functionally equivalent to parallel isolated agents, minus
the latency win.** That is a real pattern and it is cheap to copy.

**But the partitioning stops dead at the analyst layer.** Every agent below it sees
everything. Bull, bear, research manager, trader and risk judge each build the identical
string:

```python
curr_situation = f"{market_research_report}\n\n{sentiment_report}\n\n{news_report}\n\n{fundamentals_report}"
```

and the bull/bear prompts hand over all four reports by name under "Resources available".
So the debate — the stage that is supposed to generate independent disagreement — is two
copies of one model reading one identical context, differing only in which side of it they
were told to argue. **The non-overlapping-slices intervention is applied exactly where it
cannot produce independent error (data collection) and omitted exactly where it could
(adversarial reasoning).**

### B3. Summary for the borrow/skip decision

| Intervention | Evidence in the debate literature | Does TradingAgents do it? |
|---|---|---|
| Heterogeneous base models | the stronger of the two | **No.** One vendor, two cost tiers, assigned by task depth. Bull and bear are the same model. |
| Non-overlapping data slices | the other one with support | **Partially.** Strict and well-enforced for the 4 analysts; abandoned for all 8 downstream agents, including the debate. |

Worth borrowing: per-role disjoint tool binding; the context-wipe-between-stages trick;
named state slots instead of a growing transcript. Worth skipping: the debate as
constructed (same model, same context, 1 round, counter-terminated); the risk "gate" (no
check, no veto, last-write-wins LLM); prose-with-an-LLM-parser as the decision format; the
memory design (non-persistent, unthresholded, one retrieval key for five stores).

---

## C. Git history and implementation lineage

### C1. Repository timeline

`TauricResearch/TradingAgents` — created **2024-12-28**, same day as arXiv v1. Currently
**126k stars**, default branch `main`, branches: `main`, `0.7.x`, two Dependabot branches.

Language census of the current HEAD (v1.0.2): TypeScript 2,002,789 bytes, Shell 6,755,
JavaScript 2,168. **Zero Python.**

The repo's first 18 commits (Dec 2024 – Jan 2025) are a landing page only — `index.html`,
figures, citations, with messages `TradingAgents-AI`, `Figures`, `Citations`, `Layout`,
`Results`, `Brief`, `Paper and Code links`. **No code was published with the paper.** The
first code commit is `cc97cb6d5d`, tagged **v0.1.0 on 2025-06-05**: *"chore(release): v0.1.0
– initial public release of TradingAgents"* — roughly five months after v1 of the paper,
two days after v7.

| Tag | Date | Language |
|---|---|---|
| (initial commits) | 2024-12-28 → 2024-12-31 | HTML landing page, no code |
| v0.1.0 | 2025-06-05 | **Python** |
| v0.1.1 → v0.7.1 | 2025 → 2026-10-27 | **Python** |
| v1.0.0 | 2026-11-24 | **TypeScript** (full rewrite) |
| v1.0.2 | 2026-12-04 | TypeScript |

So: **yes, the Python implementation exists in history.** It is everything from `v0.1.0`
(`cc97cb6d5d`) through `v0.7.1` (`c4544913a1`), and the `0.7.x` branch is still there. The
TypeScript rewrite landed at **v1.0.0 (`da95d501c9`, 2026-11-24)**. If you want the code
the paper describes, check out `v0.1.0` — at 213→56 files it is small enough to read in an
afternoon, and the files that matter are the ten under `tradingagents/graph/` and
`tradingagents/agents/`.

### C2. Does any version contain the paper's backtesting harness? **No.**

This is the answer to your actual question and it is clean.

- **v0.1.0 has no backtester at all.** Full file list checked: there is no `backtest`,
  `simulation`, `portfolio`, or `broker` module. `trading_graph.py` has `propagate(ticker,
  date)` which returns one decision for one day, and `_log_state` which writes the reports
  to `eval_results/<ticker>/TradingAgentsStrategy_logs/full_states_log.json`. Nothing loops
  over dates, nothing holds cash or positions, nothing computes CR/AR/SR/MDD. The Table 1
  numbers were produced by something that was never published.
- **The dataset was never published either** `[README, v0.1.0]`: *"The agents' offline tools
  rely on cached data from our **Tauric TradingDB**, a curated dataset we use for
  backtesting. We're currently in the process of refining this dataset, and we plan to
  release it soon alongside our upcoming projects. Stay tuned!"*
- **v0.7.1 added `tradingagents/backtest.py`** (236 lines) — but it is explicitly *not* the
  paper's harness, and its own docstring disclaims the thing the paper reports:

  > "One run yields one decision, so it cannot say whether the system decides well. This
  > runs the same machinery over many (ticker, date) cells and reads the aggregate. …
  > **Scope: this evaluates decision quality. It is not a portfolio simulator, and must not
  > grow one. Turning a rating into a filled order needs a quantity, a fill price and a cash
  > ledger, none of which the system has; inventing them here would put an execution model
  > behind an evaluation tool.** Cells are therefore independent, and a portfolio, when
  > given, is the same standing book for every cell rather than a position carried forward."

  Note what that concedes: *the system has no quantity, no fill price and no cash ledger.*
  Eighteen months and seven minor versions after the paper, the framework still cannot
  express a position, let alone a return series.
- **v1.0.2 removed it again.** No `backtest`, no `eval` in the TypeScript tree; only
  `src/compute/portfolio.ts`, `src/tools/portfolio.ts` and a `portfolio-review` skill spec.

**Conclusion: the harness that produced Sharpe 8.21 has never been public, in any language,
at any tag.** Your note that the current v1.0.2 "does not place trades" is right, and it
understates it — no version ever did. That also explains why the independent reproduction
had to build its own harness and landed at 0.43/0.22: there was nothing to reproduce
against.

### C3. Where the paper/code divergences are concentrated

For the record, so the assessment can cite them:

| Paper claim | Code at v0.1.0 |
|---|---|
| Figure 1: analysts work "concurrently" | strictly serial chain, no fan-out anywhere |
| §4.2: debate runs "n rounds, as determined by the debate facilitator agent" | integer counter, default 1 round; config key not even read |
| §4.3: analysts, researchers and traders use deep-thinking models | all four use `quick_thinking_llm`; only the two managers get the deep one |
| Figure 1 V: "The fund manager approves and executes the trade" | no fund-manager node; Risk Judge → END; nothing executes |
| §3.3: trader decides "timing and size of trades", "placing buy or sell orders" | emits the string `BUY`/`HOLD`/`SELL`; no size, no order, no broker |
| §3.4: risk team monitors exposure, sets stop-losses, enforces limits | three prose prompts; no exposure, no limit, no stop-loss, no veto |
| §4.1/§4.2: "structured communication protocol", "structured documents" | dict of prose blobs; decision recovered by a downstream LLM parser |

Two incidental observations on care-of-preparation, offered as datapoints rather than
argument: the risk judge's `fundamentals_report = state["news_report"]` bug (§A5) shipped in
the tagged public release; and the LaTeXML render of v7 still carries the template's
placeholder author block (Albert Einstein / Nikola Tesla / Isaac Newton / Daniela Rus, with
`ae@mit.edu` as correspondence) immediately above the real author list.

### C4. Separate repo or reference implementation? **No.**

The `TauricResearch` GitHub organisation contains exactly three repositories:

| Repo | Language | Created | Stars |
|---|---|---|---|
| `TradingAgents` | TypeScript | 2024-12-28 | 126,185 |
| `.github` | — | 2025-04-14 | 23 |
| `Trading-R1` | Python | 2025-09-15 | 826 |

There is **no `TradingAgents-Python`**, no separate reference implementation, and no
backtest repo. The paper links only `https://github.com/TauricResearch/TradingAgents`
(abstract). `Trading-R1` is a later, separate project (Sep 2025), not the paper's code.
A web search for a reproduction or harness surfaced only community forks mirroring the
README (`sidhunt/`, `ch0731/`, `hjadm/`, `ko321/TradingAgents`, two Gitee mirrors) and the
project page `tauricresearch.github.io/TradingAgents/`; none is an official or
author-endorsed reproduction. *(This paragraph's fork list is from a secondary source — a
web search summary — and is unverified; the three-repo org listing above is from the GitHub
API directly.)*

---

## D. What the paper says about its own limitations — verbatim

**There is no Limitations section and no Future Work section.** The paper's self-assessment
exists in exactly three places. All three are quoted here in full.

**1. Footnote 1 to §6.1.2 (Sharpe Ratio)** — the only place the paper concedes anything
about its own numbers:

> "We benchmarked TradingAgents over 3 months due to intensive LLM and tool use (11 LLM
> calls & 20+ tool calls/prediction). The highest Sharpe Ratio exceeds our expected
> empirical range ( SR above 2 – very good, above 3 – excellent). We exported
> TradingAgents's decision sequences and examined them to ensure calculation correctness.
> We believe the exceptionally high SR resulted from the phenomenon that there were few
> pullbacks in TradingAgents during that period. We report results as they are in our
> experiments faithfully. Future work will optimize LLM reasoning & tool use to enable
> longer backtesting under limited budgets."

**2. §6.2 Discussion** — in full. It contains no limitation:

> "Our results demonstrate that integrating multiple specialized LLM agents and fostering
> agentic debate significantly enhances trading performance. This framework efficiently
> synthesizes diverse data sources and expert analyses, enabling trader agents to make
> well-informed decisions tailored to specific risk profiles. The inclusion of a reflective
> agent and a dedicated risk management team is pivotal in refining strategies and
> mitigating risks. As a result, the framework achieves exceptional return capture while
> maintaining strong risk management metrics, striking an optimal balance between maximizing
> rewards and minimizing risks. Additionally, the natural language-based operations of the
> multi-agent LLM framework ensure high explainability, giving TradingAgents a distinct
> advantage over traditional and deep learning methods in transparency and interoperability."

**3. §7 Conclusion** — in full. Its last sentence is the entire future-work statement:

> "We introduced TradingAgents, a multi-agents LLM financial trading framework that
> realistically simulates a trading firm environment with multiple specialized agents
> engaging in agentic debates and conversations. Leveraging the advanced capabilities of
> LLMs to process and analyze diverse financial data sources, the framework enables more
> informed trading decisions while utilizing multi-agent interactions to enhance performance
> through comprehensive reasoning and debate before acting. By integrating agents with
> distinct roles and risk profiles, along with a reflective agent and a dedicated risk team,
> TradingAgents significantly improves trading outcomes and risk management compared to
> baseline models. Additionally, the collaborative nature of these agents ensures
> adaptability to varying market conditions. Experiments demonstrate that TradingAgents
> outperforms traditional trading strategies and baselines in cumulative return, Sharpe
> ratio, and other critical financial metrics. Future work will focus on deploying the
> framework in a live trading environment, expanding agent roles, and incorporating
> real-time data feeds to enhance performance further."

**4. For completeness, the only risk-related hedge in the repo** `[README, v0.1.0]` — note
that the paper itself carries no such disclaimer:

> "TradingAgents framework is designed for research purposes. Trading performance may vary
> based on many factors, including the chosen backbone language models, model temperature,
> trading periods, the quality of data, and other non-deterministic factors. It is not
> intended as financial, investment, or trading advice."

**What is never acknowledged anywhere in the paper:** the absence of transaction costs; the
absence of a single-agent or single-LLM-call ablation; the 5-tickers-named / 3-reported
gap in Table 1; the serial (not concurrent) execution; that the debate default is one
round; that the risk team enforces no numeric constraint and cannot veto; that no model is
named for the reported experiments; or that neither the backtesting harness nor the
dataset is available.

---

## Bottom line for the leverage assessment

Three sub-patterns are worth lifting, and they are all in the plumbing rather than the
headline:

1. **Per-role disjoint tool binding.** Strictly enforced, cheap, and the only
   evidence-backed intervention the paper actually implements. Already partly mirrored by
   our analyst/classifier split.
2. **Context wipe between stages + named state slots.** `Msg Clear` plus a flat dict of
   report keys is a better shape than a growing transcript, and it is why a serial chain
   behaves like isolated agents. Note that it makes the "parallel" claim unnecessary.
3. **Per-role reflection stores, as a shape only.** The idea of writing a post-hoc lesson
   keyed to a situation is reasonable; this implementation of it is not (in-memory Chroma,
   one retrieval key for five stores, no similarity threshold, never invoked).

Everything structural should be treated as a cautionary example rather than a template, and
two things bear directly on our hard invariant and our existing sizer/gate work:

- **The risk gate is LLM prose with last-write-wins authority and no numeric check.** Our
  `packages/sizer` Kelly sizer and risk gate are code that evaluates numbers and can refuse.
  That is the opposite choice, and this paper is evidence for keeping it, not against.
- **The decision format is prose parsed by a second LLM.** No schema, no enum validation, no
  fallback. Anywhere we emit a trade intent, the signal should be structured at the point of
  generation, not recovered afterwards.

The debate pattern specifically does not clear the bar: same model, same context, one round,
terminated by a counter. If we want adversarial review in the council, the two levers with
evidence — different base models, non-overlapping context — are both things we would be
introducing ourselves, with no prior art here to lean on.
