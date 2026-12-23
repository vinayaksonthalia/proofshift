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
  assert.match(res.stdout, /14\/14 evidence files passed/);
  assert.match(res.stdout, /date-and-time-sonarcloud-verified\.json\s+PASS\s+PR #1 OK \(6\/6\) · 100% new LCOV · 0 S7767/);
  assert.match(res.stdout, /qualifying-6h-v2-timeline\.json\s+PASS\s+6\.11h \(22\/22\) · 276 events · macOS/);
  assert.match(res.stdout, /qualifying-6h-linux\.json\s+PASS\s+6\.73h \(20\/47\) · 43 events · Linux/);
});

test("verify-evidence rejects tampered gate, blank analysisId, repeated work, short duration, and leaks", t => {
  const cases = [
    ["sonar-main.json", d => { d.gate = "ERROR"; }, /gate is ERROR/],
    ["dayjs-sonarcloud-verified.json", d => { d.pullRequests[0].analysisId = ""; }, /blank analysisId for #1/],
    ["date-and-time-sonarcloud-verified.json", d => { d.pullRequest.newCoverage = 50; }, /newCoverage=50/],
    ["date-and-time-sonarcloud-verified.json", d => { d.pullRequest.prS7767Issues = 1; }, /prS7767Issues=1/],
    ["date-and-time-sonarcloud-verified.json", d => { d.pullRequest.gate = "ERROR"; }, /PR gate=ERROR/],
    ["plug-test-rerun-20261223.json", d => { d.recovery.completedWorkRepeated = true; }, /completedWorkRepeated must be false/],
    ["qualifying-6h-v2-sanitized.json", d => { d.duration.campaignElapsedMinutes = 120; }, /campaignElapsedMinutes=120/],
    ["qualifying-6h-linux.json", d => { d.completedThrough = d.events[1].at; }, /under six hours/],
    ["qualifying-6h-linux.json", d => { d.events.reverse(); }, /events are out of order/],
    ["qualifying-6h-linux.json", d => { d.cases.pop(); }, /completed cases do not match/],
    ["qualifying-6h-linux.json", d => { d.cases.find(c => c.result.startsWith("accepted")).replay.verdict = "survived"; }, /accepted without full local evidence/],
    ["qualifying-6h-linux.json", d => { const [first] = d.cases.filter(c => c.result.startsWith("accepted")); d.cases = d.cases.map(c => c.result.startsWith("accepted") ? first : c); }, /completed cases do not match/],
    ["qualifying-6h-linux.json", d => { d.results["caught-by-existing-tests"] = 99; }, /result totals do not match/],
    ["qualifying-6h-linux.json", d => { delete d.completedThrough; }, /under six hours/],
    ["qualifying-6h-v2-sanitized.json", d => { d.startedAt = new Date(Date.parse(d.updatedAt) - 1000).toISOString(); }, /does not match its timestamps/],
    ["qualifying-6h-v2-sanitized.json", d => { d.locallyAcceptedImprovements = [{}, {}, {}, {}]; }, /accepted without full local evidence/],
    ["dayjs-sonarcloud-verified.json", d => { d.pullRequests = d.pullRequests.map(() => d.pullRequests[0]); }, /expected PRs 1 to 4 once each/],
    ["sonar-main.json", d => { d.note = "sk-or-v1-1234567890abcdef1234"; }, /hygiene violation \(sk_token\)/],
    ["sonar-main.json", d => { d.note = "C:\\Users\\example"; }, /hygiene violation \(home_path\)/],
    ["qualifying-6h-v2-timeline.json", d => { d.events.reverse(); }, /events are out of order/],
    ["qualifying-6h-v2-timeline.json", d => { d.completedThrough = d.events[1].at; }, /under six hours/],
    ["qualifying-6h-v2-timeline.json", d => { d.cases[0].candidateId = "swapped"; }, /completed cases do not match/],
    ["qualifying-6h-v2-timeline.json", d => { d.results["worker-did-not-solve"] = 1; }, /result totals do not match/],
    ["qualifying-6h-v2-timeline.json", d => { d.cases.find(c => c.result.startsWith("accepted")).replay.verdict = "survived"; }, /accepted without full local evidence/],
    ["qualifying-6h-v2-timeline.json", d => { d.cases[0].timeline.pop(); }, /timestamped steps do not match/],
    ["qualifying-6h-linux.json", d => { d.durationMinutes = 300; }, /durationMinutes=300 does not match/],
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

test("verify-evidence reports a file that is not an object instead of crashing", t => {
  const dir = copyEvidence(t);
  writeFileSync(join(dir, "sonar-main.json"), "null");
  const res = runScript(["--dir", dir]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /sonar-main\.json: expected a JSON object/);
  assert.match(res.stdout, /13\/14 evidence files passed/);
});

test("verify-evidence rejects path traversal outside allowed roots", () => {
  const res = runScript(["--dir", "/etc"]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /escapes allowed roots/);
});
