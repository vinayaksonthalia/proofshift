import { spawnSync } from "node:child_process";
import { appendFileSync, lstatSync, mkdtempSync, realpathSync, rmSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { checkOffsetExpression, offsetSpan } from "./offset-expression.ts";
import { evaluateCalendarProposal, type CalendarPolicyReason, type CalendarSpec } from "./calendar-proposal.ts";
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

export type TirionErrorCategory =
  | "rate_limited"
  | "quota_exhausted"
  | "provider_unavailable"
  | "provider_error"
  | "incomplete"
  | "malformed_receipt"
  | "provider_mismatch"
  | "worker_failed";

export interface TirionReceipt {
  status: TirionReceiptStatus;
  durationMs: number;
  provider?: string;
  model?: string;
  effectiveModel?: string;
  sessionId?: string;
  omegaSessionId?: string;
  exitCode?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedUsdMicros?: number;
  reason?: string;
  policyReason?: CalendarPolicyReason;
  errorCategory?: TirionErrorCategory;
  retryAfterMs?: number;
  sandbox?: "omega-confined";
  authoredTest?: "json-proposal-v1";
}

export type TirionFallbackRoute = {
  provider: "openrouter" | "groq";
  model: string;
  apiKey?: string;
};

export type TirionRoute = {
  provider: "ollama" | "groq" | "openrouter";
  model: string;
  apiKey?: string;
  fallback?: TirionFallbackRoute;
  fallbacks?: readonly TirionFallbackRoute[];
};

export interface TirionOptions {
  workspacePath: string;
  tirionHome: string;
  executable: string;
  prompt: string;
  timeoutSeconds?: number;
  /** If supplied, ask Tirion for a proposal and apply only a checked diff to these existing files. */
  patchPaths?: readonly string[];
  regexLine?: { path: string; line: number };
  offsetLine?: { path: string; line: number };
  calendarTest?: CalendarSpec & { path: string; title: string; testFunction: "it" | "test" };
  dayjsTest?: { path: string; title: string; plugin: string; heldOut: readonly string[] };
  testAppend?: { path: string; title: string; heldOutInput: string };
  signal?: AbortSignal;
  route?: TirionRoute;
  /** Require positive effective_model === route.model verification for success (used on failover). */
  requireEffectiveModel?: boolean;
}

export const ALLOWED_FREE_GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
] as const;

/** Routes are explicitly pinned; the Groq route requires an operator-owned free account. */
export function assertFreeRoute(route: TirionRoute): void {
  const allowed: Record<string, readonly string[]> = {
    ollama: ["gemma4:12b-mlx"],
    groq: ALLOWED_FREE_GROQ_MODELS,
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
  if (route.provider !== "ollama" && !route.apiKey?.trim()) {
    throw new Error("API key required");
  }

}

function routeKey(route: { provider: string; model: string }): string {
  return `${route.provider}::${route.model}`;
}

function authorizedFallbackChain(route: TirionRoute): TirionFallbackRoute[] {
  const configured = [
    ...(route.fallback ? [route.fallback] : []),
    ...(route.fallbacks ?? []),
  ];
  const seen = new Set<string>([routeKey(route)]);
  const result: TirionFallbackRoute[] = [];
  for (const candidate of configured) {
    assertFreeRoute(candidate);
    const key = routeKey(candidate);
    if (seen.has(key)) {
      throw new Error("Fallback model must be unique and different from the primary route");
    }
    const groqFallback = route.provider === "groq" &&
      candidate.provider === "groq" &&
      (ALLOWED_FREE_GROQ_MODELS as readonly string[]).includes(candidate.model);
    const freeRouterFallback = candidate.provider === "openrouter" && candidate.model.endsWith(":free");
    if (!groqFallback && !freeRouterFallback) {
      throw new Error("Fallback model must be explicitly free and authorized");
    }
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

export function workerRouteForAttempt(
  route: TirionRoute,
  previous?: TirionReceipt | readonly TirionReceipt[],
): TirionRoute | undefined {
  const hasFallbacks = Boolean(route.fallback || route.fallbacks?.length);
  if (!hasFallbacks || !previous) return route;

  if (Array.isArray(previous)) {
    if (!previous.length) return route;
    const last = previous[previous.length - 1];
    const hasUnavailability = previous.some(item => item.reason === "provider_unavailable");
    if (!hasUnavailability) {
      const configured = [
        ...(route.fallback ? [route.fallback] : []),
        ...(route.fallbacks ?? []),
      ];
      const matched = last.provider && last.model
        ? configured.find(fb => fb.provider === last.provider && fb.model === last.model)
        : undefined;
      return matched ? authorizedFallbackChain(route).find(fb => routeKey(fb) === routeKey(matched)) : route;
    }
    const chain = authorizedFallbackChain(route);
    const unavailable = new Set(
      previous
        .filter(item => item.reason === "provider_unavailable")
        .map(item => routeKey({ provider: item.provider ?? route.provider, model: item.model ?? route.model })),
    );
    const candidates: TirionRoute[] = [route, ...chain];
    return candidates.find(candidate => !unavailable.has(routeKey(candidate)));
  }

  if (previous.reason === "provider_unavailable") {
    const chain = authorizedFallbackChain(route);
    const failedKey = routeKey({ provider: previous.provider ?? route.provider, model: previous.model ?? route.model });
    const candidates: TirionRoute[] = [route, ...chain];
    return candidates.find(candidate => routeKey(candidate) !== failedKey);
  }
  const configured = [
    ...(route.fallback ? [route.fallback] : []),
    ...(route.fallbacks ?? []),
  ];
  const matched = previous.provider && previous.model
    ? configured.find(fb => fb.provider === previous.provider && fb.model === previous.model)
    : undefined;
  return matched ? authorizedFallbackChain(route).find(fb => routeKey(fb) === routeKey(matched)) : route;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_SAME_ROUTE_WAIT_MS = 65_000;

/** How long to wait before retrying the route that just failed. Other routes have their own limits. */
export function workerRetryDelayMs(route: TirionRoute, previous?: TirionReceipt): number {
  if (previous?.reason !== "provider_unavailable" ||
      previous.provider !== route.provider || previous.model !== route.model) return 0;
  // Providers do not always say when a per-minute limit clears.
  const waitMs = previous.retryAfterMs ?? (previous.errorCategory === "rate_limited" ? RATE_LIMIT_WINDOW_MS : 0);
  return Math.min(waitMs, MAX_SAME_ROUTE_WAIT_MS);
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
  assertFreeRoute(route);
  const requiresKey = route.provider !== "ollama";

  const env: Record<string, string> = {
    HOME: home,
    TIRION_HOME: home,
    // The sandbox makes only the workspace and this home writable.
    TMPDIR: home,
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
  effectiveModel?: string;
  inputTokens?: number;
  outputTokens?: number;
  estimatedUsdMicros?: number;
}

function parseReceiptJson(stdout: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Verify strict receipt metadata from a parsed Tirion result-json object.
 * Returns undefined if required identity fields are missing or mismatched.
 */
function receiptMetadata(
  obj: Record<string, unknown> | undefined,
  expectedProvider: string,
  expectedModel: string,
  outerSandboxVerified = false,
  requireEffectiveModel = false
): ReceiptMeta | undefined {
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

  const outcome = obj.outcome && typeof obj.outcome === "object" && !Array.isArray(obj.outcome)
    ? (obj.outcome as Record<string, unknown>)
    : {};
  const statusCompleted = outcome.status === "completed";
  const complete = obj.incomplete === undefined || obj.incomplete === null || obj.incomplete === false;
  const safe = (value: unknown) => value === undefined || value === false;

  const effectiveModel = typeof obj.effective_model === "string" ? obj.effective_model : undefined;
  const effectiveModelValid = requireEffectiveModel
    ? effectiveModel === expectedModel
    : obj.effective_model === undefined || effectiveModel === expectedModel;

  const usageObj = obj.usage && typeof obj.usage === "object" && !Array.isArray(obj.usage)
    ? (obj.usage as Record<string, unknown>)
    : undefined;
  const sessionUsage = usageObj?.session && typeof usageObj.session === "object" && !Array.isArray(usageObj.session)
    ? (usageObj.session as Record<string, unknown>)
    : undefined;
  const requests = Array.isArray(sessionUsage?.provider_requests) ? sessionUsage.provider_requests : undefined;
  const servedModelsValid = !requests || requests.every(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const req = entry as Record<string, unknown>;
    return (req.served_model === undefined || req.served_model === expectedModel) &&
      (req.requested_model === undefined || req.requested_model === expectedModel) &&
      (req.requested_provider === undefined || req.requested_provider === expectedProvider);
  });

  const success =
    obj.schema_version === 1 && obj.exit_code === 0 && statusCompleted && complete &&
    effectiveModelValid && servedModelsValid &&
    (safe(obj.sandbox_degraded) || outerSandboxVerified && obj.sandbox_degraded === true) && safe(obj.approval_bypass);

  const meta: ReceiptMeta = {
    success,
    sessionId,
    provider: obj.provider,
    model: obj.configured_model,
    ...(effectiveModel === expectedModel ? { effectiveModel } : {}),
  };

  // safe numeric fields
  const safeInt = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

  if (safeInt(sessionUsage?.input_tokens) !== undefined) meta.inputTokens = sessionUsage!.input_tokens as number;
  if (safeInt(sessionUsage?.output_tokens) !== undefined) meta.outputTokens = sessionUsage!.output_tokens as number;
  if (safeInt(sessionUsage?.estimated_usd_micros) !== undefined) meta.estimatedUsdMicros = sessionUsage!.estimated_usd_micros as number;

  return meta;
}

const MAX_RETRY_AFTER_MS = 120_000;

function parseRetryAfterMs(text: string): number | undefined {
  const retryAfter = /retry[-_ ]after\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?/i.exec(text)
    ?? /try again in\s*(\d+(?:\.\d+)?)\s*(ms|s|m)\b/i.exec(text);
  if (!retryAfter) return undefined;
  const amount = Number(retryAfter[1]);
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  const unit = (retryAfter[2] ?? "s").toLowerCase();
  const ms = unit === "ms" ? amount : unit === "m" ? amount * 60_000 : amount * 1000;
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(ms));
}

function classifyWorkerFailure(
  exitCode: number | undefined,
  parsed: Record<string, unknown> | undefined,
  stderr: string,
  expectedProvider: string,
  expectedModel: string
): { reason: "provider_unavailable" | "worker_failed"; errorCategory: TirionErrorCategory; retryAfterMs?: number } {
  const exitClassification = typeof parsed?.exit_classification === "string" ? parsed.exit_classification : undefined;
  const outcomeObj = parsed?.outcome && typeof parsed.outcome === "object" && !Array.isArray(parsed.outcome)
    ? (parsed.outcome as Record<string, unknown>)
    : undefined;
  const outcomeReason = typeof outcomeObj?.reason === "string" ? outcomeObj.reason : "";
  const errorField = typeof parsed?.error === "string"
    ? parsed.error
    : parsed?.error && typeof parsed.error === "object"
      ? JSON.stringify(parsed.error)
      : "";
  const stderrErrorLines = stderr.split(/\r?\n/).filter(line => /^error:\s*/i.test(line.trim())).join(" ");
  const signalText = `${outcomeReason} ${errorField} ${stderrErrorLines}`.slice(0, 1024);
  const retryAfterMs = parseRetryAfterMs(signalText);
  const withRetry = (category: TirionErrorCategory, unavailable: boolean) => ({
    reason: unavailable ? "provider_unavailable" as const : "worker_failed" as const,
    errorCategory: category,
    ...(unavailable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });

  if (parsed && (
    (typeof parsed.provider === "string" && parsed.provider !== expectedProvider) ||
    (typeof parsed.configured_model === "string" && parsed.configured_model !== expectedModel) ||
    (typeof parsed.effective_model === "string" && parsed.effective_model !== expectedModel)
  )) {
    return withRetry("provider_mismatch", false);
  }
  if (exitCode === 75) return withRetry("provider_unavailable", true);
  if (exitClassification === "rate_limit" || exitClassification === "rate_limited") {
    return withRetry("rate_limited", true);
  }
  if (exitClassification === "provider_unavailable") {
    return withRetry("provider_unavailable", true);
  }
  if (/\b(?:400|401|403|404)\b|invalid_request|authentication|unauthorized|forbidden|api key/i.test(signalText)) {
    return withRetry("provider_error", false);
  }
  if (/tokens per day|requests per day|\btpd\b|\brpd\b|quota_exhausted|insufficient_quota|quota exceeded/i.test(signalText)) {
    return withRetry("quota_exhausted", true);
  }
  if (/\b429\b|rate[-_ ]limit|too many requests|tokens per minute|requests per minute/i.test(signalText)) {
    return withRetry("rate_limited", true);
  }
  if (/\b(?:502|503|504|529)\b|service unavailable|temporarily unavailable|overloaded|connection lost|connection reset|unreachable/i.test(signalText)) {
    return withRetry("provider_unavailable", true);
  }
  if (exitClassification === "incomplete") return withRetry("incomplete", false);
  if (!parsed) return withRetry("malformed_receipt", false);
  return withRetry("worker_failed", false);
}

const gitEnv = { PATH: "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };

function safePath(path: string): boolean {
  return Boolean(path) && !/[\\\0\r\n]/.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

function trackedFile(root: string, path: string): string {
  if (!safePath(path)) throw new Error("Invalid editable path");
  let current = root;
  for (const component of path.split("/")) {
    current = join(current, component);
    if (lstatSync(current).isSymbolicLink()) throw new Error("Symlink edit refused");
  }
  const check = spawnSync("/usr/bin/git", ["ls-files", "--stage", "--", path], {
    cwd: root, env: gitEnv, timeout: 5000, encoding: "utf8",
  });
  if (!lstatSync(current).isFile() || check.status !== 0 || !/^100(?:644|755) [0-9a-f]{40} 0\t/.test(check.stdout)) {
    throw new Error("Editable path must be tracked and regular");
  }
  return current;
}

function appendGeneratedTest(root: string, spec: NonNullable<TirionOptions["testAppend"]>, answer: unknown): boolean {
  if (typeof answer !== "string" || Buffer.byteLength(answer) > 1024) return false;
  const text = answer.trim();
  const json = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/.exec(text)?.[1] ?? text;
  let proposal: unknown;
  try {
    proposal = JSON.parse(json);
  } catch {
    return false;
  }
  if (typeof proposal !== "object" || proposal === null || Array.isArray(proposal)) return false;
  const { input, expected } = proposal as Record<string, unknown>;
  if (Object.keys(proposal).length !== 2 || typeof input !== "string" || input.length > 100 ||
      !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?: *[a-z]+)?$/i.test(input) ||
      input.toLowerCase().replaceAll(" ", "") === spec.heldOutInput.toLowerCase().replaceAll(" ", "") ||
      typeof expected !== "number" || !Number.isFinite(expected)) return false;
  const path = trackedFile(root, spec.path);
  const source = readFileSync(path, "utf8");
  if (!source.endsWith("\n") || source.includes(JSON.stringify(spec.title)) || source.includes("'" + spec.title + "'")) return false;
  const expectedLiteral = Object.is(expected, -0) ? "-0" : String(expected);
  appendFileSync(path, "\n" + [
    `it(${JSON.stringify(spec.title)}, () => {`,
    `  expect(parse(${JSON.stringify(input)})).toBe(${expectedLiteral});`,
    "});",
    "",
  ].join("\n"));
  return true;
}

function appendCalendarTest(
  root: string,
  spec: NonNullable<TirionOptions["calendarTest"]>,
  answer: unknown,
): { applied: boolean; policyReason?: CalendarPolicyReason } {
  const { proposal, reason } = evaluateCalendarProposal(answer, spec);
  if (!proposal) return { applied: false, ...(reason ? { policyReason: reason } : {}) };
  const path = trackedFile(root, spec.path);
  const source = readFileSync(path, "utf8");
  if (!source.endsWith("\n") || source.includes(JSON.stringify(spec.title)) || source.includes("'" + spec.title + "'")) {
    return { applied: false };
  }
  appendFileSync(path, "\n" + [
    `${spec.testFunction}(${JSON.stringify(spec.title)}, ${proposal.async ? "async " : ""}() => {`,
    ...proposal.statements.map(line => "  " + line),
    "});",
    "",
  ].join("\n"));
  return { applied: true };
}

function dayjsCaseKey(statement: string): string {
  const m = /^expect\((.+)\)\.(?:toBe|toBeNull)\(/.exec(statement);
  return (m ? m[1] : statement).replaceAll(/\s+/g, "");
}

export function evaluateDayjsProposal(
  answer: unknown,
  heldOut: readonly string[],
): { statement?: string; policyReason?: CalendarPolicyReason } {
  if (typeof answer !== "string" || Buffer.byteLength(answer) > 2048) {
    return { policyReason: "answer_not_string_or_oversized" };
  }
  const text = answer.trim();
  const fenced = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/.exec(text)?.[1] ?? text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fenced);
  } catch {
    return { policyReason: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { policyReason: "invalid_shape" };
  }
  const rec = parsed as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (!Object.hasOwn(rec, "assertion") || keys.some(k => k !== "assertion" && k !== "note")) {
    return { policyReason: "invalid_shape" };
  }
  if (typeof rec.assertion !== "string") {
    return { policyReason: "invalid_shape" };
  }
  const stmt = rec.assertion.trim();
  if (stmt.length > 350 || !/^[A-Za-z0-9_'".,:/{}\[\]\s+()-]+;?$/.test(stmt) || stmt.includes("//") || stmt.includes("/*")) {
    return { policyReason: "disallowed_api" };
  }
  const body = stmt.endsWith(";") ? stmt.slice(0, -1) : stmt;
  const validPrefix =
    body.startsWith("expect(dayjs(") ||
    body.startsWith("expect(dayjs.utc(") ||
    body.startsWith("expect(dayjs.duration(") ||
    body.startsWith("expect(dayjs.max(") ||
    body.startsWith("expect(dayjs.min(");
  const matcherIdx = body.lastIndexOf(").toBe(") >= 0 ? body.lastIndexOf(").toBe(") : body.lastIndexOf(").toBeNull(");
  if (!validPrefix || matcherIdx < 0 || !body.endsWith(")")) {
    return { policyReason: "disallowed_api" };
  }
  const matcherArgs = body.slice(matcherIdx + (body.slice(matcherIdx).startsWith(").toBeNull(") ? ").toBeNull(".length : ").toBe(".length), -1);
  if (/[;{}]/.test(matcherArgs)) {
    return { policyReason: "disallowed_api" };
  }
  // Verify parentheses balance without backtracking regexes.
  let depth = 0;
  for (const ch of body) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth < 0) return { policyReason: "disallowed_api" };
  }
  if (depth !== 0) {
    return { policyReason: "disallowed_api" };
  }
  if (/eval|Function|process|require|import|global|__proto__|constructor|prototype|Date\.now/.test(stmt)) {
    return { policyReason: "disallowed_api" };
  }
  const normalized = stmt.endsWith(";") ? stmt : `${stmt};`;
  const key = dayjsCaseKey(normalized);
  if (heldOut.some(h => dayjsCaseKey(h) === key)) {
    return { policyReason: "held_out_overlap" };
  }
  return { statement: normalized };
}

function appendDayjsTest(
  root: string,
  spec: NonNullable<TirionOptions["dayjsTest"]>,
  answer: unknown,
): { applied: boolean; policyReason?: CalendarPolicyReason } {
  const { statement, policyReason } = evaluateDayjsProposal(answer, spec.heldOut);
  if (!statement) return { applied: false, ...(policyReason ? { policyReason } : {}) };
  const path = trackedFile(root, spec.path);
  const source = readFileSync(path, "utf8");
  if (!source.endsWith("\n") || source.includes(JSON.stringify(spec.title)) || source.includes("'" + spec.title + "'")) {
    return { applied: false };
  }
  const extra = spec.plugin === "calendar" && !source.includes("plugin/utc")
    ? "\nimport _fgUtc from '../../src/plugin/utc'\ndayjs.extend(_fgUtc)\n"
    : "";
  const body = spec.plugin === "calendar"
    ? `  const _fgPrevLocale = dayjs.locale()\n  dayjs.locale('en')\n  try {\n    ${statement}\n  } finally {\n    dayjs.locale(_fgPrevLocale)\n  }`
    : spec.plugin === "customParseFormat"
      ? `  jest.resetModules()\n  const _fgD = require('../../src')\n  const _fgP = require('../../src/plugin/customParseFormat')\n  const dayjs = _fgD.default || _fgD\n  dayjs.extend(_fgP.default || _fgP)\n  ${statement}`
      : `  ${statement}`;
  appendFileSync(path, `${extra}\nit(${JSON.stringify(spec.title)}, () => {\n${body}\n})\n`);
  return { applied: true };
}

function replaceGeneratedOffset(root: string, spec: NonNullable<TirionOptions["offsetLine"]>, answer: unknown): boolean {
  if (typeof answer !== "string" || Buffer.byteLength(answer) > 512) return false;
  const path = trackedFile(root, spec.path);
  const lines = readFileSync(path, "utf8").split("\n");
  const original = lines[spec.line - 1];
  if (original === undefined) return false;
  const span = offsetSpan(original);
  const text = answer.trim();
  const expression = (/^```(?:js|javascript|ts|typescript)?\r?\n([^\r\n]+)\r?\n```$/.exec(text)?.[1] ?? text).trim();
  if (!span || !checkOffsetExpression(expression, span.operand)?.passed) return false;
  lines[spec.line - 1] = span.prefix + "(" + expression + ")" + span.suffix;
  writeFileSync(path, lines.join("\n"));
  return true;
}

function replaceGeneratedRegex(root: string, spec: NonNullable<TirionOptions["regexLine"]>, answer: unknown): boolean {
  if (typeof answer !== "string" || Buffer.byteLength(answer) > 512) return false;
  const line = answer.trim();
  const path = trackedFile(root, spec.path);
  const lines = readFileSync(path, "utf8").split("\n");
  const original = /^(\s*)\/\^\(\?<value>-\?\\d\*\\\.\?\\d\+\)( \*\(\?<unit>[a-z?|]+\)\?\$\/i\.exec\()$/.exec(lines[spec.line - 1]);
  if (!original) return false;
  const prefix = "/^(?<value>-?(?:";
  const suffix = "))" + original[2];
  if (!line.startsWith(prefix) || !line.endsWith(suffix)) return false;
  const numeric = line.slice(prefix.length, -suffix.length).replaceAll("[0-9]", "\\d");
  const branches = numeric.split("|");
  if (branches.length !== 2 || !branches.includes("\\.\\d+") || !branches.includes("\\d+(?:\\.\\d+)?")) return false;
  lines[spec.line - 1] = original[1] + line;
  writeFileSync(path, lines.join("\n"));
  return true;
}

function applyGeneratedPatch(
  root: string,
  home: string,
  paths: readonly string[],
  answer: unknown
): boolean {
  try {
    if (!paths.length || new Set(paths).size !== paths.length || paths.some(path => !safePath(path))) return false;
    if (typeof answer !== "string" || Buffer.byteLength(answer) > 60_000) return false;
    const text = answer.trimEnd();
    const fenced = /^```diff\r?\n([\s\S]+)\r?\n```$/.exec(text);
    const patch = (fenced ? fenced[1] : text) + "\n";
    if (!patch.startsWith("diff --git ") || /^(?:old mode|new mode|new file mode|deleted file mode|rename from|rename to|copy from|copy to|GIT binary patch|Binary files) /m.test(patch)) return false;

    const env = { ...gitEnv, HOME: home };
    const opts = {
      cwd: root,
      env,
      input: patch,
      timeout: 10000,
      maxBuffer: 1_000_000,
    };

    // Step 1: git apply --numstat -z to list affected files
    const numstat = spawnSync(
      "git",
      ["apply", "--recount", "--numstat", "-z", "-"],
      opts
    );
    if (numstat.status !== 0) return false;

    // Parse NUL‑separated output: <added>\t<removed>\t<path>\0
    const output = numstat.stdout.toString("utf8");
    if (!output.endsWith("\0")) return false;
    const entries = output.slice(0, -1).split("\0");
    const affected = new Set<string>();
    for (const entry of entries) {
      const match = /^(\d+)\t(\d+)\t([^\t\n]+)$/.exec(entry);
      if (!match || !paths.includes(match[3])) return false;
      affected.add(match[3]);
    }
    if (!affected.size) return false;
    for (const path of affected) trackedFile(root, path);

    // Step 2: dry‑run check
    const checkRun = spawnSync("/usr/bin/git", ["apply", "--recount", "--check", "-"], opts);
    if (checkRun.status !== 0) return false;

    // Step 3: apply patch
    const applyRun = spawnSync("/usr/bin/git", ["apply", "--recount", "-"], opts);
    return applyRun.status === 0;
  } catch {
    return false;
  }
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
    const assertion = options.testAppend !== undefined || options.calendarTest !== undefined || options.dayjsTest !== undefined;
    const sourceLine = options.regexLine !== undefined || options.offsetLine !== undefined;
    const proposal = options.patchPaths !== undefined || assertion || sourceLine;
    writeFileSync(instructionsFile,
      (assertion ? "Return only the JSON regression proposal. Do not call tools or edit files. " :
       sourceLine ? "Return only the requested source code. Do not use tools, fences or explanations. " :
       proposal ? "You are a coding worker. Return a valid git unified diff starting with diff --git only. No explanation. " :
        "You are a coding worker. Use apply_patch to edit only the files named in the task. ") +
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
        "--cd", root, "--mode", proposal ? "ask" : "build", "--access", "workspace",
        "--shell-sandbox", provider === "ollama" ? "required" : "external", "--prompt", "-", "--format", "result-json",
        "--timeout", String(timeout), "--prompt-permission-mode", "fail-on-ask",
        "--in-process", "--ephemeral", ...(proposal ? ["--deny-tool", "*"] : ["--allow-tool", "apply_patch"]),
        "--no-subagents", "--no-memory-auto-save", "--max-model-requests", proposal ? "1" : "6",
        "--instructions-file", instructionsFile,
        "--build-provider-profile", provider, "--build-base-model", model,
        ...(provider === "groq" ? ["--reasoning-effort", "low", "--max-output-tokens", model === "openai/gpt-oss-120b" ? "2300" : (assertion || sourceLine) ? "1400" : "1800"] : []),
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
    const confinement = sandbox.describeConfinement();
    const outerSandboxVerified = confinement.shell.writeConfinement === "enforced" && confinement.network?.enforcement === "enforced";
    const parsed = parseReceiptJson(result.stdout);
    const metadata = receiptMetadata(parsed, provider, model, proposal && outerSandboxVerified, options.requireEffectiveModel === true);
    if (outerSandboxVerified) base.sandbox = "omega-confined";
    if (metadata) {
      const { success, ...safeMetadata } = metadata;
      Object.assign(base, safeMetadata);
      if (success && outerSandboxVerified && finished.status === "succeeded" && result.exitCode === 0) {
        if (proposal) {
          const answer: unknown = parsed?.final_text;
          let policyReason: CalendarPolicyReason | undefined;
          let applied: boolean;
          if (options.testAppend) {
            applied = appendGeneratedTest(root, options.testAppend, answer);
          } else if (options.calendarTest) {
            const calendarResult = appendCalendarTest(root, options.calendarTest, answer);
            applied = calendarResult.applied;
            policyReason = calendarResult.policyReason;
          } else if (options.dayjsTest) {
            const dayjsResult = appendDayjsTest(root, options.dayjsTest, answer);
            applied = dayjsResult.applied;
            policyReason = dayjsResult.policyReason;
          } else if (options.regexLine) {
            applied = replaceGeneratedRegex(root, options.regexLine, answer);
          } else if (options.offsetLine) {
            applied = replaceGeneratedOffset(root, options.offsetLine, answer);
          } else {
            applied = applyGeneratedPatch(root, home, options.patchPaths!, answer);
          }
          if (!applied) {
            return {
              ...base,
              reason: assertion ? "assertion_policy_rejected" : "invalid_patch",
              ...(policyReason ? { policyReason } : {}),
            };
          }
        }
        return { ...base, status: "succeeded", ...(assertion ? { authoredTest: "json-proposal-v1" } : {}) };
      }
    }
    if (finished.status === "cancelled" || options.signal?.aborted) {
      return { ...base, status: "cancelled", reason: "cancelled" };
    }
    if (finished.status === "timed_out" || result.exitCode === 143) {
      return { ...base, status: "timed_out", reason: "timed_out" };
    }
    return { ...base, ...classifyWorkerFailure(result.exitCode, parsed, result.stderr ?? "", provider, model) };
  } catch {
    return { status: options.signal?.aborted ? "cancelled" : "failed", durationMs: elapsed(), reason: "worker_error" };
  } finally {
    supervisor?.dispose();
    await sandbox?.dispose();
    if (instructionsDirectory) rmSync(instructionsDirectory, { recursive: true, force: true });
  }
}
