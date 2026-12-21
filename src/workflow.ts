import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { runEngineer } from "./agents.ts";
import { planInvestigation, buildHeldOutPatch, type InvestigationCandidate } from "./investigation.ts";
import { verifyMutation, type MutationTarget } from "./mutation.ts";
import { GitHubForkError, type CheckAppRef, type GitHubFork } from "./github.ts";
import { verifyGuardedRefactor } from "./refactor.ts";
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
  maxRefactorAttempts?: number;
  memoryPath?: string;
  publication?: {
    fork: GitHubFork;
    write: boolean;
    verification?: { taskId: string; checkName: string; checkApp: CheckAppRef };
  };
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

  const refactorLimit = options.maxRefactorAttempts ?? attemptsLimit;
  if (!Number.isInteger(refactorLimit) || refactorLimit < 1 || refactorLimit > attemptsLimit) {
    throw new Error("Invalid refactor attempt limit");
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
        case "refactor": {
          const challenger = state.challenger;
          if (!challenger || state.verifier?.decision !== "accept-tests" ||
              state.heldOut?.verdict !== "killed" || state.replay?.verdict !== "killed") {
            throw new Error("Missing independent evidence");
          }
          const challengerPatch = run.readPatch("challenger.patch", challenger.patchSha256);
          if (state.refactorAttempts.length >= refactorLimit) {
            state.reason = "refactor_attempts_exhausted";
            run.save("done", "tests_improved");
            break;
          }
          const attempt = { attempt: state.refactorAttempts.length + 1 } as Checkpoint["refactorAttempts"][number];
          state.refactorAttempts.push(attempt);
          run.save("refactor", "refactor_started", attempt.attempt);
          const { path, line } = candidate.target.mutation;
          let patch: string | undefined;
          try {
            patch = await withScratch(repositoryPath, revision, async workspacePath => {
              const sourceLine = readFileSync(join(workspacePath, path), "utf8").split("\n")[line - 1];
              const prompt = [
                "Return only the replacement regex line, including the existing /i.exec( suffix. No Markdown or explanation.",
                "Resolve Sonar S8786 by replacing the value group's numeric grammar with an optional minus followed by a noncapturing alternation.",
                "First branch consumes one or more digits followed optionally by a dot and one or more digits. Second branch starts with a dot followed by one or more digits.",
                "Use the \\d digit class, keep the named capture groups and preserve the entire unit grammar and everything outside the value group.",
                sourceLine,
              ].join("\n");
              attempt.worker = await runTirion({
                workspacePath, tirionHome: options.tirionHome, executable: options.tirionExecutable,
                prompt, regexLine: { path, line }, route: workerRoute, signal,
              });
              if (attempt.worker.status === "succeeded") return capturePatch(workspacePath, [path]);
            });
          } catch {
            attempt.reason = "refactor_patch_rejected";
          }
          if (patch && !signal?.aborted) {
            attempt.refactor = await verifyGuardedRefactor({ ...request, challengerPatch, refactorPatch: patch });
            if (attempt.refactor.passed) {
              attempt.patchSha256 = run.writePatch("refactor.patch", patch);
              state.refactor = { patchSha256: attempt.patchSha256, evidence: attempt.refactor };
              state.reason = "refactor_quality_evidence_pending";
              run.save("gate", "refactor_locally_verified", attempt.attempt);
              break;
            }
            attempt.reason = "refactor_verification_failed";
          }
          run.save("refactor", "refactor_incomplete", attempt.attempt);
          break;
        }
        case "gate": {
          const refactor = state.refactor;
          const challenger = state.challenger;
          if (!refactor?.evidence.passed || !challenger || state.verifier?.decision !== "accept-tests" ||
              state.heldOut?.verdict !== "killed" || state.replay?.verdict !== "killed") {
            throw new Error("Missing protected refactor evidence");
          }
          const challengerPatch = run.readPatch("challenger.patch", challenger.patchSha256);
          const refactorPatch = run.readPatch("refactor.patch", refactor.patchSha256);
          const handoff = options.publication;
          if (!handoff) return state;
          if (state.publicationDestination && state.publicationDestination !== handoff.fork.destination) {
            throw new Error("Publication destination changed");
          }
          if (!state.publication && handoff.write) {
            const files = await withScratch(repositoryPath, revision, async cwd => {
              runGit(cwd, ["apply", "--check", "-"], challengerPatch + refactorPatch);
              runGit(cwd, ["apply", "-"], challengerPatch + refactorPatch);
              const paths = [testPath, candidate.target.mutation.path];
              capturePatch(cwd, paths);
              return paths.map(path => ({ path, content: readFileSync(join(cwd, path), "utf8") }));
            });
            state.publicationDestination = handoff.fork.destination;
            run.save("gate", "candidate_publication_started");
            try {
              state.publication = await handoff.fork.publishCandidate({
                baseSha: revision,
                key: digest(JSON.stringify([candidate.id, issueKey, challenger.patchSha256, refactor.patchSha256])),
                files, write: true,
                title: "FalseGreen: simplify the ms parser regex and protect the " + candidate.id + " regression",
                body: "The pinned Jest suite, held-out mutation replay, and independent regex probes passed locally. " +
                  "Final acceptance awaits the exact revision's GitHub check and SonarQube quality gate.",
              });
              refactor.candidateSha = state.publication.sha;
              run.save("gate", "candidate_draft_published");
            } catch (error) {
              state.reason = error instanceof GitHubForkError ? error.code : "candidate_publication_failed";
              run.save("gate", "candidate_publication_incomplete");
              return state;
            }
          }
          if (!state.publication || !handoff.verification) return state;

          delete state.githubVerification;
          delete state.qualityGate;
          delete state.refactorVerifier;
          run.save("gate", "candidate_verification_started");
          const submission = { candidate: state.publication, sonar, ...handoff.verification };
          try {
            const checked = await handoff.fork.verifyCandidate(submission);
            const receipt = await runEngineer({
              ...agent, role: "refactor-verifier",
              evidence: { refactorPatch, challengerPatch, refactor: refactor.evidence, replay: state.replay,
                heldOut: state.heldOut, publication: state.publication, candidateChecks: checked },
            });
            if (signal?.aborted) return state;
            const confirmed = await handoff.fork.verifyCandidate(submission);
            if (confirmed.checkRun.id !== checked.checkRun.id ||
                confirmed.sonar.analysisId !== checked.sonar.analysisId ||
                confirmed.sha !== refactor.candidateSha) {
              state.reason = "candidate_evidence_changed";
              run.save("gate", "candidate_verification_incomplete");
              return state;
            }
            state.githubVerification = confirmed;
            state.qualityGate = confirmed.sonar;
            state.refactorVerifier = receipt;
            state.reason = receipt.reason;
            if (receipt.decision === "accept-refactor") {
              state.outcome = "verified-refactor";
              run.save("done", "refactor_verified");
            } else {
              run.save(receipt.failure ? "gate" : "done", "refactor_verifier_deferred");
            }
            return state;
          } catch (error) {
            state.reason = error instanceof GitHubForkError ? error.code : "candidate_verification_failed";
            run.save("gate", "candidate_verification_incomplete");
            return state;
          }
        }
      }
    }
    return state;
  } finally {
    run.close();
  }
}
