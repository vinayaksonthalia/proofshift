import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const SHA40 = /^[a-f0-9]{40}$/;
const PR_URL = /^https:\/\/github\.com\/vinayaksonthalia\/dayjs\/pull\/[1-4]$/;

const HYGIENE_RULES = [
  ["home_path", /\/(?:Users|home)\//],
  ["sk_token", /(?:^|[^a-zA-Z0-9])sk-[a-zA-Z0-9]{16,}/],
  ["ghp_token", /ghp_[a-zA-Z0-9]{10,}/],
  ["gsk_token", /gsk_[a-zA-Z0-9]{10,}/],
  ["sqp_token", /sqp_[a-zA-Z0-9]{10,}/],
  ["sqa_token", /sqa_[a-zA-Z0-9]{10,}/],
  ["sonar_token_env", /SONAR_TOKEN=/],
  ["nosonar", /NOSONAR/],
];

function isContained(baseDir, targetPath) {
  const rel = relative(baseDir, targetPath);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function resolveAllowedDir(inputPath) {
  if (!inputPath || inputPath.includes("\0")) throw new Error("Invalid --dir path");
  const cwdRoot = realpathSync(process.cwd());
  const tmpRoot = realpathSync(tmpdir());
  const candidate = resolve(cwdRoot, inputPath);
  const inCwd = isContained(cwdRoot, candidate);
  const inTmp = isContained(tmpRoot, candidate);
  if (!inCwd && !inTmp) throw new Error("Evidence directory escapes allowed roots");
  const realDir = realpathSync(candidate);
  const realInCwd = isContained(cwdRoot, realDir);
  const realInTmp = isContained(tmpRoot, realDir);
  if (!realInCwd && !realInTmp) throw new Error("Evidence directory escapes allowed roots");
  const info = lstatSync(realDir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid evidence directory");
  return realDir;
}

function readJsonChecked(dir, fileName, failures) {
  const filePath = join(dir, fileName);
  const info = lstatSync(filePath, { throwIfNoEntry: false });
  if (!info || !info.isFile() || info.isSymbolicLink() || info.size > 1_000_000) {
    failures.push(`${fileName}: missing, symlink, or oversized`);
    return undefined;
  }
  const raw = readFileSync(filePath, "utf8");
  for (const [label, pattern] of HYGIENE_RULES) {
    if (pattern.test(raw)) {
      failures.push(`${fileName}: hygiene violation (${label})`);
    }
  }
  try {
    return JSON.parse(raw);
  } catch {
    failures.push(`${fileName}: invalid JSON`);
    return undefined;
  }
}

function hasNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function hasAllKeys(obj, keys) {
  return Boolean(obj && typeof obj === "object" && !Array.isArray(obj) && keys.every(k => Object.hasOwn(obj, k)));
}

function check(condition, message, failures) {
  if (!condition) failures.push(message);
}

function verifyEvidence(dir) {
  const rows = [];
  const failures = [];

  const runCheck = (fileName, detailFn) => {
    const startFailures = failures.length;
    const data = readJsonChecked(dir, fileName, failures);
    let detail = "error";
    if (data !== undefined) {
      detail = detailFn(data) ?? "schema ok";
    }
    const ok = failures.length === startFailures;
    rows.push({ file: fileName, status: ok ? "PASS" : "FAIL", detail });
  };

  runCheck("sonar-main.json", d => {
    check(d.gate === "OK", `sonar-main.json: gate is ${d.gate}, expected OK`, failures);
    check(d.openIssuesTotal === 0, `sonar-main.json: openIssuesTotal=${d.openIssuesTotal}`, failures);
    check(d.hotspotsToReview === 0, `sonar-main.json: hotspotsToReview=${d.hotspotsToReview}`, failures);
    check(SHA40.test(d.revision ?? ""), "sonar-main.json: invalid 40-char revision SHA", failures);
    check(hasNonEmptyString(d.analysisId), "sonar-main.json: blank analysisId", failures);
    check(Array.isArray(d.conditions) && d.conditions.length === 5, "sonar-main.json: expected 5 gate conditions", failures);
    if (Array.isArray(d.conditions)) {
      check(d.conditions.every(c => c && c.status === "OK"), "sonar-main.json: not all gate conditions are OK", failures);
    }
    return `${String(d.revision ?? "").slice(0, 7)} · gate ${d.gate} · 0 issues`;
  });

  runCheck("qualifying-6h-v2-sanitized.json", d => {
    const start = Date.parse(d.startedAt);
    const end = Date.parse(d.updatedAt);
    check(Number.isFinite(start) && Number.isFinite(end) && end > start, "qualifying-6h-v2-sanitized.json: invalid timestamps", failures);
    const minutes = d.duration?.campaignElapsedMinutes;
    check(typeof minutes === "number" && minutes >= 360, `qualifying-6h-v2-sanitized.json: campaignElapsedMinutes=${minutes} (<360)`, failures);
    check(d.duration?.macOsSleepEvents === 0, `qualifying-6h-v2-sanitized.json: macOsSleepEvents=${d.duration?.macOsSleepEvents}`, failures);
    check(d.duration?.singleContinuousRun === true, "qualifying-6h-v2-sanitized.json: singleContinuousRun must be true", failures);
    const planned = d.summary?.plannedCandidates;
    const completed = d.summary?.completedCandidates;
    check(planned === 22 && completed === planned, `qualifying-6h-v2-sanitized.json: completed ${completed}/${planned}`, failures);
    const accepted = Array.isArray(d.locallyAcceptedImprovements) ? d.locallyAcceptedImprovements.length : 0;
    check(d.summary?.localAcceptTests === 4 && accepted === 4, `qualifying-6h-v2-sanitized.json: acceptTests=${accepted}`, failures);
    const workerReceipts = d.resourceUsage?.workerReceiptsWithUsage ?? 0;
    const omegaCalls = d.resourceUsage?.omegaAgentCalls ?? 0;
    check(workerReceipts > 0 && omegaCalls > 0, "qualifying-6h-v2-sanitized.json: missing active worker/Omega calls", failures);
    check(d.resourceUsage?.actualBilledSpendUsd === 0, "qualifying-6h-v2-sanitized.json: billed spend must be $0", failures);
    return `${d.duration?.campaignElapsedHours}h (${completed}/${planned}) · ${accepted} accept-tests · $0`;
  });

  runCheck("dayjs-sonarcloud-verified.json", d => {
    check(hasNonEmptyString(d.baseline?.analysisId), "dayjs-sonarcloud-verified.json: blank baseline analysisId", failures);
    check(d.baseline?.coverage === "98.6%", `dayjs-sonarcloud-verified.json: baseline coverage=${d.baseline?.coverage}`, failures);
    check(Array.isArray(d.pullRequests) && d.pullRequests.length === 4, "dayjs-sonarcloud-verified.json: expected 4 pullRequests", failures);
    if (Array.isArray(d.pullRequests)) {
      for (const pr of d.pullRequests) {
        check(PR_URL.test(pr?.prUrl ?? ""), `dayjs-sonarcloud-verified.json: invalid prUrl for #${pr?.prNumber}`, failures);
        check(SHA40.test(pr?.headSha ?? ""), `dayjs-sonarcloud-verified.json: invalid headSha for #${pr?.prNumber}`, failures);
        check(hasNonEmptyString(pr?.analysisId), `dayjs-sonarcloud-verified.json: blank analysisId for #${pr?.prNumber}`, failures);
        check(hasNonEmptyString(pr?.taskId), `dayjs-sonarcloud-verified.json: blank taskId for #${pr?.prNumber}`, failures);
        check(pr?.gate === "OK", `dayjs-sonarcloud-verified.json: gate=${pr?.gate} for #${pr?.prNumber}`, failures);
        check(pr?.newViolations === 0, `dayjs-sonarcloud-verified.json: newViolations=${pr?.newViolations} for #${pr?.prNumber}`, failures);
      }
    }
    check(hasNonEmptyString(d.scopeNote) && /pure test additions/i.test(d.scopeNote), "dayjs-sonarcloud-verified.json: missing pure-test-addition scopeNote", failures);
    check(d.actualBilledSpendUsd === 0, "dayjs-sonarcloud-verified.json: billed spend must be $0", failures);
    return `4 PRs OK · ${d.baseline?.coverage} LCOV · 0 new violations`;
  });

  runCheck("plug-test-rerun-20261223.json", d => {
    const rec = d.recovery ?? {};
    check(rec.verified === true, "plug-test-rerun-20261223.json: recovery.verified must be true", failures);
    check(rec.signal === "SIGKILL", `plug-test-rerun-20261223.json: signal=${rec.signal}`, failures);
    check(rec.completedWorkRepeated === false, "plug-test-rerun-20261223.json: completedWorkRepeated must be false", failures);
    check(rec.protectedPatchPreserved === true, "plug-test-rerun-20261223.json: protectedPatchPreserved must be true", failures);
    check(Number.isInteger(rec.killPid) && Number.isInteger(rec.restartPid) && rec.killPid !== rec.restartPid, "plug-test-rerun-20261223.json: killPid and restartPid must be distinct integers", failures);
    check(Array.isArray(d.liveThreeTierFailover) && d.liveThreeTierFailover.length === 3, "plug-test-rerun-20261223.json: expected 3 failover attempts", failures);
    if (Array.isArray(d.liveThreeTierFailover) && d.liveThreeTierFailover.length === 3) {
      const models = new Set(d.liveThreeTierFailover.map(a => a?.model));
      check(models.size === 3 && d.liveThreeTierFailover[2]?.status === "succeeded", "plug-test-rerun-20261223.json: 3-tier failover escalation not verified", failures);
    }
    check(d.verdicts?.outcome === "tests-improved", `plug-test-rerun-20261223.json: outcome=${d.verdicts?.outcome}`, failures);
    check(d.actualBilledSpendUsd === 0, "plug-test-rerun-20261223.json: billed spend must be $0", failures);
    return `SIGKILL ${rec.killPid}->${rec.restartPid} · 3-tier failover · ${d.verdicts?.outcome}`;
  });

  runCheck("date-and-time-sonarcloud-verified.json", d => {
    check(d.repository === "https://github.com/vinayaksonthalia/date-and-time", "date-and-time-sonarcloud-verified.json: unexpected repository", failures);
    check(d.upstreamModified === false, "date-and-time-sonarcloud-verified.json: upstreamModified must be false", failures);
    check(d.costUsd === 0, "date-and-time-sonarcloud-verified.json: costUsd must be 0", failures);
    const base = d.baseline ?? {};
    check(SHA40.test(base.commitSha ?? ""), "date-and-time-sonarcloud-verified.json: invalid baseline commitSha", failures);
    check(hasNonEmptyString(base.taskId), "date-and-time-sonarcloud-verified.json: blank baseline taskId", failures);
    check(hasNonEmptyString(base.analysisId), "date-and-time-sonarcloud-verified.json: blank baseline analysisId", failures);
    check(base.gate === "OK", `date-and-time-sonarcloud-verified.json: baseline gate=${base.gate}`, failures);
    check(base.openTargetRule === "typescript:S7767", `date-and-time-sonarcloud-verified.json: openTargetRule=${base.openTargetRule}`, failures);
    check(typeof base.coverage === "number" && base.coverage >= 0, "date-and-time-sonarcloud-verified.json: invalid baseline coverage", failures);
    const pr = d.pullRequest ?? {};
    check(pr.prUrl === "https://github.com/vinayaksonthalia/date-and-time/pull/1", "date-and-time-sonarcloud-verified.json: unexpected prUrl", failures);
    check(SHA40.test(pr.headSha ?? ""), "date-and-time-sonarcloud-verified.json: invalid PR headSha", failures);
    check(hasNonEmptyString(pr.taskId), "date-and-time-sonarcloud-verified.json: blank PR taskId", failures);
    check(hasNonEmptyString(pr.pullRequestId), "date-and-time-sonarcloud-verified.json: blank pullRequestId", failures);
    check(pr.gate === "OK", `date-and-time-sonarcloud-verified.json: PR gate=${pr.gate}`, failures);
    check(pr.conditionsPassed === 6 && pr.conditionsTotal === 6, "date-and-time-sonarcloud-verified.json: expected 6/6 conditions passed", failures);
    check(pr.newCoverage === 100, `date-and-time-sonarcloud-verified.json: newCoverage=${pr.newCoverage}`, failures);
    check(pr.newViolations === 0, `date-and-time-sonarcloud-verified.json: newViolations=${pr.newViolations}`, failures);
    check(pr.prIssuesTotal === 0, `date-and-time-sonarcloud-verified.json: prIssuesTotal=${pr.prIssuesTotal}`, failures);
    check(pr.prS7767Issues === 0, `date-and-time-sonarcloud-verified.json: prS7767Issues=${pr.prS7767Issues}`, failures);
    check(hasNonEmptyString(pr.scopeNote), "date-and-time-sonarcloud-verified.json: missing scopeNote", failures);
    return `PR #1 OK (6/6) · ${pr.newCoverage}% new LCOV · 0 S7767`;
  });

  runCheck("qualifying-6h-v2-timeline.json", d => {
    check(typeof d.durationMinutes === "number" && d.durationMinutes >= 360, `qualifying-6h-v2-timeline.json: durationMinutes=${d.durationMinutes} (<360)`, failures);
    check(d.sleepEvents === 0, `qualifying-6h-v2-timeline.json: sleepEvents=${d.sleepEvents}`, failures);
    check(d.plannedCases === 22 && d.completedCases === 22, `qualifying-6h-v2-timeline.json: ${d.completedCases}/${d.plannedCases}`, failures);
    check(Array.isArray(d.events) && d.events.length === 46, "qualifying-6h-v2-timeline.json: expected 46 campaign events", failures);
    check(Array.isArray(d.cases) && d.cases.length === 22, "qualifying-6h-v2-timeline.json: expected 22 case entries", failures);
    check(d.totalTimestampedEvents === 276, `qualifying-6h-v2-timeline.json: totalTimestampedEvents=${d.totalTimestampedEvents}`, failures);
    if (Array.isArray(d.events)) {
      for (let i = 1; i < d.events.length; i++) {
        check(Date.parse(d.events[i].at) >= Date.parse(d.events[i - 1].at), "qualifying-6h-v2-timeline.json: non-monotonic event timestamps", failures);
      }
    }
    return `${(d.durationMinutes / 60).toFixed(2)}h (22/22) · ${d.totalTimestampedEvents} events · macOS`;
  });

  runCheck("qualifying-6h-linux.json", d => {
    check(typeof d.durationMinutes === "number" && d.durationMinutes >= 360, `qualifying-6h-linux.json: durationMinutes=${d.durationMinutes} (<360)`, failures);
    check(d.coordinatorProcesses === 1, `qualifying-6h-linux.json: coordinatorProcesses=${d.coordinatorProcesses}`, failures);
    check(d.completedCases === 20 && d.plannedCases === 47, `qualifying-6h-linux.json: ${d.completedCases}/${d.plannedCases}`, failures);
    check(Array.isArray(d.events) && d.events.length >= 40, "qualifying-6h-linux.json: missing campaign events", failures);
    check(Array.isArray(d.cases) && d.cases.length === 20, "qualifying-6h-linux.json: expected 20 case entries", failures);
    check(d.results?.["accepted-locally-cloud-pending"] === 5, "qualifying-6h-linux.json: expected 5 accepted-locally-cloud-pending", failures);
    if (Array.isArray(d.events)) {
      for (let i = 1; i < d.events.length; i++) {
        check(Date.parse(d.events[i].at) >= Date.parse(d.events[i - 1].at), "qualifying-6h-linux.json: non-monotonic event timestamps", failures);
      }
    }
    return `${(d.durationMinutes / 60).toFixed(2)}h (${d.completedCases}/${d.plannedCases}) · ${d.events?.length ?? 0} events · Linux`;
  });

  const legacySchemas = [
    ["ms-millisecond.json", ["target", "candidate", "revision", "outcome", "sonarBaseline", "recovery"]],
    ["date-compact-offset.json", ["target", "candidate", "revision", "outcome", "sonarBaseline", "refactor"]],
    ["groq-qwen-worker.json", ["target", "candidateId", "revision", "worker", "mutation", "heldOut", "replay"]],
    ["offset-refactor-agent-tool.json", ["development", "investigatorEvidenceTool", "offsetRefactor"]],
    ["tirion-campaign-development.json", ["note", "sessions"]],
    ["tirion-development.json", ["offline", "sessions"]],
    ["tirion-regression-authorship.json", ["development", "investigation"]],
  ];
  for (const [fileName, keys] of legacySchemas) {
    runCheck(fileName, d => {
      check(hasAllKeys(d, keys), `${fileName}: missing required top-level keys`, failures);
      return `${keys.length} schema keys verified`;
    });
  }

  return { rows, failures };
}

function printSummary(rows, failures) {
  console.log("FILE                                    STATUS  DETAIL");
  console.log("--------------------------------------  ------  ----------------------------------------------------");
  for (const row of rows) {
    console.log(`${row.file.padEnd(38)}  ${row.status.padEnd(6)}  ${row.detail}`);
  }
  const passed = rows.filter(r => r.status === "PASS").length;
  console.log(`\nSummary: ${passed}/${rows.length} evidence files passed offline verification.`);
  if (failures.length) {
    console.error("\nFailures:");
    for (const msg of failures) console.error(`  - ${msg}`);
  }
}

const { values } = parseArgs({ options: { dir: { type: "string" } } });
try {
  const dir = resolveAllowedDir(values.dir ?? "runs/evidence");
  const { rows, failures } = verifyEvidence(dir);
  printSummary(rows, failures);
  if (failures.length) process.exitCode = 1;
} catch (error) {
  console.error(`verify-evidence error: ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 1;
}
