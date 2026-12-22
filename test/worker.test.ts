import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runTirion, workerRouteForAttempt, assertFreeRoute } from "../src/worker.ts";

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
    !['required', 'external'].includes(args[args.indexOf('--shell-sandbox') + 1]) ||
    !args.includes('--in-process') || !args.includes('--ephemeral') ||
    args.includes("--allow-network") || args.includes(${JSON.stringify(prompt)}) ||
    readFileSync(0, 'utf8') !== ${JSON.stringify(prompt)} ||
    cwd() !== ${JSON.stringify(workspacePath)} ||
    env.TIRION_HOME !== ${JSON.stringify(tirionHome)} ||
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
