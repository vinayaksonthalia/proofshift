import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { runEngineer } from "./agents.ts";
import { planInvestigation, buildHeldOutPatch, type InvestigationCandidate } from "./investigation.ts";
import { verifyMutation, type MutationTarget } from "./mutation.ts";
import type { SonarCloud } from "./sonar.ts";
import { runTirion, type TirionRoute } from "./worker.ts";
import { openRun, digest, withScratch, capturePatch, runGit, type Checkpoint, type WorkflowStage } from "./workflow-store.ts";

export type WorkflowOptions = {
  repositoryPath: string;
  runDir: string;
  target: MutationTarget;
  candidateId?: string;
  issueKey: string;
  sonarBranch: string;
  sonar: SonarCloud;
  agentRoute: TirionRoute;
  workerRoute: TirionRoute;
  tirionHome: string;
  tirionExecutable: string;
  signal?: AbortSignal;
  stopAt?: WorkflowStage;
  maxAttempts?: number;
  memoryPath?: string;
};

export function isExactChallenger(base: string, changed: string, candidate: InvestigationCandidate): boolean {
  if (!changed.startsWith(base)) return false;
  const tail = changed.slice(base.length).trim();
  const title = JSON.stringify(candidate.challengerTestName);
  const input = JSON.stringify(candidate.witness.input);
  const expected = String(candidate.witness.expected);
  const statements = [
    `it(${title}, () => {`,
    `expect(parse(${input})).toBe(${expected});`,
    "});",
  ];
  const actual = tail.split("\n").map(line => line.trim());
  return actual.length === statements.length && actual.every((line, index) => line === statements[index]);
}

export async function runWorkflow(options: WorkflowOptions): Promise<Checkpoint> {
  const { repositoryPath, runDir, target, issueKey, sonarBranch, sonar, workerRoute, agentRoute, signal } = options;
  const candidates = planInvestigation({ repositoryPath, target });
  const candidate = options.candidateId ? candidates.find(item => item.id === options.candidateId) : candidates[0];
  if (!candidate) throw new Error("Unknown investigation candidate");
  const attemptsLimit = options.maxAttempts ?? candidate.maxAttempts;
  if (!Number.isInteger(attemptsLimit) || attemptsLimit < 1 || attemptsLimit > candidate.maxAttempts) {
    throw new Error("Invalid attempt limit");
  }

  const revision = target.revision;
  const run = openRun(runDir, {
    targetId: target.id, revision, candidateId: candidate.id, issueKey, sonarBranch,
    configHash: digest(JSON.stringify({ target, attemptsLimit })),
  });
  const { state } = run;
  const request = { repositoryPath, target: candidate.target };
  const testPath = candidate.target.testPaths[0];
  const agent = { runDir, route: agentRoute, signal, memoryPath: options.memoryPath };
  const defer = (reason: string) => {
    state.outcome = "deferred";
    state.reason = reason;
    run.save("done", "deferred");
  };

  try {
    while (state.stage !== "done" && state.stage !== options.stopAt && !signal?.aborted) {
      switch (state.stage) {
        case "baseline": {
          const baseline = await sonar.readBaseline({ branch: sonarBranch, sha: revision, issueKey });
          const issue = baseline.issues.find(issue => issue.key === issueKey);
          if (baseline.sha !== revision || issue?.rule !== "typescript:S8786" ||
              issue.path !== target.mutation.path || issue.line !== target.mutation.line ||
              !["OPEN", "CONFIRMED", "REOPENED"].includes(issue.status)) {
            defer("baseline_finding_mismatch");
            break;
          }
          state.baseline = baseline;
          run.save("survivor", "baseline_verified");
          break;
        }
        case "survivor":
          state.survivor = await verifyMutation(request);
          if (state.survivor.verdict !== "survived") defer("mutation_did_not_survive");
          else run.save("investigate", "survivor_reproduced");
          break;
        case "investigate":
          state.investigator = await runEngineer({
            ...agent, role: "investigator",
            evidence: {
              baseline: state.baseline, experiment: state.survivor, witness: candidate.witness, mutation: candidate.target.mutation,
              scope: "The registered finding and mutation share the same parser expression and pinned line. The proposed test protects an existing documented conversion before refactoring that expression. The fresh independent replay will check the witness before any tests-improved decision.",
            },
          });
          if (signal?.aborted) break;
          if (state.investigator.decision !== "strengthen") defer(state.investigator.reason);
          else run.save("challenge", "investigator_delegated");
          break;
        case "challenge": {
          if (state.challengerAttempts.length >= attemptsLimit) {
            defer("challenger_attempts_exhausted");
            break;
          }
          const attempt = { attempt: state.challengerAttempts.length + 1 } as Checkpoint["challengerAttempts"][number];
          state.challengerAttempts.push(attempt);
          run.save("challenge", "challenger_started", attempt.attempt);
          let patch: string | undefined;
          try {
            patch = await withScratch(repositoryPath, revision, async workspacePath => {
              const fullPath = join(workspacePath, testPath);
              const testSource = readFileSync(fullPath, "utf8");
              const assertion = { path: testPath, title: candidate.challengerTestName, ...candidate.witness };
              const prompt = [
                "Write one top-level TypeScript Jest test that checks the documented millisecond conversion of " +
                  JSON.stringify(assertion.input) + " with exact numeric expected value " + assertion.expected + ".",
                "The parser is already imported as parse. Use the exact title " + JSON.stringify(assertion.title) + ".",
                "Use double-quoted strings, it(title, () => { on line 1, expect(parse(input)).toBe(expected); on line 2, and }); on line 3.",
                "Return only those three lines.",
              ].join("\n");
              attempt.worker = await runTirion({
                workspacePath, tirionHome: options.tirionHome, executable: options.tirionExecutable,
                prompt, testAppend: assertion, route: workerRoute, signal,
              });
              if (attempt.worker.status !== "succeeded") return;
              if (!isExactChallenger(testSource, readFileSync(fullPath, "utf8"), candidate)) {
                attempt.reason = "assertion_policy_rejected";
                return;
              }
              return capturePatch(workspacePath, candidate.target.testPaths);
            });
          } catch {
            attempt.reason = "challenger_patch_rejected";
          }
          if (patch && !signal?.aborted) {
            attempt.mutation = await verifyMutation({ ...request, challengerPatch: patch, challengerTestName: candidate.challengerTestName });
            if (attempt.mutation.verdict === "killed") {
              attempt.patchSha256 = run.writePatch("challenger.patch", patch);
              state.challenger = { patchSha256: attempt.patchSha256, mutation: attempt.mutation };
              run.save("holdout", "challenger_verified", attempt.attempt);
              break;
            }
          }
          run.save("challenge", "challenger_incomplete", attempt.attempt);
          if (signal?.aborted) break;
          if (attempt.worker?.status === "failed" && !attempt.worker.sessionId && attempt.worker.exitCode !== 75) {
            defer("worker_startup_failed");
          } else if (attempt.worker?.reason === "provider_unavailable" && attempt.attempt < attemptsLimit) {
            await delay(5_000 * attempt.attempt, undefined, { signal }).catch(error => {
              if (!signal?.aborted) throw error;
            });
          }
          break;
        }
        case "holdout": {
          const testSource = runGit(repositoryPath, ["show", revision + ":" + testPath]);
          state.heldOut = await verifyMutation({ ...request, ...buildHeldOutPatch(candidate, testSource) });
          if (state.heldOut.verdict !== "killed") defer("held_out_replay_failed");
          else run.save("verify", "held_out_replay_verified");
          break;
        }
        case "verify": {
          const challenger = state.challenger;
          if (!challenger || state.heldOut?.verdict !== "killed") throw new Error("Missing independent evidence");
          const challengerPatch = run.readPatch("challenger.patch", challenger.patchSha256);
          state.replay = await verifyMutation({ ...request, challengerPatch, challengerTestName: candidate.challengerTestName });
          if (state.replay.verdict !== "killed") {
            defer("challenger_replay_failed");
            break;
          }
          state.verifier = await runEngineer({
            ...agent, role: "verifier",
            evidence: { challenger, challengerPatch, replay: state.replay, heldOut: state.heldOut, witness: candidate.witness },
          });
          if (signal?.aborted) break;
          if (state.verifier.decision !== "accept-tests") defer(state.verifier.reason);
          else {
            state.outcome = "tests-improved";
            state.reason = "refactor_quality_evidence_pending";
            run.save("refactor", "verifier_accepted_tests");
          }
          break;
        }
        case "refactor":
        case "gate":
          return state;
      }
    }
    return state;
  } finally {
    run.close();
  }
}
