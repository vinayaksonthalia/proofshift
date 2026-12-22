import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runEngineer } from './agents.ts';
import type { CampaignCandidate } from './campaign.ts';
import { configureTirionHome } from './cli-config.ts';
import { buildDateTestPatch } from './date-investigation.ts';
import { verifyMutation, type MutationEvidence, type MutationTarget } from './mutation.ts';
import { workerRouteForAttempt, type TirionRoute } from './worker.ts';
import { dateChallengerContext, runDateChallenger } from './workflow-date.ts';
import { investigatorSource, summarizeMutation } from './agent-evidence.ts';
import { capturePatch, digest, isProviderLimit, openRun, runGit, withScratch } from './workflow-store.ts';

export type LocalFinding = {
  engine: 'SonarJS ESLint';
  version: string;
  ruleId: string;
  path: string;
  line: number;
  complexityThreshold?: number;
};
export type LocalInvestigationItem = {
  candidate: CampaignCandidate;
  target: MutationTarget;
  localFinding: LocalFinding;
  witness: readonly string[];
  heldOut: readonly string[];
  oracle?: unknown;
  testFunction?: 'it' | 'test';
};
export type LocalAgentOptions = {
  investigator: TirionRoute;
  worker: TirionRoute;
  tirionHome: string;
  executable: string;
};
export type LocalVerification = (
  request: Parameters<typeof verifyMutation>[0],
  context: { runDir: string; phase: 'survivor' | 'challenger' | 'holdout' | 'replay'; signal: AbortSignal },
) => Promise<MutationEvidence>;

export async function runLocalInvestigation({
  item, repositoryPath, runDir, signal, agents, verify = verifyMutation, configHash, maxAttempts = 3,
}: {
  item: LocalInvestigationItem;
  repositoryPath: string;
  runDir: string;
  signal: AbortSignal;
  agents: LocalAgentOptions;
  verify?: LocalVerification;
  /** Existing calendar checkpoint identity when upgrading a previously created local campaign. */
  configHash?: string;
  maxAttempts?: number;
}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) throw new Error('Invalid local attempt limit');
  const { target, localFinding, witness, heldOut, candidate, oracle, testFunction } = item;
  if (target.id !== candidate.targetId || target.revision !== candidate.revision ||
      target.mutation.path !== localFinding.path || localFinding.engine !== 'SonarJS ESLint') {
    throw new Error('Invalid local investigation identity');
  }
  const run = openRun(runDir, {
    ...candidate, configHash: configHash ?? digest(JSON.stringify({
      item, maxAttempts, mode: 'local-agents', investigator: [agents.investigator.provider, agents.investigator.model],
      worker: [agents.worker.provider, agents.worker.model],
    })), issueKey: localFinding.ruleId, sonarBranch: 'local-audit',
  });
  const state = run.state as typeof run.state & { localFinding?: LocalFinding; localOracle?: unknown };
  const request = { target, repositoryPath };
  const challengerTestName = 'local calendar witness ' + candidate.candidateId;
  const agent = { runDir, route: agents.investigator, signal };
  const defer = (reason: string) => {
    state.reason = reason;
    state.outcome = 'deferred';
    run.save('done', 'local_audit_completed');
  };
  const pauseForProvider = (reason: string) => {
    state.reason = reason;
    run.save(state.stage, 'provider_limit_paused');
    return state;
  };
  try {
    while (state.stage !== 'done' && !signal.aborted) {
      switch (state.stage) {
        case 'baseline':
          state.localFinding = localFinding;
          if (oracle) state.localOracle = oracle;
          run.save('survivor', 'local_sonarjs_finding_verified');
          break;
        case 'survivor':
          state.survivor = await verify(request, { runDir, phase: 'survivor', signal });
          if (signal.aborted) break;
          if (state.survivor.verdict === 'survived') run.save('investigate', 'local_survivor_reproduced');
          else defer('Mutation did not pass the unchanged suite.');
          break;
        case 'investigate': {
          if (!witness.length || !heldOut.length) { defer('Local independent contract witnesses are missing.'); break; }
          const { source, contract, apis } = await withScratch(repositoryPath, target.revision, async workspacePath => ({
            ...investigatorSource(target, workspacePath), apis: dateChallengerContext(target, workspacePath).apis,
          }));
          state.investigator = await runEngineer({
            ...agent, role: 'investigator',
            evidence: {
              finding: localFinding, revision: target.revision, experimentVerdict: state.survivor?.verdict,
              mutation: target.mutation, publicApis: apis,
              scope: 'The audit verified the finding and mutation against this pinned file. A survived verdict verifies comparable passing original and mutated suites, including existing test identities. Judge whether the logic change in the flagged area could alter the public contract.',
            },
            evidenceSections: { finding: localFinding, execution: summarizeMutation(state.survivor), source: { source, contract } },
          });
          if (signal.aborted) break;
          if (isProviderLimit(state.investigator.failure)) return pauseForProvider(state.investigator.failure);
          if (state.survivor?.verdict !== 'survived') defer('Mutation did not pass the unchanged suite.');
          else if (state.investigator.decision === 'strengthen') {
            delete state.reason;
            run.save('challenge', 'local_investigator_delegated');
          } else defer(state.investigator.reason);
          break;
        }
        case 'challenge': {
          if (state.challengerAttempts.length >= maxAttempts) { defer('Local challenger attempts exhausted.'); break; }
          const previousAttempt = state.challengerAttempts.at(-1);
          const previousWorkers = state.challengerAttempts
            .map(item => item.worker)
            .filter((worker): worker is NonNullable<typeof worker> => Boolean(worker));
          const selectedRoute = workerRouteForAttempt(agents.worker, previousWorkers);
          if (!selectedRoute) { defer('All configured free worker routes unavailable.'); break; }
          const attempt = { attempt: state.challengerAttempts.length + 1 } as typeof state.challengerAttempts[number];
          const switchedRoute = selectedRoute.provider !== agents.worker.provider || selectedRoute.model !== agents.worker.model;
          const sameRouteAsPrevious = previousAttempt?.worker &&
            previousAttempt.worker.provider === selectedRoute.provider &&
            previousAttempt.worker.model === selectedRoute.model;
          const waitMs = sameRouteAsPrevious && previousAttempt.worker.reason === 'provider_unavailable' &&
            typeof previousAttempt.worker.retryAfterMs === 'number' && previousAttempt.worker.retryAfterMs > 0
            ? Math.min(previousAttempt.worker.retryAfterMs, 65_000)
            : 0;
          if (waitMs > 0) {
            await delay(waitMs, undefined, { signal }).catch(error => {
              if (!signal.aborted) throw error;
            });
            if (signal.aborted) break;
          }
          state.challengerAttempts.push(attempt);
          run.save('challenge', 'local_challenger_started', attempt.attempt);
          let patch: string | undefined;
          let fallbackHome: string | undefined;
          try {
            if (switchedRoute) {
              fallbackHome = mkdtempSync(join(tmpdir(), 'falsegreen-fallback-home-'));
              configureTirionHome(fallbackHome, selectedRoute);
            }
            const tirionHome = fallbackHome ?? agents.tirionHome;
            const previousPolicyReason = previousAttempt?.worker?.reason === 'assertion_policy_rejected'
              ? previousAttempt.worker.policyReason
              : undefined;
            patch = await withScratch(repositoryPath, target.revision, async workspacePath => {
              const result = await runDateChallenger({ target, heldOut, challengerTestName, testFunction }, workspacePath, {
                tirionHome, executable: agents.executable, route: selectedRoute, signal, finding: localFinding, previousPolicyReason,
              });
              attempt.worker = result.worker;
              const routeVerified = !switchedRoute || (
                result.worker.provider === selectedRoute.provider &&
                result.worker.model === selectedRoute.model &&
                result.worker.effectiveModel === selectedRoute.model
              );
              if (result.accepted && !routeVerified) {
                attempt.reason = 'local_challenger_route_mismatch';
                return undefined;
              }
              return result.accepted ? capturePatch(workspacePath, target.testPaths) : undefined;
            });
          } catch {
            attempt.reason = 'local_challenger_patch_rejected';
          } finally {
            if (fallbackHome) rmSync(fallbackHome, { recursive: true, force: true });
          }
          if (signal.aborted) break;
          if (!patch) { run.save('challenge', 'local_challenger_rejected', attempt.attempt); break; }
          const mutation = await verify({ ...request, challengerPatch: patch, challengerTestName }, { runDir, phase: 'challenger', signal });
          if (signal.aborted) break;
          attempt.mutation = mutation;
          if (mutation.verdict === 'killed') {
            const patchSha256 = run.writePatch('challenger.patch', patch);
            state.challenger = { mutation, patchSha256 };
            attempt.patchSha256 = patchSha256;
            run.save('holdout', 'local_witness_verified');
          } else run.save('challenge', 'local_challenger_did_not_kill', attempt.attempt);
          break;
        }
        case 'holdout': {
          if (state.challenger?.mutation.verdict !== 'killed') throw new Error('Verified local witness missing');
          run.readPatch('challenger.patch', state.challenger.patchSha256);
          const path = target.testPaths[0];
          const source = runGit(repositoryPath, ['show', target.revision + ':' + path]);
          const challenge = buildDateTestPatch(path, 'local calendar holdout ' + candidate.candidateId, heldOut, source, testFunction);
          state.heldOut = await verify({ ...request, ...challenge }, { runDir, phase: 'holdout', signal });
          if (signal.aborted) break;
          if (state.heldOut.verdict !== 'killed') defer('Separate local assertion did not reproduce the gap.');
          else run.save('verify', 'local_holdout_verified');
          break;
        }
        case 'verify': {
          if (!state.challenger || state.heldOut?.verdict !== 'killed') throw new Error('Local verified evidence missing');
          const challengerPatch = run.readPatch('challenger.patch', state.challenger.patchSha256);
          state.replay = await verify({ ...request, challengerPatch, challengerTestName }, { runDir, phase: 'replay', signal });
          if (signal.aborted) break;
          if (state.replay.verdict !== 'killed') { defer('Local independent replay failed.'); break; }
          state.verifier = await runEngineer({
            ...agent, role: 'verifier',
            evidence: { localFinding, mutation: target.mutation, challenger: summarizeMutation(state.challenger.mutation), challengerPatch,
              replay: summarizeMutation(state.replay), heldOut: summarizeMutation(state.heldOut),
              scope: 'Review local test strength and evidence. Cloud acceptance is tracked separately.' },
          });
          if (signal.aborted) break;
          if (isProviderLimit(state.verifier.failure)) return pauseForProvider(state.verifier.failure);
          defer(state.verifier.decision === 'accept-tests'
            ? 'Independent agent accepted local test evidence; Cloud acceptance is pending.'
            : state.verifier.reason);
          break;
        }
        default:
          throw new Error('Unexpected local investigation checkpoint stage');
      }
    }
    return state;
  } finally {
    run.close();
  }
}
