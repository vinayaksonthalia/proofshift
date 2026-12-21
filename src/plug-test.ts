import { fork, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderMorningReport } from "./report.ts";
import { digest, type Checkpoint } from "./workflow-store.ts";

const args = process.argv.slice(2);
const flags = parseArgs({ args, options: {
  repo: { type: "string" }, run: { type: "string" }, candidate: { type: "string" },
  "max-attempts": { type: "string" }, "memory": { type: "string" }, help: { type: "boolean", short: "h" },
} }).values;
const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));

function start(additional: string[]) {
  return fork(cli, [...args, ...additional], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
}
function exitResult(child: ChildProcess) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}
function readCheckpoint(runDir: string): Checkpoint {
  return JSON.parse(readFileSync(join(runDir, "checkpoint.json"), "utf8"));
}

async function plugTest(runDir: string) {
  const initial = start(["--stop-at", "holdout", "--pause-for-plug-test"]);
  const initialExit = exitResult(initial);
  const timeout = setTimeout(() => initial.kill("SIGTERM"), 300_000);
  let before: Checkpoint;
  let originalPid: number;
  let killedAt: string;
  try {
    const ready = new Promise<void>(resolve => initial.once("message", message => {
      if (typeof message === "object" && message && "event" in message && message.event === "challenger_checkpointed") resolve();
    }));
    await Promise.race([ready, initialExit.then(() => { throw new Error("No verified challenger checkpoint"); })]);
    before = readCheckpoint(runDir);
    if (before.stage !== "holdout" || !before.challenger || !initial.pid) throw new Error("Missing protected challenger");
    originalPid = initial.pid;
    killedAt = new Date().toISOString();
    initial.kill("SIGKILL");
    const stopped = await initialExit;
    if (stopped.signal !== "SIGKILL") throw new Error("Hard kill not observed");
  } finally {
    clearTimeout(timeout);
    if (initial.exitCode === null && initial.signalCode === null) initial.kill("SIGTERM");
  }
  const resumed = start([]);
  const resumeTimeout = setTimeout(() => resumed.kill("SIGTERM"), 300_000);
  try {
    const result = await exitResult(resumed);
    if (result.code !== 0 || !resumed.pid || resumed.pid === originalPid) throw new Error("Fresh-process resume failed");
  } finally {
    clearTimeout(resumeTimeout);
  }
  const after = readCheckpoint(runDir);
  const samePatch = before.challenger?.patchSha256 === after.challenger?.patchSha256 &&
    digest(readFileSync(join(runDir, "challenger.patch"), "utf8")) === after.challenger?.patchSha256;
  const preserved = samePatch && before.runId === after.runId &&
    JSON.stringify(before.challengerAttempts) === JSON.stringify(after.challengerAttempts) &&
    before.investigator?.runId === after.investigator?.runId &&
    after.events.some(event => event.event === "run_resumed" && event.pid === resumed.pid);
  if (!preserved) throw new Error("Resume repeated completed work or changed protected evidence");
  const recovery = {
    kind: "live-workflow-hard-kill", verified: true, checkpointId: after.runId,
    runId: after.runId, killedAt, signal: "SIGKILL", killPid: originalPid, restartPid: resumed.pid,
    completedBefore: before.events.map(event => event.event),
    completedAfter: after.events.slice(before.events.length).map(event => event.event),
    events: after.events,
    completedWorkRepeated: false, protectedPatchPreserved: true, completedAt: new Date().toISOString(),
  };
  writeFileSync(join(runDir, "recovery.json"), JSON.stringify(recovery, null, 2) + "\n", { mode: 0o600 });
  writeFileSync(join(runDir, "morning-report.html"), renderMorningReport({ checkpoint: after, recovery }), { mode: 0o600 });
  console.log(JSON.stringify({ recovery, outcome: after.outcome, runDir }));
}

if (flags.help) {
  console.log("Usage: npm run demo:plug-test -- --repo <local vercel/ms clone> --run <fresh private run directory> [--candidate drop-yrs]");
} else if (!flags.repo || !flags.run) {
  console.error("Pass both --repo and --run.");
  process.exitCode = 1;
} else {
  try {
    await plugTest(resolve(flags.run));
  } catch {
    console.error("Plug test could not establish hard-kill recovery. Inspect the local checkpoint for the recorded outcome.");
    process.exitCode = 1;
  }
}
