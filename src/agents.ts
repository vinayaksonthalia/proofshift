import {
  OmegaRuntime, ProviderRegistry, ChatCompletionsCompatibleProvider,
  modelErrorHttpStatus, isRefusedModelRequest,
} from '@future-agi/omega-core';
import { agent } from '@future-agi/omega-sdk';
import { FileMemoryStore } from '@future-agi/omega-memory';
import { join } from 'node:path';
import { assertFreeRoute, type TirionRoute } from './worker.ts';
import { isProviderLimit } from './workflow-store.ts';

type Decision = 'strengthen' | 'accept-tests' | 'accept-refactor' | 'defer';
type EvidenceSection = 'finding' | 'execution' | 'source';
type Failure = 'provider_rate_limited' | 'provider_unavailable' | 'provider_request_rejected' |
  'provider_authentication_failed' | 'provider_response_incomplete' | 'provider_context_limit' |
  'invalid_agent_response' | 'evidence_limit' | 'request_budget_exhausted' | 'unexpected_provider_cost' |
  'agent_cancelled' | 'agent_runtime_failed';
type StepReceipt = {
  stage: 'select-evidence' | 'decide';
  provider: string;
  model: string;
  runId?: string;
  traceId?: string;
  sessionId?: string;
  inputTokens?: number;
  outputTokens?: number;
  providerReportedCost?: number;
  recalledMemoryCount?: number;
  failure?: Failure;
  httpStatus?: number;
};

export interface AgentReceipt {
  role: 'investigator' | 'verifier' | 'refactor-verifier';
  decision: Decision;
  reason: string;
  evidenceReads?: EvidenceSection[];
  steps?: StepReceipt[];
  requestCount?: number;
  recalledMemoryCount?: number;
  boundedFinalization?: true;
  runId?: string;
  traceId?: string;
  sessionId?: string;
  provider: string;
  model: string;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  providerReportedCost?: number;
  failure?: string;
  fallbackFrom?: { provider: string; model: string; reason: string; evidenceReads?: EvidenceSection[] };
}

type EngineerOptions = {
  role: AgentReceipt['role'];
  evidence: unknown;
  route: TirionRoute;
  runDir: string;
  signal?: AbortSignal;
  memoryPath?: string;
  evidenceSections?: Partial<Record<EvidenceSection, unknown>>;
  /** Injected transport for offline SDK integration tests. */
  fetch?: typeof fetch;
};

const maxRequests = 3;
const maxEvidenceBytes = 6144;
const sectionNames = ['finding', 'execution', 'source'] as const;
class AgentFailure extends Error {
  readonly reason: Failure;
  constructor(reason: Failure) { super(reason); this.reason = reason; }
}

const streamFailureCodes = ['MODEL_STREAM_INTERRUPTED', 'MODEL_STREAM_STALLED', 'MODEL_STREAM_IDLE'];

/** The connection failed, as opposed to a local programming error. */
function isTransportFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  return error.name === 'TimeoutError' ||
    (error instanceof TypeError && ['fetch failed', 'terminated'].includes(error.message)) ||
    ('code' in error && streamFailureCodes.includes(String(error.code)));
}

function failureReason(error: unknown, aborted: boolean): Failure {
  if (aborted) return 'agent_cancelled';
  if (error instanceof AgentFailure) return error.reason;
  const status = modelErrorHttpStatus(error);
  if (status === 429) return 'provider_rate_limited';
  if (status !== undefined && (status >= 500 || [408, 409, 498].includes(status))) return 'provider_unavailable';
  if (status === 401 || status === 403) return 'provider_authentication_failed';
  if (status !== undefined) return 'provider_request_rejected';
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === 'OMEGA_FINAL_RESPONSE_REQUIRED' || code === 'OMEGA_TURN_LIMIT') return 'provider_response_incomplete';
  if (code === 'OMEGA_CONTEXT_WINDOW_EXCEEDED') return 'provider_context_limit';
  return isTransportFailure(error) ? 'provider_unavailable' : 'agent_runtime_failed';
}

function encode(value: unknown) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxEvidenceBytes) throw new AgentFailure('evidence_limit');
  return text;
}

function decode(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 1024) throw new AgentFailure('invalid_agent_response');
  const trimmed = text.trim();
  const json = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/.exec(trimmed)?.[1] ?? trimmed;
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* Never persist the provider response text. */ }
  throw new AgentFailure('invalid_agent_response');
}

const roleInstructions = {
  investigator: 'Investigate whether the pinned mutation could change a public contract and whether unchanged tests missed it. A survived verdict confirms pristine and mutated suites passed with existing test identities preserved. A credible public behavior distinction justifies a bounded experiment. Defer when relevance or the public contract is unclear. Matching Cloud and local SonarJS findings both support investigation.',
  verifier: 'Independently review the new concrete assertion, mutation, replay and held-out results. A killed verdict confirms focused matcher failure under mutation, protected original tests and restoration. Positive local test evidence supports acceptance of tests. Require Cloud evidence for acceptance of a refactor. Defer for inadequate evidence, weak assertions or failed replay.',
  'refactor-verifier': 'Independently review the refactor, protected tests, differential probes and exact candidate Sonar quality gate. Accept only with matching passing quality evidence and preserved behavior.',
} as const;

function endPoint(provider: TirionRoute['provider']) {
  return {
    ollama: 'http://127.0.0.1:11434/v1',
    groq: 'https://api.groq.com/openai/v1',
    openrouter: 'https://openrouter.ai/api/v1',
  }[provider];
}

export async function runEngineer(options: EngineerOptions): Promise<AgentReceipt> {
  const { role, evidence, evidenceSections, memoryPath, runDir, signal } = options;
  const start = performance.now();
  let selectedRoute = options.route;
  assertFreeRoute(selectedRoute);
  const fallback = selectedRoute.fallback;
  if (fallback) {
    assertFreeRoute(fallback);
    // assertFreeRoute already limits Groq to the free allowlist; each model there has its own quota.
    if (fallback.provider !== 'groq' && !fallback.model.endsWith(':free')) throw new Error('Fallback model must be explicitly free');
  }

  const steps: StepReceipt[] = [];
  const evidenceReads: EvidenceSection[] = [];
  let requestCount = 0;
  let retryUsed = false;
  const memory = new FileMemoryStore(memoryPath ?? join(runDir, 'memory.json'));
  const receipt: AgentReceipt = {
    role, decision: 'defer', reason: 'agent_runtime_failed', provider: selectedRoute.provider, model: selectedRoute.model,
    durationMs: 0, steps, evidenceReads,
  };
  const readFetch: typeof fetch = async (input, init) => {
    if (signal?.aborted) throw new AgentFailure('agent_cancelled');
    if (requestCount >= maxRequests) throw new AgentFailure('request_budget_exhausted');
    requestCount++;
    return (options.fetch ?? globalThis.fetch)(input, init);
  };

  async function runStep(
    stage: StepReceipt['stage'], instructions: string, input: string, properties: Record<string, readonly string[]>,
  ) {
    for (;;) {
      const route = selectedRoute;
      const step: StepReceipt = { stage, provider: route.provider, model: route.model };
      const local = route.provider === 'ollama';
      const selector = stage === 'select-evidence';
      // Unenforced JSON-only prompts let hosted models rename the key, which discards a reproduced survivor.
      const structured = local || route.provider === 'groq';
      const structuredFetch: typeof fetch = async (resource, init) => {
        const body = JSON.parse(String(init?.body));
        if (local) Object.assign(body, { reasoning_effort: 'none', temperature: 0, max_tokens: 96 });
        body.response_format = {
          type: 'json_schema', json_schema: {
            name: selector ? 'evidence_selection' : 'decision',
            strict: true,
            schema: {
              type: 'object',
              properties: Object.fromEntries(Object.entries(properties).map(([key, values]) => [key, { type: 'string', enum: values }])),
              required: Object.keys(properties),
              additionalProperties: false,
            },
          },
        };
        return readFetch(resource, { ...init, body: JSON.stringify(body) });
      };
      const provider = new ChatCompletionsCompatibleProvider({
        id: 'falsegreen-model', model: route.model, baseUrl: endPoint(route.provider), apiKey: route.apiKey,
        fetch: structured ? structuredFetch : readFetch, totalTimeoutMs: 60_000, defaultMaxOutputTokens: 512,
        reasoningEffort: route.provider === 'groq' ? 'low' : undefined,
        ...(route.provider === 'openrouter' && {
          openRouter: { provider: { allowFallbacks: false, maxPrice: { prompt: 0, completion: 0 } } },
        }),
      });
      const providerRegistry = new ProviderRegistry().register(provider);
      const structuredInstructions = selector
        ? '\nThe JSON key is the literal word "section". Only the VALUE is selected, never the key. Valid JSON example: {"section":"execution"}. If the facts already summarize the finding and test verdict, prioritize a public-contract source excerpt to resolve the behavioral relevance of the mutation. Choose only from the available evidence. Do not add Markdown or any other text.'
        : '\nUse the literal keys "decision" and "reason". Do not add Markdown or any other text. A survived mutation may warrant a bounded experiment if the changed input is covered by public contract and untouched tests pass. A killed challenge with killed independent holdout and replay is positive local test evidence if the added assertion checks a public contract. The Cloud gate is relevant only to refactor acceptance. Decide on the supplied facts. The allowed decision literals are ' +
          JSON.stringify(properties.decision) + '; the allowed reason literals are ' + JSON.stringify(properties.reason) +
          '. For example: {"decision":"defer","reason":"insufficient_evidence"}. Only copy this example when justified.';
      const engineer = agent({
        id: selector ? role + '-evidence-selector' : role === 'refactor-verifier' ? 'verifier' : role,
        name: role + (selector ? ' evidence selector' : ''), model: 'falsegreen-model',
        instructions: structured ? instructions + structuredInstructions : instructions, tools: [], sandbox: { mode: 'none' },
        memory: selector ? false : {
          enabled: true, scopes: ['agent'], topK: 2, workingMemory: false, proceduralLearning: false,
          proceduralInstructions: false, retrieval: { answerTimeSelection: false },
          writeUserMessages: false, writeAssistantMessages: false,
        },
      });
      const runtime = new OmegaRuntime({
        providers: providerRegistry, memory, autoTracing: false, contextCapture: 'off',
        modelRetry: false, maxTurns: 1, onTurnLimit: 'error',
      });
      steps.push(step);
      try {
        const result = await runtime.run(engineer.spec, { input, signal, history: [] });
        Object.assign(step, {
          runId: result.id, traceId: result.traceId, sessionId: result.sessionId,
          inputTokens: result.usage?.inputTokens, outputTokens: result.usage?.outputTokens,
          providerReportedCost: result.usage?.providerReportedCost,
          recalledMemoryCount: result.memoriesRecalled?.length,
        });
        if (route.provider === 'openrouter' && (step.providerReportedCost ?? 0) > 0) throw new AgentFailure('unexpected_provider_cost');
        if (result.decline || result.outputTruncation || result.truncated || result.stopReason) throw new AgentFailure('provider_response_incomplete');
        return { answer: decode(result.content), step, agentId: engineer.spec.id };
      } catch (error) {
        step.failure = failureReason(error, signal?.aborted === true);
        step.httpStatus = modelErrorHttpStatus(error);
        // Retry only explicit unavailability against a separately configured free route.
        if (retryUsed || requestCount >= maxRequests || !fallback || signal?.aborted ||
            (step.failure !== 'provider_unavailable' && step.failure !== 'provider_rate_limited') ||
            (step.failure !== 'provider_rate_limited' && !isRefusedModelRequest(error)) ||
            route.provider === fallback.provider && route.model === fallback.model) throw new AgentFailure(step.failure);
        retryUsed = true;
        receipt.fallbackFrom = { provider: route.provider, model: route.model, reason: step.failure, evidenceReads: [...evidenceReads] };
        selectedRoute = fallback;
      }
    }
  }

  try {
    let selectedEvidence: { section: EvidenceSection; content: unknown } | undefined;
    const available = sectionNames.filter(section => evidenceSections?.[section] !== undefined);
    if (available.length) {
      const { answer, step } = await runStep('select-evidence',
        'Choose exactly one available evidence section most relevant to the candidate. Finding explains the warning, execution shows test outcomes, and source shows implementation and contract. Return JSON only with one key section, whose value names an available section.',
        encode({ role, facts: evidence, available }), { section: available });
      const section = available.find(name => name === answer.section);
      if (Object.keys(answer).length !== 1 || !section) {
        step.failure = 'invalid_agent_response';
        throw new AgentFailure(step.failure);
      }
      selectedEvidence = { section, content: evidenceSections?.[section] };
      encode({ role, facts: evidence, selectedEvidence });
      evidenceReads.push(section);
    }

    const accepted: Decision = role === 'investigator' ? 'strengthen' : role === 'verifier' ? 'accept-tests' : 'accept-refactor';
    const acceptanceReasons = role === 'investigator' ? ['relevant_survivor'] :
      role === 'verifier' ? ['assertion_verified', 'local_assertion_verified'] : ['candidate_verified'];
    const deferralReasons = role === 'investigator' ? ['insufficient_evidence', 'contract_unclear'] :
      role === 'verifier' ? ['insufficient_evidence', 'assertion_weak', 'replay_failed'] :
        ['insufficient_evidence', 'gate_missing', 'behavior_mismatch'];
    const { answer, step, agentId } = await runStep('decide',
      roleInstructions[role] + ' Judge current evidence, even if past decisions were different. Return only JSON with keys decision and reason. ' +
        `Decision ${accepted} allows reason ${acceptanceReasons.join(' or ')}. Decision defer allows reason ${deferralReasons.join(', ')}.`,
      encode({ role, facts: evidence, ...(selectedEvidence && { selectedEvidence }) }),
      { decision: [accepted, 'defer'], reason: [...acceptanceReasons, ...deferralReasons] });
    if (Object.keys(answer).length !== 2 || typeof answer.reason !== 'string' ||
        !((answer.decision === accepted && acceptanceReasons.includes(answer.reason)) ||
          (answer.decision === 'defer' && deferralReasons.includes(answer.reason)))) {
      step.failure = 'invalid_agent_response';
      throw new AgentFailure(step.failure);
    }
    if (signal?.aborted) throw new AgentFailure('agent_cancelled');
    await memory.put({
      scope: 'agent', agentId, kind: 'episodic', content: JSON.stringify(answer),
      tags: ['falsegreen', role], importance: 0.7,
    });
    receipt.decision = answer.decision as Decision;
    receipt.reason = answer.reason;
    Object.assign(receipt, { runId: step.runId, traceId: step.traceId, sessionId: step.sessionId,
      recalledMemoryCount: step.recalledMemoryCount });
  } catch (error) {
    const failure = failureReason(error, signal?.aborted === true);
    // A broken backup must not turn the primary's outage into a verdict. Its own failure stays in steps.
    const keepsOwnReason = failure === 'agent_cancelled' || failure === 'unexpected_provider_cost' || isProviderLimit(failure);
    receipt.reason = receipt.fallbackFrom && !keepsOwnReason ? receipt.fallbackFrom.reason : failure;
    receipt.failure = receipt.reason;
  }
  // Retain per-step identities and usage even when the decision request fails.
  receipt.provider = selectedRoute.provider;
  receipt.model = selectedRoute.model;
  receipt.requestCount = requestCount;
  receipt.durationMs = Math.round(performance.now() - start);
  for (const key of ['inputTokens', 'outputTokens', 'providerReportedCost'] as const) {
    const reported = steps.filter(step => step[key] !== undefined);
    if (reported.length) receipt[key] = reported.reduce((sum, step) => sum + (step[key] ?? 0), 0);
  }
  return receipt;
}
