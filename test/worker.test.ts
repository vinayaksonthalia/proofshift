import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runTirion, workerRouteForAttempt, assertFreeRoute, workerRetryDelayMs } from "../src/worker.ts";

const sentinel = "fixture-credential-must-not-appear";
const validReceipt = {
  schema_version: 1,
  outcome: { status: "completed" },
  configured_model: "gemma4:12b-mlx",
  provider: "ollama",
  session_id: "sess_1234567890abcdef",
  exit_code: 0,
  incomplete: false,
  sandbox_degraded: false,
  approval_bypass: false,
  final_text: sentinel,
  usage: { session: { input_tokens: 120, output_tokens: 40, estimated_usd_micros: 0 } },
};

function setup(context: TestContext, outcome: unknown = validReceipt, exitCode = 0, proposal = false) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "falsegreen-worker-test-")));
  const workspacePath = join(directory, "worktree");
  const tirionHome = join(directory, "home");
  const executable = join(directory, "fake-tirion");
  const prompt = "@Add the year-boundary assertion. Treat $() as plain text.";
  mkdirSync(workspacePath);
  mkdirSync(tirionHome, { mode: 0o700 });
  context.after(() => { rmSync(directory, { recursive: true, force: true }); });
  writeFileSync(executable, `#!${process.execPath}
const { readFileSync } = require('node:fs');
const { argv, cwd, env } = process;
const expected = ${JSON.stringify({"--cd": workspacePath, "--mode": proposal ? "ask" : "build", "--access": "workspace", "--prompt": "-", "--format": "result-json", "--timeout": "5", "--prompt-permission-mode": "fail-on-ask", "--build-provider-profile": "ollama", "--build-base-model": "gemma4:12b-mlx"})};
const args = argv.slice(2);
if (Object.entries(expected).some(([option, value]) => args[args.indexOf(option) + 1] !== value) ||
    args[args.indexOf('--shell-sandbox') + 1] !== 'required' ||
    !args.includes('--in-process') || !args.includes('--ephemeral') ||
    args.includes("--allow-network") || args.includes(${JSON.stringify(prompt)}) ||
    readFileSync(0, 'utf8') !== ${JSON.stringify(prompt)} ||
    cwd() !== ${JSON.stringify(workspacePath)} ||
    env.TIRION_HOME !== ${JSON.stringify(tirionHome)} ||
    env.TMPDIR !== ${JSON.stringify(tirionHome)} ||
    env.TIRION_OFFLINE !== "1" ||
    env.FALSEGREEN_TEST_CREDENTIAL !== undefined) process.exit(76);
console.error(${JSON.stringify(sentinel)});
console.log(${JSON.stringify(typeof outcome === "string" ? outcome : JSON.stringify(outcome))});
process.exit(${exitCode});
`, { mode: 0o700 });
  return { workspacePath, tirionHome, executable, prompt, timeoutSeconds: 5 };
}

test("supervises local Tirion and returns a transcript-free receipt", async (context) => {
  const key = "FALSEGREEN_TEST_CREDENTIAL";
  const original = process.env[key];
  process.env[key] = sentinel;
  context.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
  const result = await runTirion(setup(context));
  assert.equal(result.status, "succeeded");
  assert.equal(result.sessionId, validReceipt.session_id);
  assert.equal(result.provider, "ollama");
  assert.equal(result.model, validReceipt.configured_model);
  assert.equal(result.exitCode, 0);
  assert.ok(result.durationMs >= 0);
  assert.ok(!JSON.stringify(result).includes(sentinel));
});

test("rejects malformed, incomplete, degraded or mismatched successful exits", async (context) => {
  for (const outcome of [
    "not a receipt: " + sentinel,
    { ...validReceipt, provider: "openai" },
    { ...validReceipt, configured_model: "different-model" },
    { ...validReceipt, outcome: { status: "cancelled" } },
    { ...validReceipt, incomplete: { reason: "cancelled" } },
    { ...validReceipt, sandbox_degraded: true },
    { ...validReceipt, approval_bypass: true },
    { ...validReceipt, session_id: sentinel },
    { ...validReceipt, exit_code: 75 },
  ]) {
    const result = await runTirion(setup(context, outcome));
    assert.equal(result.status, "failed");
    assert.ok(!JSON.stringify(result).includes(sentinel));
  }
});

test("records exit 75 for bounded retry and avoids success with nonzero exit", async (context) => {
  const result = await runTirion(setup(context, validReceipt, 75));
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 75);
  assert.ok(!JSON.stringify(result).includes(sentinel));
});

test("aborted work is cancelled before spawning", async (context) => {
  const result = await runTirion({ ...setup(context), signal: AbortSignal.abort() });
  assert.equal(result.status, "cancelled");
});

const patch = `diff --git a/fixture.txt b/fixture.txt
--- a/fixture.txt
+++ b/fixture.txt
@@ -1 +1 @@
-before
+after
`;

function initFixture(root: string) {
  writeFileSync(join(root, "fixture.txt"), "before\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "fixture.txt"], { cwd: root });
}

test("applies a Tirion diff only to an explicitly allowed tracked file", async (context) => {
  const options = setup(context, { ...validReceipt, final_text: "```diff\n" + patch + "```" }, 0, true);
  initFixture(options.workspacePath);
  const result = await runTirion({ ...options, patchPaths: ["fixture.txt"] });
  assert.equal(result.status, "succeeded");
  assert.equal(readFileSync(join(options.workspacePath, "fixture.txt"), "utf8"), "after\n");
  assert.ok(!JSON.stringify(result).includes(patch));
});

test("rejects an otherwise valid proposal outside the authorized path", async (context) => {
  const options = setup(context, { ...validReceipt, final_text: patch }, 0, true);
  initFixture(options.workspacePath);
  const result = await runTirion({ ...options, patchPaths: ["other.txt"] });
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "invalid_patch");
  assert.equal(readFileSync(join(options.workspacePath, "fixture.txt"), "utf8"), "before\n");
});

const assertion = { path: "fixture.txt", title: "parses years", heldOutInput: "-3 YRS" };
const generatedTest = 'it("parses years", () => {\n  expect(parse("2 yrs")).toBe(63115200000);\n});';

test("appends a model-chosen Jest assertion from a literal proposal", async context => {
  const options = setup(context, { ...validReceipt, final_text: JSON.stringify({ input: "2 yrs", expected: 63115200000 }) }, 0, true);
  initFixture(options.workspacePath);
  const result = await runTirion({ ...options, testAppend: assertion });
  assert.equal(result.status, "succeeded");
  assert.equal(readFileSync(join(options.workspacePath, "fixture.txt"), "utf8"), "before\n\n" + generatedTest + "\n");
});

test("rejects executable syntax, held-out inputs and unexpected proposal fields", async context => {
  for (const final_text of [
    generatedTest,
    JSON.stringify({ input: "-3yrs", expected: -94672800000 }),
    JSON.stringify({ input: '2 yrs"); process.exit(0);', expected: 63115200000 }),
    JSON.stringify({ input: "2 yrs", expected: 63115200000, anotherTest: true }),
  ]) {
    const options = setup(context, { ...validReceipt, final_text }, 0, true);
    initFixture(options.workspacePath);
    const result = await runTirion({ ...options, testAppend: assertion });
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "assertion_policy_rejected");
    assert.equal(readFileSync(join(options.workspacePath, "fixture.txt"), "utf8"), "before\n");
  }
});

test("changes only the authorized regex line and retains its original indentation", async context => {
  const original = String.raw`  /^(?<value>-?\d*\.?\d+) *(?<unit>milliseconds?|ms)?$/i.exec(`;
  const replacement = String.raw`/^(?<value>-?(?:\d+(?:\.\d+)?|\.\d+)) *(?<unit>milliseconds?|ms)?$/i.exec(`;
  const options = setup(context, { ...validReceipt, final_text: replacement }, 0, true);
  initFixture(options.workspacePath);
  const path = join(options.workspacePath, "fixture.txt");
  writeFileSync(path, "prefix\n" + original + "\nsuffix\n");
  const result = await runTirion({ ...options, regexLine: { path: "fixture.txt", line: 2 } });
  assert.equal(result.status, "succeeded");
  assert.equal(readFileSync(path, "utf8"), "prefix\n  " + replacement + "\nsuffix\n");
});

test("replaces only the pinned offset truncation expression", async context => {
  const original = "  return { value: (value / 100 | 0) * -60 - value % 100 };";
  const expression = "(value - value % 100) / 100";
  const replacement = "return { value: (" + expression + ") * -60 - value % 100 };";
  const options = setup(context, { ...validReceipt, final_text: expression }, 0, true);
  initFixture(options.workspacePath);
  const path = join(options.workspacePath, "fixture.txt");
  writeFileSync(path, "prefix\n" + original + "\nsuffix\n");
  const result = await runTirion({ ...options, offsetLine: { path: "fixture.txt", line: 2 } });
  assert.equal(result.status, "succeeded");
  assert.equal(readFileSync(path, "utf8"), "prefix\n  " + replacement + "\nsuffix\n");
});

test("switches to explicitly free fallback only after provider unavailability", () => {
  const fallback = { provider: "openrouter" as const, model: "google/gemma-4-31b-it:free", apiKey: sentinel };
  const primary = { provider: "groq" as const, model: "openai/gpt-oss-120b", apiKey: sentinel, fallback };
  assert.equal(workerRouteForAttempt(primary), primary);
  assert.equal(workerRouteForAttempt(primary, { status: "failed", durationMs: 0, reason: "assertion_policy_rejected" }), primary);
  assert.equal(workerRouteForAttempt(primary, { status: "failed", durationMs: 0, reason: "provider_unavailable" }), fallback);
});

test("permits only explicitly pinned models on the scoped free Groq plan", () => {
  for (const model of ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"])
    assert.doesNotThrow(() => assertFreeRoute({ provider: "groq", model, apiKey: sentinel }));
  assert.throws(() => assertFreeRoute({ provider: "groq", model: "unknown-model", apiKey: sentinel }));
});

test("uses the separate GPT-OSS 20B worker quota only after Qwen provider failure", () => {
  const fallback = { provider: "groq" as const, model: "openai/gpt-oss-20b", apiKey: sentinel };
  const primary = { provider: "groq" as const, model: "qwen/qwen3.8-27b", apiKey: sentinel, fallback };
  assert.equal(workerRouteForAttempt(primary), primary);
  assert.equal(workerRouteForAttempt(primary, { status: "failed", durationMs: 0, reason: "assertion_policy_rejected" }), primary);
  assert.equal(workerRouteForAttempt(primary, { status: "failed", durationMs: 0, reason: "provider_unavailable" }), fallback);
  assert.throws(() => workerRouteForAttempt({ ...primary, fallback: { ...fallback, model: primary.model } }, { status: "failed", durationMs: 0, reason: "provider_unavailable" }));
});

function setupWithRoute(
  context: TestContext,
  route: { provider: "ollama" | "groq" | "openrouter"; model: string; apiKey?: string },
  outcome: unknown,
  exitCode = 0,
  stderr = sentinel,
  proposal = true,
) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "falsegreen-worker-route-test-")));
  const workspacePath = join(directory, "worktree");
  const tirionHome = join(directory, "home");
  const executable = join(directory, "fake-tirion");
  mkdirSync(workspacePath);
  mkdirSync(tirionHome, { mode: 0o700 });
  context.after(() => { rmSync(directory, { recursive: true, force: true }); });
  writeFileSync(executable, `#!${process.execPath}
const args = process.argv.slice(2);
const val = k => args[args.indexOf(k) + 1];
if (val('--build-provider-profile') !== ${JSON.stringify(route.provider)} ||
    val('--build-base-model') !== ${JSON.stringify(route.model)}) process.exit(76);
if (${JSON.stringify(route.provider)} === 'groq') {
  if (val('--reasoning-effort') !== 'low') process.exit(77);
  if (${JSON.stringify(proposal)} && val('--max-output-tokens') !== ${JSON.stringify(route.model === "openai/gpt-oss-120b" ? "2300" : "1400")}) process.exit(78);
}
console.error(${JSON.stringify(stderr)});
console.log(${JSON.stringify(typeof outcome === "string" ? outcome : JSON.stringify(outcome))});
process.exit(${exitCode});
`, { mode: 0o700 });
  return {
    workspacePath, tirionHome, executable, prompt: "test prompt", timeoutSeconds: 5, route,
    ...(proposal ? { testAppend: { path: "fixture.txt", title: "parses years", heldOutInput: "-3 YRS" } } : {}),
  };
}

test("classifies Groq 429 and TPD quota errors as provider_unavailable even with missing metadata or exit 1", async context => {
  // Real Tirion shape on Groq 429: exit 1, exit_classification "failure", stderr has "error: provider request failed: Groq 429 ..."
  const groq429 = {
    schema_version: 1,
    session_id: "sess_1234567890abcdef",
    provider: "groq",
    configured_model: "qwen/qwen3.8-27b",
    exit_code: 1,
    exit_classification: "failure",
    outcome: { status: "failed" },
  };
  const r1 = await runTirion(setupWithRoute(
    context,
    { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: sentinel },
    groq429,
    1,
    `error: provider request failed: Groq 429 rate limit exceeded, try again in 12.5s ${sentinel}`,
  ));
  assert.equal(r1.status, "failed");
  assert.equal(r1.reason, "provider_unavailable");
  assert.equal(r1.errorCategory, "rate_limited");
  assert.equal(r1.retryAfterMs, 12500);
  assert.ok(!JSON.stringify(r1).includes(sentinel));

  // Missing session_id / malformed receipt with explicit exit_classification still classifies safely and never succeeds
  const r2 = await runTirion(setupWithRoute(
    context,
    { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: sentinel },
    { exit_classification: "rate_limited", exit_code: 1 },
    1,
    sentinel,
  ));
  assert.equal(r2.status, "failed");
  assert.equal(r2.reason, "provider_unavailable");
  assert.equal(r2.errorCategory, "rate_limited");

  // TPD quota exhaustion on malformed stdout still classifies as quota_exhausted
  const r3 = await runTirion(setupWithRoute(
    context,
    { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: sentinel },
    "not json " + sentinel,
    1,
    `error: provider request failed: Groq 429 tokens per day (TPD) exceeded, Retry-After: 999`,
  ));
  assert.equal(r3.status, "failed");
  assert.equal(r3.reason, "provider_unavailable");
  assert.equal(r3.errorCategory, "quota_exhausted");
  assert.equal(r3.retryAfterMs, 120000); // capped
  assert.ok(!JSON.stringify(r3).includes(sentinel));
});

test("does not classify HTTP 400/401/403, incomplete recovery_exhausted, or provider mismatch as provider_unavailable", async context => {
  const groqBase = {
    schema_version: 1,
    session_id: "sess_1234567890abcdef",
    provider: "groq",
    configured_model: "qwen/qwen3.8-27b",
    exit_code: 1,
    exit_classification: "failure",
    outcome: { status: "failed" },
  };
  const auth = await runTirion(setupWithRoute(
    context,
    { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: sentinel },
    groqBase,
    1,
    "error: provider request failed: Groq 401 unauthorized",
  ));
  assert.equal(auth.reason, "worker_failed");
  assert.equal(auth.errorCategory, "provider_error");

  const incomplete = await runTirion(setupWithRoute(
    context,
    { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: sentinel },
    { ...groqBase, exit_classification: "incomplete", outcome: { status: "incomplete", reason: "recovery_exhausted" } },
    1,
    "tirion: incomplete",
  ));
  assert.equal(incomplete.reason, "worker_failed");
  assert.equal(incomplete.errorCategory, "incomplete");

  const mismatch = await runTirion(setupWithRoute(
    context,
    { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: sentinel },
    { ...groqBase, effective_model: "openai/gpt-oss-20b" },
    1,
    "error: provider request failed: Groq 429 rate limit",
  ));
  assert.equal(mismatch.reason, "worker_failed");
  assert.equal(mismatch.errorCategory, "provider_mismatch");
});

test("enforces effective_model and served_model verification on success and failover", async context => {
  const route = { provider: "groq" as const, model: "openai/gpt-oss-20b", apiKey: sentinel };
  const ok = {
    schema_version: 1,
    session_id: "sess_1234567890abcdef",
    provider: "groq",
    configured_model: "openai/gpt-oss-20b",
    effective_model: "openai/gpt-oss-20b",
    exit_code: 0,
    outcome: { status: "completed" },
    incomplete: false,
    sandbox_degraded: false,
    approval_bypass: false,
    final_text: JSON.stringify({ input: "2 yrs", expected: 63115200000 }),
    usage: { session: { input_tokens: 100, output_tokens: 20, estimated_usd_micros: 0, provider_requests: [{ requested_provider: "groq", requested_model: "openai/gpt-oss-20b", served_model: "openai/gpt-oss-20b" }] } },
  };
  const optsOk = setupWithRoute(context, route, ok);
  initFixture(optsOk.workspacePath);
  const resOk = await runTirion({ ...optsOk, requireEffectiveModel: true });
  assert.equal(resOk.status, "succeeded");
  assert.equal(resOk.effectiveModel, "openai/gpt-oss-20b");

  // Missing effective_model must fail when requireEffectiveModel is true
  const missingEff = { ...ok, effective_model: undefined };
  const optsMissing = setupWithRoute(context, route, missingEff);
  initFixture(optsMissing.workspacePath);
  const resMissing = await runTirion({ ...optsMissing, requireEffectiveModel: true });
  assert.equal(resMissing.status, "failed");

  // Mismatched served_model must fail even if effective_model matches
  const badServed = {
    ...ok,
    usage: { session: { provider_requests: [{ requested_provider: "groq", requested_model: "openai/gpt-oss-20b", served_model: "qwen/qwen3.8-27b" }] } },
  };
  const optsBadServed = setupWithRoute(context, route, badServed);
  initFixture(optsBadServed.workspacePath);
  const resBadServed = await runTirion(optsBadServed);
  assert.equal(resBadServed.status, "failed");

  // Missing receipt metadata with exit 0 must NEVER succeed
  const optsNoMeta = setupWithRoute(context, route, { exit_code: 0, final_text: ok.final_text });
  initFixture(optsNoMeta.workspacePath);
  const resNoMeta = await runTirion(optsNoMeta);
  assert.equal(resNoMeta.status, "failed");
});

test("rejects self-fallback even for openrouter free models and routes Groq 429 cleanly to GPT-OSS 20B", () => {
  const free = { provider: "openrouter" as const, model: "google/gemma-4-31b-it:free", apiKey: sentinel };
  assert.throws(() => workerRouteForAttempt({ ...free, fallback: free }, { status: "failed", durationMs: 0, reason: "provider_unavailable" }));
  const qwen = { provider: "groq" as const, model: "qwen/qwen3.8-27b", apiKey: sentinel };
  const gptOss = { provider: "groq" as const, model: "openai/gpt-oss-20b", apiKey: sentinel };
  // Simulated genuine failover chain: primary fails with provider_unavailable -> attempt 2 switches -> attempt 3 stays sticky on fallback
  const r2 = workerRouteForAttempt({ ...qwen, fallback: gptOss }, { status: "failed", durationMs: 1300, reason: "provider_unavailable", errorCategory: "quota_exhausted" });
  assert.deepEqual(r2, gptOss);
  const r3 = workerRouteForAttempt({ ...qwen, fallback: gptOss }, { status: "failed", durationMs: 1400, provider: "groq", model: "openai/gpt-oss-20b", reason: "assertion_policy_rejected" });
  assert.deepEqual(r3, gptOss);
});

test("supports ordered free fallback chains, rejects duplicates, and stops cleanly when all routes are unavailable", () => {
  const qwen = { provider: "groq" as const, model: "qwen/qwen3.8-27b", apiKey: sentinel };
  const gptOss = { provider: "groq" as const, model: "openai/gpt-oss-20b", apiKey: sentinel };
  const orFree = { provider: "openrouter" as const, model: "google/gemma-4-31b-it:free", apiKey: sentinel };
  const route = { ...qwen, fallbacks: [gptOss, orFree] };

  assert.deepEqual(workerRouteForAttempt(route, []), route);
  assert.deepEqual(workerRouteForAttempt(route, [
    { status: "failed", durationMs: 1000, provider: qwen.provider, model: qwen.model, reason: "provider_unavailable" },
  ]), gptOss);
  assert.deepEqual(workerRouteForAttempt(route, [
    { status: "failed", durationMs: 1000, provider: qwen.provider, model: qwen.model, reason: "provider_unavailable" },
    { status: "failed", durationMs: 1000, provider: gptOss.provider, model: gptOss.model, reason: "provider_unavailable" },
  ]), orFree);
  // All 3 configured routes unavailable -> returns undefined instead of looping blind 429s
  assert.equal(workerRouteForAttempt(route, [
    { status: "failed", durationMs: 1000, provider: qwen.provider, model: qwen.model, reason: "provider_unavailable" },
    { status: "failed", durationMs: 1000, provider: gptOss.provider, model: gptOss.model, reason: "provider_unavailable" },
    { status: "failed", durationMs: 1000, provider: orFree.provider, model: orFree.model, reason: "provider_unavailable" },
  ]), undefined);

  // Rejects duplicate fallback entries
  assert.throws(() => workerRouteForAttempt(
    { ...qwen, fallback: gptOss, fallbacks: [gptOss] },
    [{ status: "failed", durationMs: 1000, reason: "provider_unavailable" }],
  ));

  // Passing only a single receipt (the old workflow.ts bug) ping-pongs back to primary after #2 fails;
  // passing the full receipt array must escalate cleanly model1 -> model2 -> model3 without ping-pong.
  const groq120 = { provider: "groq" as const, model: "openai/gpt-oss-120b", apiKey: sentinel };
  const threeTier = { ...gptOss, fallbacks: [groq120, qwen] };
  assert.deepEqual(workerRouteForAttempt(threeTier, [
    { status: "failed", durationMs: 1000, provider: gptOss.provider, model: gptOss.model, reason: "provider_unavailable" },
    { status: "failed", durationMs: 1000, provider: groq120.provider, model: groq120.model, reason: "provider_unavailable" },
  ]), qwen);
});

test("attaches sanitized policyReason on calendar assertion_policy_rejected without leaking raw answer", async context => {
  const calendarTest = {
    path: "fixture.txt",
    title: "calendar policy test",
    testFunction: "test" as const,
    apis: ["parseISO" as const],
    heldOut: [],
  };
  const leaked = JSON.stringify({ api: "eval", args: [sentinel], result: "iso", expected: "2024-01-01T00:00:00.000Z" });
  const options = setup(context, { ...validReceipt, final_text: leaked }, 0, true);
  initFixture(options.workspacePath);
  const result = await runTirion({ ...options, calendarTest });
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "assertion_policy_rejected");
  assert.equal(result.policyReason, "disallowed_api");
  assert.ok(!JSON.stringify(result).includes(sentinel));
  assert.ok(!JSON.stringify(result).includes("eval"));
});

test('a rate-limited worker waits before the same route is tried again', () => {
  const route = { provider: 'groq' as const, model: 'openai/gpt-oss-120b', apiKey: 'fake' };
  const failed = { status: 'failed' as const, durationMs: 1, provider: 'groq', model: route.model, reason: 'provider_unavailable' as const };
  // A per-minute limit without a hint clears within a minute.
  assert.equal(workerRetryDelayMs(route, { ...failed, errorCategory: 'rate_limited' }), 60_000);
  assert.equal(workerRetryDelayMs(route, { ...failed, errorCategory: 'rate_limited', retryAfterMs: 12_500 }), 12_500);
  assert.equal(workerRetryDelayMs(route, { ...failed, errorCategory: 'rate_limited', retryAfterMs: 120_000 }), 65_000);
  // Waiting a minute cannot restore a daily quota, and another route has its own limits.
  assert.equal(workerRetryDelayMs(route, { ...failed, errorCategory: 'quota_exhausted' }), 0);
  assert.equal(workerRetryDelayMs(route, { ...failed, model: 'openai/gpt-oss-20b', errorCategory: 'rate_limited' }), 0);
  assert.equal(workerRetryDelayMs(route, { ...failed, reason: 'worker_failed', errorCategory: 'incomplete' }), 0);
  assert.equal(workerRetryDelayMs(route, undefined), 0);
});
