import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = "scripts/verify-evidence.mjs";

function runScript(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function copyEvidence(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fg-verify-evidence-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync("runs/evidence", dir, { recursive: true });
  return dir;
}

function mutateJson(dir, fileName, mutator) {
  const path = join(dir, fileName);
  const data = JSON.parse(readFileSync(path, "utf8"));
  mutator(data);
  writeFileSync(path, JSON.stringify(data, null, 2));
}

test("verify-evidence passes cleanly on real runs/evidence", () => {
  const res = runScript([]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /11\/11 evidence files passed/);
});

test("verify-evidence rejects tampered gate, blank analysisId, repeated work, short duration, and leaks", t => {
  const cases = [
    ["sonar-main.json", d => { d.gate = "ERROR"; }, /gate is ERROR/],
    ["dayjs-sonarcloud-verified.json", d => { d.pullRequests[0].analysisId = ""; }, /blank analysisId for #1/],
    ["plug-test-rerun-20261223.json", d => { d.recovery.completedWorkRepeated = true; }, /completedWorkRepeated must be false/],
    ["qualifying-6h-v2-sanitized.json", d => { d.duration.campaignElapsedMinutes = 120; }, /campaignElapsedMinutes=120/],
    ["sonar-main.json", d => { d.note = "/Users/example/secret"; }, /hygiene violation \(home_path\)/],
    ["sonar-main.json", d => { d.note = "gsk_1234567890abcdef"; }, /hygiene violation \(gsk_token\)/],
  ];
  for (const [fileName, mutator, expected] of cases) {
    const dir = copyEvidence(t);
    mutateJson(dir, fileName, mutator);
    const res = runScript(["--dir", dir]);
    assert.equal(res.status, 1, `expected failure for ${fileName}`);
    assert.match(res.stderr, expected);
  }
});

test("verify-evidence rejects path traversal outside allowed roots", () => {
  const res = runScript(["--dir", "/etc"]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /escapes allowed roots/);
});
