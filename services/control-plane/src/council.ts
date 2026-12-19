import crypto from 'node:crypto';
import { riskGate, kellySizer, wholeShares } from '@trading-council/sizer';
import type { PortfolioState } from '@trading-council/sizer';
import type { MarketSnapshot, TradeIntent } from '@trading-council/contracts';
import { callAllocator, callAllocatorRevision } from './allocator.js';
import { callAdversary, callRiskOfficer, classifierBackend } from './classifiers.js';
import type { AdversaryResult, RiskOfficerResult } from './types.js';
import { AGENT_VERSION } from './prompts.js';
import { clog } from './log.js';
import type { AgentRunRecord, SessionResult, PendingIntentData } from './types.js';

export type Lesson = {
  ticker: string;
  classification: string;
  exit_reason: string;
  realized_pnl_usd: string;
  created_at: Date;
};

export const STRATEGY_ID = 'default-stock-v1';
export const SLEEVE_ID = 'default-sleeve';
export const CRYPTO_STRATEGY_ID = 'default-crypto-v1';
export const CRYPTO_SLEEVE_ID = 'crypto-sleeve';

function codeVetoGate(adversaryVeto: boolean, riskOfficerVeto: boolean): 'approve' | 'reject' {
  return adversaryVeto || riskOfficerVeto ? 'reject' : 'approve';
}

function buildBracket(
  last: number,
  direction: 'long' | 'short',
  atr_14: number | null,
  decimals = 4,
): { take_profit_price: number; stop_loss_price: number } {
  const atrFraction = atr_14 != null ? atr_14 / last : 0.02;
  const stopDist = Math.max(atrFraction, 0.015);
  const targetDist = stopDist * 2.5;
  // Alpaca requires stock prices above $1 in whole cents and rejects sub-penny stop/limit prices
  // (the 2026-11-17..19 brackets were e.g. 343.0084, 126.7225). Callers pass 2 for stocks.
  const r = (x: number) => parseFloat(x.toFixed(decimals));

  if (direction === 'long') {
    return {
      take_profit_price: r(last * (1 + targetDist)),
      stop_loss_price: r(last * (1 - stopDist)),
    };
  }
  return {
    take_profit_price: r(last * (1 - targetDist)),
    stop_loss_price: r(last * (1 + stopDist)),
  };
}

function buildTradeIntentForGate(
  recommendation: {
    ticker: string;
    direction: 'long' | 'short';
    bet_class: 'core' | 'asymmetric';
  },
  sizing: ReturnType<typeof kellySizer>,
  decisionId: string,
  sessionRunId: string,
  strategyId: string,
  sleeveId: string,
): TradeIntent {
  const side = recommendation.direction === 'long' ? 'buy' : 'sell';
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
  return {
    schema_version: 1,
    intent_id: crypto.randomUUID(),
    run_id: sessionRunId,
    decision_id: decisionId,
    client_order_id: crypto.randomUUID().replace(/-/g, '').slice(0, 32),
    ticker: recommendation.ticker,
    side,
    qty: sizing.nav_at_decision > 0 ? sizing.notional_usd / 1 : 0,
    notional_usd: sizing.notional_usd,
    order_type: 'market',
    limit_price: null,
    time_in_force: 'day',
    bracket: { take_profit_price: 1, stop_loss_price: 1 },
    bet_class: recommendation.bet_class,
    sleeve_id: sleeveId,
    strategy_id: strategyId,
    sizing: {
      nav_at_decision: sizing.nav_at_decision,
      edge: sizing.edge,
      variance: sizing.variance,
      kelly_f_raw: sizing.kelly_f_raw,
      kelly_f_capped: sizing.kelly_f_capped,
      cap_applied: sizing.cap_applied,
    },
    expires_at: expiresAt,
    status: 'pending',
  };
}

function buildClassifierAgentRunRecord(
  runId: string,
  decisionId: string,
  role: 'risk_officer' | 'adversary',
  result: AdversaryResult | RiskOfficerResult,
  stateJson: string,
): AgentRunRecord {
  const backend = classifierBackend();
  const inputHash = crypto.createHash('sha256').update(stateJson).digest('hex');
  return {
    runId,
    decisionId,
    role: `${role}_${backend}`,
    agentVersion: AGENT_VERSION,
    model: backend,
    inputHash,
    promptVersionHash: inputHash,
    promptRole: role,
    systemPrompt: stateJson,
    messages: [{ role: 'user', content: stateJson }],
    rawOutput: JSON.stringify(result),
    parsedOutput: result,
    schemaValid: true,
    stopReason: null,
    inputTokens: result.input_tokens,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costUsd: result.cost_usd,
    latencyMs: result.latency_ms,
  };
}

export async function runCouncil(
  snapshot: MarketSnapshot,
  portfolio: PortfolioState,
  sessionRunId: string,
  decisionId: string,
  assetClass: 'stock' | 'crypto' = 'stock',
  recentLessons: Lesson[] = [],
  expertSignalsBlock = '',
): Promise<SessionResult> {
  const strategyId = assetClass === 'crypto' ? CRYPTO_STRATEGY_ID : STRATEGY_ID;
  const sleeveId = assetClass === 'crypto' ? CRYPTO_SLEEVE_ID : SLEEVE_ID;
  const agentRunRecords: AgentRunRecord[] = [];

  // Step 1: Allocator (Anthropic) — thesis generation
  const { recommendation, agentRunRecord: allocatorRun } = await callAllocator(
    snapshot,
    decisionId,
    assetClass,
    recentLessons,
    expertSignalsBlock,
    portfolio.openPositionTickers ?? [],
  );
  agentRunRecords.push(allocatorRun);
  clog(assetClass, sessionRunId.slice(0, 8), 'allocator', {
    abstain: recommendation.abstain,
    ticker: recommendation.ticker,
    direction: recommendation.direction,
    conviction: recommendation.conviction,
    est_edge_bps: recommendation.est_edge_bps,
    cost_usd: allocatorRun.costUsd,
    latency_ms: allocatorRun.latencyMs,
  });

  if (recommendation.abstain || recommendation.direction === 'flat') {
    return {
      sessionRunId,
      decisionId,
      recommendation,
      councilVerdictEnum: 'abstain',
      verdictReason: 'Allocator abstained — no compelling opportunity',
      convictionAdjustment: 0,
      agentRunRecords,
      sizerOutput: null,
      gateResult: null,
      pendingIntent: null,
    };
  }

  // Step 2: Jev classifiers — Risk Officer + Adversary in parallel
  const direction = recommendation.direction as 'long' | 'short';

  // Pre-size so Risk Officer Jev can evaluate the actual notional
  const preSizing = kellySizer(recommendation, 0, portfolio.currentNav, portfolio.asymmetricNotionalOpen);

  const drawdown =
    portfolio.peakNav > 0 ? 1 - portfolio.currentNav / portfolio.peakNav : 0;
  const dailyPnlFraction =
    portfolio.currentNav > 0 ? portfolio.dailyPnlUsd / portfolio.currentNav : 0;

  const [adversaryResult, riskOfficerResult] = await Promise.all([
    callAdversary(recommendation, snapshot, expertSignalsBlock),
    callRiskOfficer(
      recommendation,
      preSizing,
      snapshot,
      portfolio.currentNav,
      drawdown,
      dailyPnlFraction,
    ),
  ]);

  const adversaryRunId = crypto.randomUUID();
  const riskOfficerRunId = crypto.randomUUID();
  agentRunRecords.push(
    buildClassifierAgentRunRecord(
      adversaryRunId,
      decisionId,
      'adversary',
      adversaryResult,
      JSON.stringify({ ticker: recommendation.ticker, thesis: recommendation.thesis }),
    ),
  );
  agentRunRecords.push(
    buildClassifierAgentRunRecord(
      riskOfficerRunId,
      decisionId,
      'risk_officer',
      riskOfficerResult,
      JSON.stringify({ notional: preSizing.notional_usd, portfolio: { drawdown, dailyPnlFraction } }),
    ),
  );

  clog(assetClass, sessionRunId.slice(0, 8), 'classifiers', {
    backend: classifierBackend(),
    adversary_veto: adversaryResult.recommend_veto,
    adversary_flaw: adversaryResult.flaw_category,
    risk_veto: riskOfficerResult.recommend_veto,
    risk_breach: riskOfficerResult.breach_type,
  });

  // Step 3: codeVetoGate (pure function — no LLM)
  const gateVerdict = codeVetoGate(
    adversaryResult.recommend_veto,
    riskOfficerResult.recommend_veto,
  );

  // Step 4: Allocator revision — only if a veto was raised
  let convictionAdjustment = 0;
  let maintainRecommendation = true;

  if (gateVerdict === 'reject') {
    const revision = await callAllocatorRevision(
      recommendation,
      adversaryResult,
      riskOfficerResult,
      decisionId,
    );
    agentRunRecords.push(revision.agentRunRecord);
    convictionAdjustment = revision.convictionAdjustment;
    maintainRecommendation = revision.maintainRecommendation;

    if (!maintainRecommendation) {
      return {
        sessionRunId,
        decisionId,
        recommendation,
        councilVerdictEnum: 'reject',
        verdictReason: `Allocator withdrew: adversary=${adversaryResult.flaw_category} risk=${riskOfficerResult.breach_type}`,
        convictionAdjustment,
        agentRunRecords,
        sizerOutput: null,
        gateResult: null,
        pendingIntent: null,
      };
    }
  }

  // Step 5: Final sizing with conviction adjustment
  const finalSizing = kellySizer(
    recommendation,
    convictionAdjustment,
    portfolio.currentNav,
    portfolio.asymmetricNotionalOpen,
  );

  if (finalSizing.notional_usd <= 0) {
    return {
      sessionRunId,
      decisionId,
      recommendation,
      councilVerdictEnum: 'gate_rejected',
      verdictReason: 'Sizer produced zero notional after conviction adjustment',
      convictionAdjustment,
      agentRunRecords,
      sizerOutput: finalSizing,
      gateResult: null,
      pendingIntent: null,
    };
  }

  // Step 6: Risk gate (pure function)
  const intentForGate = buildTradeIntentForGate(
    { ticker: recommendation.ticker, direction, bet_class: recommendation.bet_class },
    finalSizing,
    decisionId,
    sessionRunId,
    strategyId,
    sleeveId,
  );
  const gateResult = riskGate(intentForGate, snapshot, portfolio);
  clog(assetClass, sessionRunId.slice(0, 8), 'risk_gate', {
    allow: gateResult.allow,
    failed: gateResult.checks.filter((c) => !c.pass).map((c) => c.name),
    notional_usd: finalSizing.notional_usd,
  });

  if (!gateResult.allow) {
    return {
      sessionRunId,
      decisionId,
      recommendation,
      councilVerdictEnum: 'gate_rejected',
      verdictReason: `Risk gate blocked: ${gateResult.reason ?? 'unknown'}`,
      convictionAdjustment,
      agentRunRecords,
      sizerOutput: finalSizing,
      gateResult,
      pendingIntent: null,
    };
  }

  // Step 7: Assemble pending intent
  const sym = snapshot.symbols[recommendation.ticker];
  if (!sym) {
    return {
      sessionRunId,
      decisionId,
      recommendation,
      councilVerdictEnum: 'gate_rejected',
      verdictReason: `${recommendation.ticker} not in snapshot`,
      convictionAdjustment,
      agentRunRecords,
      sizerOutput: finalSizing,
      gateResult,
      pendingIntent: null,
    };
  }

  const last = sym.last;
  const side: 'buy' | 'sell' = direction === 'long' ? 'buy' : 'sell';
  // Stocks go out as bracket orders, and Alpaca rejects fractional quantities on bracket orders and
  // on short sales — the 2026-11-17..19 stock trades all failed this way. Whole shares, rounded down.
  // Crypto stays fractional (plain market orders).
  let qty = last > 0 ? finalSizing.notional_usd / last : 0;
  let tradedNotional = finalSizing.notional_usd;
  if (assetClass === 'stock') {
    // Minimum one share: if the sized amount can't buy a whole share but one share still fits the
    // gate's 5%-of-NAV hard cap, trade that single share instead of dropping the idea.
    // Core bets only: asymmetric bets are deliberately a small fixed 1% of NAV with a 5% aggregate
    // budget, so rounding those UP to a share could silently exceed their intended size.
    const ws = wholeShares(
      finalSizing.notional_usd,
      last,
      recommendation.bet_class === 'core' ? 0.05 * finalSizing.nav_at_decision : undefined,
    );
    if (ws.qty < 1) {
      return {
        sessionRunId,
        decisionId,
        recommendation,
        councilVerdictEnum: 'gate_rejected',
        verdictReason: `One share of ${recommendation.ticker} ($${last.toFixed(2)}) exceeds the 5%-of-NAV position cap ($${(0.05 * finalSizing.nav_at_decision).toFixed(2)})`,
        convictionAdjustment,
        agentRunRecords,
        sizerOutput: finalSizing,
        gateResult,
        pendingIntent: null,
      };
    }
    qty = ws.qty;
    tradedNotional = ws.notionalUsd;
  }
  const bracket = buildBracket(last, direction, sym.atr_14, assetClass === 'stock' ? 2 : 4);

  const pendingIntent: PendingIntentData = {
    ticker: recommendation.ticker,
    side,
    qty,
    notional_usd: tradedNotional,
    last_price: last,
    bracket,
    bet_class: recommendation.bet_class,
    sleeve_id: sleeveId,
    strategy_id: strategyId,
    sizing: finalSizing,
    sessionRunId,
  };

  return {
    sessionRunId,
    decisionId,
    recommendation,
    councilVerdictEnum: 'approve',
    verdictReason: null,
    convictionAdjustment,
    agentRunRecords,
    sizerOutput: finalSizing,
    gateResult,
    pendingIntent,
  };
}
