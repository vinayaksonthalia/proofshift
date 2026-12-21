import {
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  ChatCompletionsCompatibleProvider,
} from '@future-agi/omega-core';
import { agent, tool } from '@future-agi/omega-sdk';
import { FileMemoryStore } from '@future-agi/omega-memory';
import { join } from 'node:path';
import {
  assertFreeRoute,
  type TirionRoute,
} from './worker.ts';

type Decision =
  | 'strengthen'
  | 'accept-tests'
  | 'accept-refactor'
  | 'defer';

type EvidenceSection = "finding" | "execution" | "source";

export interface AgentReceipt {
  role: 'investigator' | 'verifier' | 'refactor-verifier';
  decision: Decision;
  reason: string;
  recalledMemoryCount?: number;
  evidenceReads?: EvidenceSection[];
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
};

export async function runEngineer(options: EngineerOptions): Promise<AgentReceipt> {
  const primary = await runEngineerOnce(options);
  const fallback = options.route.fallback;
  if (!fallback || options.signal?.aborted || !['provider_rate_limited', 'provider_unavailable'].includes(primary.reason)) return primary;
  if (!fallback.model.endsWith(':free')) throw new Error('Fallback model must be explicitly free');
  const receipt = await runEngineerOnce({ ...options, route: fallback });
  const { provider, model, reason, evidenceReads } = primary;
  return { ...receipt, fallbackFrom: { provider, model, reason, evidenceReads } };
}

async function runEngineerOnce({ role, evidence, route, runDir, signal, memoryPath, evidenceSections }: EngineerOptions): Promise<AgentReceipt> {
  // Validate route and extract provider config
  const start = performance.now();
  const { provider: providerName, model, apiKey } = route;
  assertFreeRoute(route);

  // Resolve provider base URL per known endpoints
  let providerBaseUrl: string;
  switch (providerName) {
    case 'ollama':
      providerBaseUrl = 'http://127.0.0.1:11434/v1';
      break;
    case 'groq':
      providerBaseUrl = 'https://api.groq.com/openai/v1';
      break;
    case 'openrouter':
      providerBaseUrl = 'https://openrouter.ai/api/v1';
      break;
    default:
      throw new Error("Unsupported provider");
  }

  // Build provider configuration
  const provider = new ChatCompletionsCompatibleProvider({
    id: 'falsegreen-model',
    model,
    baseUrl: providerBaseUrl,
    apiKey,
    totalTimeoutMs: 120_000,
    defaultMaxOutputTokens: 600,
    // Only Ollama and Groq have no special reasoning config; OpenRouter may need it
    reasoningEffort: providerName === 'groq' ? 'low' : undefined,
    // Specific OpenRouter options
    ...(providerName === 'openrouter' && {
      openRouter: {
        provider: {
          allowFallbacks: false,
          maxPrice: { prompt: 0, completion: 0 },
        },
      },
    }),
  });

  // Register provider
  const providerRegistry = new ProviderRegistry().register(provider);

  // Memory store for the run
  const memory = new FileMemoryStore(memoryPath ?? join(runDir, 'memory.json'));

  const accepted = role === 'investigator' ? 'strengthen' : role === 'verifier' ? 'accept-tests' : 'accept-refactor';
  const acceptanceReasons = role === 'investigator' ? ['relevant_survivor'] :
    role === 'verifier' ? ['assertion_verified', 'local_assertion_verified'] : ['candidate_verified'];
  const deferralReasons = role === 'investigator' ? ['insufficient_evidence', 'contract_unclear'] : role === 'verifier' ? ['insufficient_evidence', 'assertion_weak', 'replay_failed'] : ['insufficient_evidence', 'gate_missing', 'behavior_mismatch'];
  // Role-specific instructions
  const roleInstructions: Record<
    typeof role,
    string
  > = {
    investigator:
      'You are the investigator. Match the pinned finding to the changed source. Check whether existing tests passed both before and during mutation and identify whether a public contract can distinguish them. Cloud and local SonarJS findings both support investigation. Authorize a bounded test experiment when available evidence supports a plausible public contract distinction. Completed challenge evidence is needed later for verification. Defer when the contract or relevant survival is unclear.',
    verifier:
      'You are the independent verifier of tests. Check the actual new assertion for a concrete public-contract expectation and inspect original, mutated, challenged and restored results. A killed verdict means the test runner confirmed the focused matcher failed under mutation and the restored suite passed, with the original tests preserved. A held-out replay uses a separate assertion on the same mutation. Positive local test evidence can justify accept-tests with local_assertion_verified; cloud gate evidence is only required for accepting a refactor. Defer for missing evidence, weak assertions or failed replay.',
    'refactor-verifier':
      'You are the independent verifier. Review the refactor, protected tests and independent behavior probes, and candidate-specific Sonar quality evidence. Accept a refactor only with a matching passing quality gate and preserved behavior evidence; otherwise defer.',
  };

  const evidenceReads: EvidenceSection[] = [];
  const available = (['finding', 'execution', 'source'] as const).filter(section => evidenceSections?.[section] !== undefined);
  const inspect = available.length ? tool({
    name: 'inspect_candidate_evidence',
    description: 'Read one pinned evidence section: finding contains the Sonar issue and analysis, execution contains test outcomes, source contains the contract and code around the mutation.',
    inputSchema: {
      type: 'object',
      properties: { section: { type: 'string', enum: available } },
      required: ['section'], additionalProperties: false,
    },
    annotations: { readOnly: true, idempotent: true },
    execute: ({ section }) => {
      const key = available.find(item => item === section);
      if (!key || evidenceReads.length > 0) return { error: 'section unavailable or read budget used' };
      const content = JSON.stringify(evidenceSections?.[key]);
      if (Buffer.byteLength(content) > 12_288) return { error: 'evidence section exceeds input limit' };
      evidenceReads.push(key);
      return { section: key, content };
    },
  }) : undefined;
  const tools = new ToolRegistry({ validateInput: true });
  if (inspect) tools.register(inspect);

  // Create the SDK agent spec
  const engineer = agent({
    id: role === "refactor-verifier" ? "verifier" : role,
    name: role,
    model: 'falsegreen-model',
    instructions: roleInstructions[role] + " Consider recalled role-specific decisions to identify missing evidence; judge this case from its current evidence. " +
      (inspect ? 'Before issuing any decision, call inspect_candidate_evidence. Choose the section most likely to resolve the uncertainty. Read exactly one section, then return your decision. Choose source when you need the public behavior or implementation, execution when you need suite outcomes, or finding when you need the warning details. ' : '') +
      `Return one JSON object with exactly decision and reason. Decision ${accepted} allows reason ${acceptanceReasons.join(" or ")}. Decision defer allows reason ${deferralReasons.join(", ")}. No other text.`,
    tools: inspect ? [inspect] : [],
    sandbox: { mode: 'none' },
    memory: {
      enabled: true,
      scopes: ['agent'],
      topK: 3,
      workingMemory: false,
      proceduralLearning: false,
      proceduralInstructions: false,
      retrieval: { answerTimeSelection: false },
      writeUserMessages: false,
      writeAssistantMessages: false,
    },
  });

  // Runtime configuration
  const runtime = new OmegaRuntime({
    providers: providerRegistry,
    tools,
    memory,
    autoTracing: false,
    contextCapture: 'off',
    modelRetry: false,
    maxTurns: inspect ? 2 : 1,
  });

  let receipt: AgentReceipt = {role, decision: "defer", reason: "agent_failed", provider: providerName, model, durationMs: 0};

  try {
    // Run the agent with the evidence serialized as JSON
    const result = await runtime.run(engineer.spec, {
      input: JSON.stringify({ role, evidence }),
      signal,
      history: [],
    });

    const durationMs = Math.round(performance.now() - start);
    Object.assign(receipt, {
      runId: result.id, traceId: result.traceId, sessionId: result.sessionId, durationMs,
      inputTokens: result.usage?.inputTokens, outputTokens: result.usage?.outputTokens,
      providerReportedCost: result.usage?.providerReportedCost,
      recalledMemoryCount: result.memoriesRecalled?.length ?? 0,
    });
    // Ensure the result is a JSON string with exactly one allowed key
    let parsed: unknown;
    try {
      const finalized = result.stopReason === "turn_limit" && inspect !== undefined && evidenceReads.length === 1;
      if (typeof result.content !== "string" || result.decline || result.outputTruncation || result.truncated ||
          (result.stopReason && !finalized)) throw new Error("Incomplete agent response");
      if (finalized) receipt.boundedFinalization = true;
      const text = result.content.trim();
      const json = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/.exec(text)?.[1] ?? text;
      parsed = JSON.parse(json);
    } catch {
      throw new Error('Agent response is not valid JSON');
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error('Agent response must be an object');
    }

    const answer = parsed as Record<string, unknown>;
    if (Object.keys(answer).length !== 2 || typeof answer.decision !== "string" || typeof answer.reason !== "string" ||
        !((answer.decision === accepted && acceptanceReasons.includes(answer.reason)) ||
          (answer.decision === "defer" && deferralReasons.includes(answer.reason)))) {
      throw new Error("Invalid decision or reason");
    }
    if (providerName === "openrouter" && (result.usage?.providerReportedCost ?? 0) > 0) throw new Error("Unexpected provider cost");
    if (inspect && !evidenceReads.length) throw new Error("Evidence tool was not used");
    await memory.put({
      scope: "agent", agentId: engineer.spec.id, kind: "episodic",
      content: JSON.stringify({ role, decision: answer.decision, reason: answer.reason }),
      tags: ["falsegreen", role], importance: 0.7,
    });
    receipt.decision = answer.decision as Decision;
    receipt.reason = answer.reason;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'status' in error) {
      if (error.status === 429) receipt.reason = 'provider_rate_limited';
      else if ([408, 500, 502, 503, 504].includes(Number(error.status))) receipt.reason = 'provider_unavailable';
    }
    receipt.durationMs = Math.round(performance.now() - start);
    receipt.failure = "agent_failed";
  }

  if (inspect) receipt.evidenceReads = evidenceReads;
  return receipt;
}
