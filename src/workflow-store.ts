import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PublishCandidateResult, VerifyCandidateResult } from "./github.ts";
import type { GuardedRefactorResult } from "./refactor.ts";
import type { AgentReceipt } from "./agents.ts";
import type { MutationEvidence } from "./mutation.ts";
import type { BaselineResult, VerifyGateResult } from "./sonar.ts";
import type { TirionReceipt } from "./worker.ts";

export type RunIdentity = {
  targetId: string;
  revision: string;
  candidateId: string;
  issueKey: string;
  sonarBranch: string;
  configHash: string;
};

const stages = ["baseline", "survivor", "investigate", "challenge", "holdout", "verify", "refactor", "gate", "done"] as const;
export type WorkflowStage = typeof stages[number];
export type Outcome = "tests-improved" | "verified-refactor" | "deferred";
type Attempt = { attempt: number; worker?: TirionReceipt; assertion?: string; mutation?: MutationEvidence; refactor?: GuardedRefactorResult; patchSha256?: string; reason?: string };
type PatchName = "challenger.patch" | "refactor.patch";

export interface Checkpoint extends RunIdentity {
  schemaVersion: 1;
  runId: string;
  startedAt: string;
  updatedAt: string;
  stage: WorkflowStage;
  outcome?: Outcome;
  reason?: string;
  baseline?: BaselineResult;
  survivor?: MutationEvidence;
  investigator?: AgentReceipt;
  challengerAttempts: Attempt[];
  challenger?: { patchSha256: string; mutation: MutationEvidence };
  heldOut?: MutationEvidence;
  replay?: MutationEvidence;
  verifier?: AgentReceipt;
  refactorAttempts: Attempt[];
  refactor?: { patchSha256: string; evidence: GuardedRefactorResult; candidateSha?: string };
  refactorVerifier?: AgentReceipt;
  publicationDestination?: string;
  publication?: PublishCandidateResult;
  githubVerification?: VerifyCandidateResult;
  qualityGate?: VerifyGateResult;
  events: { at: string; stage: WorkflowStage; event: string; pid: number; attempt?: number }[];
}

/** Agent failures that say nothing about the case, so its checkpoint must stay resumable. */
export function isProviderLimit(reason: string | undefined): reason is string {
  return reason === "provider_rate_limited" || reason === "provider_unavailable";
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function atomicWrite(directory: string, name: string, data: string) {
  const file = join(directory, name);
  const temp = join(directory, "." + name + "." + randomUUID());
  try {
    writeFileSync(temp, data, { flag: "wx", flush: true, mode: 0o600 });
    renameSync(temp, file);
    const directoryFd = openSync(directory, "r");
    try {
      fsyncSync(directoryFd);
    } finally {
      closeSync(directoryFd);
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

export function lockRun(path: string) {
  const pid = process.pid;
  const owner = JSON.stringify({ pid, token: randomUUID() });
  const claim = () => writeFileSync(path, owner, { flag: "wx", flush: true, mode: 0o600 });
  try {
    claim();
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    const prior = readFileSync(path, "utf8");
    const previousPid: unknown = JSON.parse(prior).pid;
    if (typeof previousPid !== "number" || !Number.isInteger(previousPid) || previousPid < 1) {
      throw new Error("Invalid run lock");
    }
    try {
      process.kill(previousPid, 0);
      throw new Error("Run is locked by an active process");
    } catch (probe) {
      if (!(probe instanceof Error) || !("code" in probe) || probe.code !== "ESRCH") throw probe;
    }
    const recovery = path + ".reclaim";
    writeFileSync(recovery, owner, { flag: "wx", mode: 0o600 });
    try {
      if (readFileSync(path, "utf8") !== prior) throw new Error("Run lock changed during recovery");
      rmSync(path);
      claim();
    } finally {
      rmSync(recovery, { force: true });
    }
  }
  return () => {
    if (existsSync(path) && readFileSync(path, "utf8") === owner) rmSync(path);
  };
}

export function openRun(runDir: string, identity: RunIdentity, legacyConfigHash?: string) {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const close = lockRun(join(runDir, "active.lock"));
  try {
    const checkpointPath = join(runDir, "checkpoint.json");
    const at = new Date().toISOString();
    const resumed = existsSync(checkpointPath);
    const state: Checkpoint = resumed ? JSON.parse(readFileSync(checkpointPath, "utf8")) : {
      ...identity, schemaVersion: 1, runId: randomUUID(), startedAt: at, updatedAt: at,
      stage: "baseline", challengerAttempts: [], refactorAttempts: [], events: [],
    };
    if (state.schemaVersion !== 1 || !stages.includes(state.stage) || !Array.isArray(state.events) ||
        !Array.isArray(state.challengerAttempts) || !Array.isArray(state.refactorAttempts) ||
        Object.entries(identity).some(([key, value]) => state[key as keyof RunIdentity] !== value &&
          !(key === "configHash" && legacyConfigHash !== undefined && state.configHash === legacyConfigHash))) {
      throw new Error("Checkpoint identity or schema mismatch");
    }

    function save(stage: WorkflowStage, event: string, attempt?: number) {
      state.stage = stage;
      state.updatedAt = new Date().toISOString();
      state.events.push({ at: state.updatedAt, stage, event, pid: process.pid, ...(attempt === undefined ? {} : { attempt }) });
      atomicWrite(runDir, "checkpoint.json", JSON.stringify(state, null, 2) + "\n");
      atomicWrite(runDir, "events.jsonl", state.events.map(entry => JSON.stringify(entry)).join("\n") + "\n");
    }

    save(state.stage, resumed ? "run_resumed" : "run_started");
    return {
      state, save, close,
      writePatch(name: PatchName, data: string) {
        const hash = digest(data);
        const existing = name === "challenger.patch" ? state.challenger?.patchSha256 : state.refactor?.patchSha256;
        if (existing && (existing !== hash || digest(readFileSync(join(runDir, name), "utf8")) !== hash)) {
          throw new Error("Verified patch is immutable");
        }
        if (!existing) atomicWrite(runDir, name, data);
        return hash;
      },
      readPatch(name: PatchName, expected: string) {
        const data = readFileSync(join(runDir, name), "utf8");
        if (digest(data) !== expected) throw new Error("Verified patch hash mismatch");
        return data;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

function isContainedInRoot(candidatePath: string, rootPath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function allowedGitRoots(): string[] {
  const roots = [process.cwd(), tmpdir(), "/tmp"];
  const resolved: string[] = [];
  for (const root of roots) {
    if (!resolved.includes(root)) resolved.push(root);
    try {
      const real = realpathSync(root);
      if (!resolved.includes(real)) resolved.push(real);
    } catch {
      // Ignore unavailable optional roots (e.g. /tmp on non-POSIX hosts).
    }
  }
  return resolved;
}

export function runGit(cwd: string, args: string[], input?: string): string {
  if (!cwd || cwd.includes("\0")) throw new Error("Invalid Git working directory");
  const candidate = resolve(cwd);
  const roots = allowedGitRoots();
  if (!roots.some(root => isContainedInRoot(candidate, root))) {
    throw new Error("Git working directory escapes allowed roots");
  }
  const resolvedCwd = realpathSync(candidate);
  if (!roots.some(root => isContainedInRoot(resolvedCwd, root))) {
    throw new Error("Git working directory escapes allowed roots");
  }
  const info = lstatSync(resolvedCwd);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid Git working directory");
  const result = spawnSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: resolvedCwd, input, encoding: "utf8", timeout: 10_000, maxBuffer: 1_000_000,
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.status !== 0 || result.error) throw new Error("Local Git operation failed");
  return result.stdout;
}

export async function withScratch<T>(repositoryPath: string, revision: string, callback: (cwd: string) => Promise<T>): Promise<T> {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Invalid pinned revision");
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "falsegreen-worktree-"));
  const cwd = join(directory, "checkout");
  let added = false;
  try {
    runGit(repositoryPath, ["worktree", "add", "--detach", cwd, revision]);
    added = true;
    return await callback(cwd);
  } finally {
    try {
      if (added) runGit(repositoryPath, ["worktree", "remove", "--force", cwd]);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
}

export function capturePatch(cwd: string, allowedPaths: readonly string[]): string {
  const status = runGit(cwd, ["status", "--porcelain=v1", "--untracked-files=all", "-z"]);
  const files = status.split("\0").filter(Boolean);
  if (!files.length || files.some(entry => !/^ M /.test(entry) || !allowedPaths.includes(entry.slice(3)))) {
    throw new Error("Patch touched unauthorized files or staging state");
  }
  const diff = runGit(cwd, ["diff", "--no-ext-diff", "HEAD", "--", ...allowedPaths]);
  if (!diff) throw new Error("Patch is empty");
  return diff;
}
