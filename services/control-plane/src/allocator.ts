import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { StockRecommendation } from '@trading-council/contracts';
import type { MarketSnapshot } from '@trading-council/contracts';
import {
  anthropic,
  ANTHROPIC_MODEL,
  computeAnthropicCost,
} from './anthropic-client.js';
import {
  AGENT_VERSION,
  ALLOCATOR_SYSTEM_PROMPT,
  CRYPTO_ALLOCATOR_SYSTEM_PROMPT,
  ALLOCATOR_REVISION_SYSTEM_PROMPT,
  RECOMMENDATION_TOOL,
  REVISION_TOOL,
} from './prompts.js';
import type { AgentRunRecord } from './types.js';
import type { JevAdversaryResult, JevRiskOfficerResult } from './jev.js';

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

import { regimeForPrompt } from './prompt-view.js';
import { EXPERT_SIGNALS_GUIDANCE } from './signals.js';

function snapshotForPrompt(snapshot: MarketSnapshot, held: ReadonlySet<string> = new Set()): Record<string, unknown> {
  return {
    as_of: snapshot.as_of,
    session: snapshot.session,
    regime: regimeForPrompt(snapshot),
    symbols: Object.fromEntries(
      Object.entries(snapshot.symbols).map(([ticker, sym]) => [
        ticker,
        {
          last: sym.last,
          prev_close: sym.prev_close,
          ma20: sym.ma20,
          ma50: sym.ma50,
          ma200: sym.ma200,
          atr_14: sym.atr_14,
          realized_vol_20d: sym.realized_vol_20d,
          iv_rank: sym.iv_rank,
          volume_z_20d: sym.volume_z_20d,
          adv_20d: sym.adv_20d,
          tradable: sym.tradable,
          shortable: sym.shortable,
          halted: sym.halted,
          fm_forecast: sym.fm_forecast ?? null,
          ...(sym.screen_setups ? { screen_setups: sym.screen_setups } : {}),
          // Held names are managed by the exit rules and the gate refuses new trades in them.
          ...(held.has(ticker) || held.has(ticker.replace('/', '')) ? { held: true } : {}),
        },
      ])
    ),
    data_quality: snapshot.data_quality,
  };
}

type Lesson = { ticker: string; classification: string; exit_reason: string; realized_pnl_usd: string; created_at: Date };

export class AllocatorOutputError extends Error {
  constructor(message: string, readonly cause_: unknown) {
    super(message);
    this.name = 'AllocatorOutputError';
  }
}

export interface AllocatorCallResult {
  recommendation: StockRecommendation;
  agentRunRecord: AgentRunRecord;
}

export interface RevisionCallResult {
  convictionAdjustment: number;
  rationale: string;
  maintainRecommendation: boolean;
  agentRunRecord: AgentRunRecord;
}

export async function callAllocator(
  snapshot: MarketSnapshot,
  decisionId: string,
  assetClass: 'stock' | 'crypto' = 'stock',
  recentLessons: Lesson[] = [],
  /** Pre-formatted "Expert Signals" block (see signals.ts), or '' when there are none. */
  expertSignalsBlock = '',
  /** Tickers already held; shown as held=true so the allocator does not waste the cycle on them. */
  heldTickers: ReadonlyArray<string> = [],
): Promise<AllocatorCallResult> {
  const baseSystemPrompt = assetClass === 'crypto' ? CRYPTO_ALLOCATOR_SYSTEM_PROMPT : ALLOCATOR_SYSTEM_PROMPT;
  const systemPrompt = expertSignalsBlock ? baseSystemPrompt + EXPERT_SIGNALS_GUIDANCE : baseSystemPrompt;
  const promptData = snapshotForPrompt(snapshot, new Set(heldTickers));

  let userMessage = '';
  if (recentLessons.length > 0) {
    const lessonsText = recentLessons.map(l =>
      `- ${l.ticker} [${l.classification}] exit=${l.exit_reason} pnl=${parseFloat(l.realized_pnl_usd) >= 0 ? '+' : ''}${parseFloat(l.realized_pnl_usd).toFixed(2)} (${new Date(l.created_at).toDateString()})`
    ).join('\n');
    userMessage = `## Recent Trade Post-Mortems (your recent history — use to calibrate conviction)\n${lessonsText}\n\n## Market Snapshot\n`;
  } else {
    userMessage = '## Market Snapshot\n';
  }
  userMessage += JSON.stringify(promptData, null, 2);
  if (expertSignalsBlock) userMessage += `\n\n${expertSignalsBlock}`;

  const userContent = `Analyze this market snapshot and recommend one trade:\n\n${userMessage}`;
  const inputHash = sha256(userContent);
  const promptVersionHash = sha256(systemPrompt);
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: userContent }];

  const start = Date.now();
  const response = await anthropic.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 2048,
    system: systemPrompt,
    tools: [RECOMMENDATION_TOOL],
    tool_choice: { type: 'tool', name: 'stock_recommendation' },
    messages,
  });
  const latency_ms = Date.now() - start;

  const toolUse = response.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
  );
  if (!toolUse) throw new Error('[allocator] no tool_use block in Anthropic response');

  const raw = toolUse.input as Record<string, unknown>;
  const runId = crypto.randomUUID();
  let recommendation: StockRecommendation;
  try {
    recommendation = StockRecommendation.parse({
      ...raw,
      schema_version: 1,
      run_id: runId,
      input_hash: inputHash,
      agent_version: AGENT_VERSION,
      model: ANTHROPIC_MODEL,
    });
  } catch (err) {
    // The model answered but the answer failed our contract (e.g. an abstain with an empty
    // ticker). Keep what it actually said — otherwise this failure leaves no trace at all.
    const issues = (err as { issues?: Array<{ path: unknown[]; message: string }> }).issues ?? [];
    const summary = issues.slice(0, 6).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new AllocatorOutputError(
      `allocator output failed validation (${assetClass}): ${summary || String(err)} | raw=${JSON.stringify(raw).slice(0, 1200)}`,
      err,
    );
  }

  const usage = response.usage as {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };

  const agentRunRecord: AgentRunRecord = {
    runId,
    decisionId,
    role: 'allocator',
    agentVersion: AGENT_VERSION,
    model: ANTHROPIC_MODEL,
    inputHash,
    promptVersionHash,
    promptRole: 'allocator',
    systemPrompt: systemPrompt,
    messages,
    rawOutput: JSON.stringify(toolUse.input),
    parsedOutput: recommendation,
    schemaValid: true,
    stopReason: response.stop_reason ?? null,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    costUsd: computeAnthropicCost(usage),
    latencyMs: latency_ms,
  };

  return { recommendation, agentRunRecord };
}

export async function callAllocatorRevision(
  recommendation: StockRecommendation,
  adversary: JevAdversaryResult,
  riskOfficer: JevRiskOfficerResult,
  decisionId: string,
): Promise<RevisionCallResult> {
  const userContent = `Original recommendation:\n${JSON.stringify(recommendation, null, 2)}\n\nAdversary verdict:\n${JSON.stringify(adversary, null, 2)}\n\nRisk Officer verdict:\n${JSON.stringify(riskOfficer, null, 2)}\n\nReview these critiques and decide whether to maintain your recommendation.`;
  const inputHash = sha256(userContent);
  const promptVersionHash = sha256(ALLOCATOR_REVISION_SYSTEM_PROMPT);
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: userContent }];

  const start = Date.now();
  const response = await anthropic.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 512,
    system: ALLOCATOR_REVISION_SYSTEM_PROMPT,
    tools: [REVISION_TOOL],
    tool_choice: { type: 'tool', name: 'allocator_revision' },
    messages,
  });
  const latency_ms = Date.now() - start;

  const toolUse = response.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
  );
  if (!toolUse) throw new Error('[allocator] no tool_use block in revision response');

  const raw = toolUse.input as {
    conviction_adjustment: number;
    rationale: string;
    maintain_recommendation: boolean;
  };

  const usage = response.usage as {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };

  const runId = crypto.randomUUID();
  const agentRunRecord: AgentRunRecord = {
    runId,
    decisionId,
    role: 'allocator_revision',
    agentVersion: AGENT_VERSION,
    model: ANTHROPIC_MODEL,
    inputHash,
    promptVersionHash,
    promptRole: 'allocator',
    systemPrompt: ALLOCATOR_REVISION_SYSTEM_PROMPT,
    messages,
    rawOutput: JSON.stringify(raw),
    parsedOutput: raw,
    schemaValid: true,
    stopReason: response.stop_reason ?? null,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    costUsd: computeAnthropicCost(usage),
    latencyMs: latency_ms,
  };

  return {
    convictionAdjustment: raw.conviction_adjustment ?? 0,
    rationale: raw.rationale ?? '',
    maintainRecommendation: raw.maintain_recommendation ?? true,
    agentRunRecord,
  };
}
