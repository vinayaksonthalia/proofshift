import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openRun, digest, runGit } from "../src/workflow-store.ts";

const identity = { targetId: "ms", revision: "a".repeat(40), candidateId: "drop-yrs", issueKey: "issue", sonarBranch: "main", configHash: "cfg" };

test("resumes verified patch evidence without permitting replacement", context => {
  const runDir = mkdtempSync(join(tmpdir(), "falsegreen-store-"));
  context.after(() => rmSync(runDir, { recursive: true, force: true }));
  const initial = openRun(runDir, identity);
  const data = "patch fixture\n";
  try {
    assert.throws(() => openRun(runDir, identity), /active process/);
    const patchSha256 = initial.writePatch("challenger.patch", data);
    initial.state.challenger = { patchSha256, mutation: { targetId: "ms", revision: identity.revision, verdict: "killed", phaseResults: {} } };
    initial.save("holdout", "challenger_verified");
  } finally {
    initial.close();
  }
  const resumed = openRun(runDir, identity);
  try {
    assert.equal(resumed.state.stage, "holdout");
    assert.equal(resumed.state.runId, initial.state.runId);
    assert.equal(resumed.readPatch("challenger.patch", digest(data)), data);
    assert.throws(() => resumed.writePatch("challenger.patch", "different"), /immutable/);
    assert.throws(() => resumed.readPatch("challenger.patch", digest("different")), /hash mismatch/);
    assert.equal(resumed.state.events.at(-1)?.event, "run_resumed");
    assert.equal(readFileSync(join(runDir, "events.jsonl"), "utf8").trim().split("\n").length, 3);
  } finally {
    resumed.close();
  }
  assert.throws(() => openRun(runDir, { ...identity, candidateId: "unrelated" }), /identity or schema mismatch/);
});

test("recovers a stale process lock and preserves the durable checkpoint", context => {
  const runDir = mkdtempSync(join(tmpdir(), "falsegreen-store-recovery-"));
  context.after(() => rmSync(runDir, { recursive: true, force: true }));
  const initial = openRun(runDir, identity);
  initial.save("challenge", "investigator_delegated");
  initial.close();
  writeFileSync(join(runDir, "active.lock"), JSON.stringify({ pid: 2147483647, token: "stale" }));
  const resumed = openRun(runDir, identity);
  try {
    assert.equal(resumed.state.stage, "challenge");
    assert.equal(resumed.state.runId, initial.state.runId);
  } finally {
    resumed.close();
  }
});

test("runGit rejects empty, null-byte, non-directory, and out-of-root paths", context => {
  const dir = mkdtempSync(join(tmpdir(), "falsegreen-rungit-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "not-a-dir");
  writeFileSync(file, "x");
  const escapedLink = join(dir, "etc-link");
  symlinkSync("/etc", escapedLink);
  assert.throws(() => runGit("", ["status"]), /Invalid Git working directory/);
  assert.throws(() => runGit("bad\0path", ["status"]), /Invalid Git working directory/);
  assert.throws(() => runGit("/etc", ["status"]), /escapes allowed roots/);
  assert.throws(() => runGit(escapedLink, ["status"]), /escapes allowed roots/);
  assert.throws(() => runGit(file, ["status"]), /Invalid Git working directory/);
});
