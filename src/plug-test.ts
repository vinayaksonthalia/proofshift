import { fork, type ChildProcess } from "node:child_process";
import { constants, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderMorningReport } from "./report.ts";
import { digest, type Checkpoint } from "./workflow-store.ts";

const flags = parseArgs({ options: {
  repo: { type: "string" }, run: { type: "string" }, candidate: { type: "string" },
  "max-attempts": { type: "string" }, "memory": { type: "string" }, help: { type: "boolean", short: "h" },
} }).values;
const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const runs = fileURLToPath(new URL("../runs", import.meta.url));
const readProtected = { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NOFOLLOW } as const;

function createRunDirectory(input: string) {
  const name = basename(input);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(name)) throw new Error("Invalid run name");
  const runDir = join(runs, name);
  const relative = join("runs", name);
  if (![name, relative, "./" + relative, runDir].includes(input)) {
    throw new Error("Run must be a direct child of runs");
  }
  mkdirSync(runs, { recursive: true, mode: 0o700 });
  const root = lstatSync(runs);
  if (!root.isDirectory() || (root.mode & 0o022) !== 0) throw new Error("Invalid runs directory");
  mkdirSync(runDir, { mode: 0o700 });
  return runDir;
}

function start(runDir: string, additional: string[]) {
  const args = ["--run", runDir];
  for (const name of ["repo", "candidate", "max-attempts", "memory"] as const) {
    if (flags[name] !== undefined) args.push("--" + name + "=" + flags[name]);
  }
  return fork(cli, [...args, ...additional], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
}
function exitResult(child: ChildProcess) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}
function readCheckpoint(runDir: string): Checkpoint {
  return JSON.parse(readFileSync(join(runDir, "checkpoint.json"), readProtected));
}

async function plugTest(runDir: string) {
  const initial = start(runDir, ["--stop-at", "holdout", "--pause-for-plug-test"]);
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
  const resumed = start(runDir, ["--stop-at", "refactor"]);
  const resumeTimeout = setTimeout(() => resumed.kill("SIGTERM"), 300_000);
  try {
    const result = await exitResult(resumed);
    if (result.code !== 0 || !resumed.pid || resumed.pid === originalPid) throw new Error("Fresh-process resume failed");
  } finally {
    clearTimeout(resumeTimeout);
  }
  const after = readCheckpoint(runDir);
  const samePatch = before.challenger?.patchSha256 === after.challenger?.patchSha256 &&
    digest(readFileSync(join(runDir, "challenger.patch"), readProtected)) === after.challenger?.patchSha256;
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
  writeFileSync(join(runDir, "recovery.json"), JSON.stringify(recovery, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  writeFileSync(join(runDir, "morning-report.html"), renderMorningReport({ checkpoint: after, recovery }), { flag: "wx", mode: 0o600 });
  console.log("Verified SIGKILL and fresh-process resume. Recovery evidence and the morning report are in the run directory.");
}

if (flags.help) {
  console.log("Usage: npm run demo:plug-test -- --repo <local target clone> --run <fresh name under runs/> [--candidate <id>]");
} else if (!flags.repo || !flags.run) {
  console.error("Pass both --repo and --run.");
  process.exitCode = 1;
} else {
  try {
    await plugTest(createRunDirectory(flags.run));
  } catch {
    console.error("Plug test could not establish hard-kill recovery. Use a fresh directory under runs/ and inspect any checkpoint for the recorded outcome.");
    process.exitCode = 1;
  }
}
