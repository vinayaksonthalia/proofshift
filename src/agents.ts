import {
  OmegaRuntime,
  ProviderRegistry,
  ChatCompletionsCompatibleProvider,
} from '@future-agi/omega-core';
import { agent } from '@future-agi/omega-sdk';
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

export interface AgentReceipt {
  role: 'investigator' | 'verifier' | 'refactor-verifier';
  decision: Decision;
  reason: string;
  recalledMemoryCount?: number;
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
}

/**
 * Runs the engineered agent for the given role.
 */
export async function runEngineer({
  role,
  evidence,
  route,
  runDir,
  signal,
  memoryPath,
}: {
  role: 'investigator' | 'verifier' | 'refactor-verifier';
  evidence: unknown;
  route: TirionRoute;
  runDir: string;
  signal?: AbortSignal;
  memoryPath?: string;
}): Promise<AgentReceipt> {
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
  const acceptanceReason = role === 'investigator' ? 'relevant_survivor' : role === 'verifier' ? 'assertion_verified' : 'candidate_verified';
  const deferralReasons = role === 'investigator' ? ['insufficient_evidence', 'contract_unclear'] : role === 'verifier' ? ['insufficient_evidence', 'assertion_weak', 'replay_failed'] : ['insufficient_evidence', 'gate_missing', 'behavior_mismatch'];
  // Role-specific instructions
  const roleInstructions: Record<
    typeof role,
    string
  > = {
    investigator:
      'You are the investigator. Analyze the exact-revision Sonar finding, complexity, coverage, and mutation experiment against the documented contract. Strengthen only for a surviving, behavior-changing relevant mutation; otherwise defer.',
    verifier:
      'You are the independent verifier. Examine the challenger assertion, restored and mutated suites, independent held-out replay, and immutable patch evidence. Accept tests only if all evidence supports a meaningful new regression test; otherwise defer.',
    'refactor-verifier':
      'You are the independent verifier. Review the refactor, protected tests and independent behavior probes, and candidate-specific Sonar quality evidence. Accept a refactor only with a matching passing quality gate and preserved behavior evidence; otherwise defer.',
  };

  // Create the SDK agent spec
  const engineer = agent({
    id: role === "refactor-verifier" ? "verifier" : role,
    name: role,
    model: 'falsegreen-model',
    instructions: roleInstructions[role] + " Consider recalled role-specific decisions to identify missing evidence; judge this case from its current evidence. " +
      `Return JSON exactly {"decision":"${accepted}","reason":"${acceptanceReason}"} if justified, or {"decision":"defer","reason":"<one of ${deferralReasons.join(", ")}>"}. No other text.`,
    tools: [], // No tools required for this task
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
    memory,
    autoTracing: false,
    contextCapture: 'off',
    modelRetry: false,
    maxTurns: 1,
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
      if (typeof result.content !== "string" || result.decline || result.outputTruncation || result.truncated || result.stopReason) throw new Error("Incomplete agent response");
      parsed = JSON.parse(result.content);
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
        !((answer.decision === accepted && answer.reason === acceptanceReason) ||
          (answer.decision === "defer" && deferralReasons.includes(answer.reason)))) {
      throw new Error("Invalid decision or reason");
    }
    if (providerName === "openrouter" && (result.usage?.providerReportedCost ?? 0) > 0) throw new Error("Unexpected provider cost");
    await memory.put({
      scope: "agent", agentId: engineer.spec.id, kind: "episodic",
      content: JSON.stringify({ role, decision: answer.decision, reason: answer.reason }),
      tags: ["falsegreen", role], importance: 0.7,
    });
    receipt.decision = answer.decision as Decision;
    receipt.reason = answer.reason;
  } catch {
    receipt.durationMs = Math.round(performance.now() - start);
    receipt.failure = "agent_failed";
  }

  return receipt;
}
