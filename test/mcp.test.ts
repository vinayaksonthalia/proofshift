import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bin = fileURLToPath(new URL("../bin/falsegreen.mjs", import.meta.url));
const weakTest = 'import test from "node:test"; import assert from "node:assert/strict"; import { days } from "./days.mjs";\ntest("one day", () => assert.equal(days(1), "P1D"));\n';
const change = { file: "days.mjs", before: 'n < 0 ? "-" : ""', after: '""' };

function project(scripts: Record<string, string> = { test: "node --test" }) {
  const root = mkdtempSync(join(tmpdir(), "fg-project-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", scripts }));
  writeFileSync(join(root, "days.mjs"), 'export const days = n => `${n < 0 ? "-" : ""}P${Math.abs(n)}D`;\n');
  writeFileSync(join(root, "days.test.mjs"), weakTest);
  writeFileSync(join(root, ".gitignore"), ".env\nnode_modules\n");
  writeFileSync(join(root, ".env"), "PRIVATE=do-not-copy\n");
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "node_modules", "keep.txt"), "keep");
  execFileSync("git", ["init", "-q", root]);
  return root;
}

async function connect(t: TestContext, root: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const env = { ...process.env, FALSEGREEN_PROJECT: root } as Record<string, string>;
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], cwd: root, env, stderr: "pipe" }));
  t.after(async () => {
    await client.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as { text: string }[];
    return { error: result.isError === true, text, client };
  };
}

test("reports a change the tests miss, then catches it once a test is added", async t => {
  const root = project();
  const call = await connect(t, root);

  const missed = JSON.parse((await call("check_change", change)).text);
  assert.equal(missed.result, "missed");

  writeFileSync(join(root, "sign.test.mjs"), weakTest.replace('days(1), "P1D"', 'days(-1), "-P1D"'));
  const caught = JSON.parse((await call("check_change", change)).text);
  assert.equal(caught.result, "caught");
  assert.match(caught.output, /P1D/);
});

test("leaves the project, its dependencies and the temp folder as they were", async t => {
  const root = project();
  const source = readFileSync(join(root, "days.mjs"), "utf8");
  const copies = () => readdirSync(tmpdir()).filter(name => name.startsWith("falsegreen-check-")).length;
  const before = copies();
  await (await connect(t, root))("check_change", change);
  assert.equal(readFileSync(join(root, "days.mjs"), "utf8"), source);
  assert.ok(existsSync(join(root, "node_modules", "keep.txt")));
  assert.equal(copies(), before);
});

test("does not copy git-ignored files such as .env into the test copy", async t => {
  const root = project({ test: "node -e \"process.exit(require('fs').existsSync('.env') ? 1 : 0)\"" });
  assert.equal(JSON.parse((await (await connect(t, root))("check_change", change)).text).result, "missed");
});

test("says so when the tests already fail", async t => {
  const root = project({ test: "node -e \"process.exit(1)\"" });
  assert.equal(JSON.parse((await (await connect(t, root))("check_change", change)).text).result, "tests_already_fail");
});

test("refuses paths outside the project, ignored files, unclear edits and unknown scripts", async t => {
  const call = await connect(t, project());
  for (const [args, message] of [
    [{ ...change, file: "../secret.txt" }, /not a file in this project/],
    [{ ...change, file: ".env" }, /not a file in this project/],
    [{ ...change, before: "nowhere" }, /exactly once/],
    [{ ...change, after: change.before }, /same/],
    [{ ...change, script: "test && echo hi" }, /no script/]
  ] as const) {
    const { error, text } = await call("check_change", args);
    assert.ok(error);
    assert.match(text, message);
  }
});

test("refuses linked workspace packages, which would load the unedited source", async t => {
  const root = project();
  mkdirSync(join(root, "packages", "core"), { recursive: true });
  mkdirSync(join(root, "node_modules", "@app"));
  symlinkSync(join(root, "packages", "core"), join(root, "node_modules", "@app", "core"), "junction");
  const { error, text } = await (await connect(t, root))("check_change", change);
  assert.ok(error);
  assert.match(text, /@app\/core.*workspace/);
});

test("works when node_modules is not git-ignored", async t => {
  const root = project();
  writeFileSync(join(root, ".gitignore"), "");
  assert.equal(JSON.parse((await (await connect(t, root))("check_change", change)).text).result, "missed");
});

test("lists its tools and serves the recorded evidence", async t => {
  const call = await connect(t, project());
  const checked = await call("verify_evidence");
  assert.match(checked.text, /14\/14 evidence files passed/);
  const { tools } = await checked.client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ["check_change", "run_summary", "verify_evidence"]);
  const runs = JSON.parse((await call("run_summary")).text);
  assert.deepEqual(runs.map((run: { completedCases: number }) => run.completedCases), [20, 22]);
});
