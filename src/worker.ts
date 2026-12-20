import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import {
  LocalSandbox,
  SubagentSupervisor,
  InMemorySubagentSessionStore,
  createShellSubagentProfile,
} from "@future-agi/omega-core";

export type TirionReceiptStatus =
  | "succeeded"
  | "failed"
  | "timed_out"
  | "cancelled";

export interface TirionReceipt {
  status: TirionReceiptStatus;
  durationMs: number;
  provider?: string;
  model?: string;
  sessionId?: string;
  omegaSessionId?: string;
  exitCode?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedUsdMicros?: number;
  reason?: string;
}

export interface TirionOptions {
  workspacePath: string;
  tirionHome: string;
  executable: string;
  prompt: string;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  route?: {
    provider: "ollama" | "groq" | "openrouter";
    model: string;
    apiKey?: string;
  };
}

interface ValidationResult {
  root: string;
  home: string;
  provider: string;
  model: string;
  env: Record<string, string>;
  timeout: number;
}

/** Throw with a clear message on validation failure */
function validate(options: TirionOptions): ValidationResult {
  if (!isAbsolute(options.workspacePath) || !isAbsolute(options.tirionHome))
    throw new Error("workspacePath and tirionHome must be absolute");
  const root = realpathSync(options.workspacePath);
  const home = realpathSync(options.tirionHome);

  const rootStat = statSync(root);
  const homeStat = statSync(home);
  if (!rootStat.isDirectory() || !homeStat.isDirectory())
    throw new Error("workspacePath and tirionHome must be directories");

  // disjoint after realpath
  const outside = (base: string, target: string) => {
    const path = relative(base, target);
    return path === ".." || path.startsWith(`..${sep}`);
  };
  if (!outside(root, home) || !outside(home, root))
    throw new Error("workspacePath and tirionHome must be disjoint");

  if (!isAbsolute(options.executable)) throw new Error("executable must be absolute");
  const exePath = realpathSync(options.executable);
  const exeStat = statSync(exePath);
  if (!exeStat.isFile())
    throw new Error("executable must be an existing regular file");

  const timeout = options.timeoutSeconds ?? 420;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 900)
    throw new Error("timeoutSeconds must be integer in [1, 900]");

  const route = options.route ?? { provider: "ollama", model: "gemma4:12b-mlx" };
  const allowed: Record<string, readonly string[]> = {
    ollama: ["gemma4:12b-mlx"],
    groq: ["openai/gpt-oss-120b"],
    openrouter: [
      "openrouter/free",
      "z-ai/glm-5.3:free",
      "google/gemma-4-31b-it:free",
      "prime-intellect/intellect-4:free",
    ],
  };

  if (!Object.hasOwn(allowed, route.provider) || !allowed[route.provider].includes(route.model))
    throw new Error(
      "Unsupported provider or model"
    );

  // hosted providers need an API key
  const requiresKey = route.provider !== "ollama";
  if (requiresKey && !route.apiKey?.trim()) {
    throw new Error("API key required");
  }

  const env: Record<string, string> = {
    HOME: home,
    TIRION_HOME: home,
  };
  if (!requiresKey) env.TIRION_OFFLINE = "1";
  if (requiresKey) {
    const keyName =
      route.provider === "groq"
        ? "GROQ_API_KEY"
        : "OPENROUTER_API_KEY";
    env[keyName] = route.apiKey!;
  }

  return {
    root,
    home,
    provider: route.provider,
    model: route.model,
    env,
    timeout,
  };
}

interface ReceiptMeta {
  success: boolean;
  sessionId: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  estimatedUsdMicros?: number;
}

/**
 * Parse a JSON string emitted on stdout by tirion.
 * Returns undefined if parsing fails or required fields are missing.
 */
function receiptMetadata(
  stdout: string,
  expectedProvider: string,
  expectedModel: string
): ReceiptMeta | undefined {
  let obj: any;
  try {
    obj = JSON.parse(stdout);
  } catch {
    return undefined;
  }

  // basic shape checks
  if (
    !obj || typeof obj.provider !== "string" ||
    typeof obj.configured_model !== "string" ||
    typeof obj.session_id !== "string"
  )
    return undefined;

  if (obj.provider !== expectedProvider || obj.configured_model !== expectedModel)
    return undefined;

  const sessionId = obj.session_id;
  if (!/^sess_[a-f0-9]{16}$/.test(sessionId)) return undefined;

  const outcome = obj.outcome ?? {};
  const statusCompleted = outcome.status === "completed";
  const complete = obj.incomplete === undefined || obj.incomplete === null || obj.incomplete === false;
  const safe = (value: unknown) => value === undefined || value === false;

  const success =
    obj.schema_version === 1 && obj.exit_code === 0 && statusCompleted && complete &&
    safe(obj.sandbox_degraded) && safe(obj.approval_bypass);

  const meta: ReceiptMeta = {
    success,
    sessionId,
    provider: obj.provider,
    model: obj.configured_model,
  };

  // safe numeric fields
  const safeInt = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
  const usage = obj.usage?.session;

  if (safeInt(usage?.input_tokens) !== undefined) meta.inputTokens = usage.input_tokens;
  if (safeInt(usage?.output_tokens) !== undefined) meta.outputTokens = usage.output_tokens;
  if (safeInt(usage?.estimated_usd_micros) !== undefined) meta.estimatedUsdMicros = usage.estimated_usd_micros;

  return meta;
}

/** Executes a bounded coding session; independent verification determines whether to keep edits. */
export async function runTirion(options: TirionOptions): Promise<TirionReceipt> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  if (options.signal?.aborted) return { status: "cancelled", durationMs: elapsed() };

  let sandbox: LocalSandbox | undefined;
  let supervisor: SubagentSupervisor | undefined;
  let instructionsDirectory: string | undefined;
  try {
    const { root, home, provider, model, env, timeout } = validate(options);
    instructionsDirectory = mkdtempSync(join(home, "worker-instructions-"));
    const instructionsFile = join(instructionsDirectory, "instructions.txt");
    writeFileSync(instructionsFile,
      "You are a coding worker. Use apply_patch to edit only the files named in the task. " +
      "Use the code context supplied in the task. Preserve other behavior and finish after the requested edit. " +
      "An independent verifier tests the changes. Do not access credentials, other files or remote services.",
      { mode: 0o600 });

    sandbox = new LocalSandbox({
      mode: "local",
      root,
      inheritEnv: false,
      confineShell: "required",
      extraWritablePaths: [home],
      maxOutputBytes: 1_000_000,
      network: "egress",
      egressAllowlist: [provider === "ollama" ? "127.0.0.1" : provider === "groq" ? "api.groq.com" : "openrouter.ai"],
      egressAllowedPorts: [provider === "ollama" ? 11434 : 443],
    });
    supervisor = new SubagentSupervisor({
      store: new InMemorySubagentSessionStore(),
      maxConcurrent: 1,
    });
    const profile = createShellSubagentProfile({
      id: "tirion",
      name: "Tirion",
      runtime: "code-agent",
      command: options.executable,
      args: [
        "--cd", root, "--mode", "build", "--access", "workspace",
        "--shell-sandbox", "external", "--prompt", "-", "--format", "result-json",
        "--timeout", String(timeout), "--prompt-permission-mode", "fail-on-ask",
        "--in-process", "--ephemeral", "--allow-tool", "apply_patch",
        "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "6",
        "--instructions-file", instructionsFile,
        "--build-provider-profile", provider, "--build-base-model", model,
        ...(provider === "groq" ? ["--max-output-tokens", "2300"] : []),
      ],
      cwd: root,
      env,
      timeoutMs: (timeout + 5) * 1000,
    });
    const session = await supervisor.start({
      task: "Scoped Tirion edit", sandbox, profile, cwd: root,
      stdin: options.prompt, signal: options.signal, previewChars: 0, traceValueFree: true,
    });
    const finished = await supervisor.wait(session.id);
    const result = finished.result;
    const base: TirionReceipt = { status: "failed", durationMs: elapsed(), omegaSessionId: finished.id };
    if (!result) return { ...base, reason: "supervisor_refused" };
    base.exitCode = result.exitCode;
    const metadata = receiptMetadata(result.stdout, provider, model);
    if (metadata) {
      const { success, ...safeMetadata } = metadata;
      Object.assign(base, safeMetadata);
      if (success && finished.status === "succeeded" && result.exitCode === 0) {
        return { ...base, status: "succeeded" };
      }
    }
    if (finished.status === "cancelled" || options.signal?.aborted) {
      return { ...base, status: "cancelled", reason: "cancelled" };
    }
    if (finished.status === "timed_out" || result.exitCode === 143) {
      return { ...base, status: "timed_out", reason: "timed_out" };
    }
    return { ...base, reason: result.exitCode === 75 ? "provider_unavailable" : "worker_failed" };
  } catch {
    return { status: options.signal?.aborted ? "cancelled" : "failed", durationMs: elapsed(), reason: "worker_error" };
  } finally {
    supervisor?.dispose();
    await sandbox?.dispose();
    if (instructionsDirectory) rmSync(instructionsDirectory, { recursive: true, force: true });
  }
}
