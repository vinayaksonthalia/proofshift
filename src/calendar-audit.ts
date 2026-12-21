#!/usr/bin/env node
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runCampaign } from './campaign.ts';
import { route, configureTirionHome } from './cli-config.ts';
import { runLocalInvestigation, type LocalAgentOptions, type LocalFinding } from './local-investigation.ts';
import { calendarContracts, calendarTransitionContract } from './calendar-contracts.ts';
import { buildDateTestPatch } from './date-investigation.ts';
import { verifyMutation, type MutationTarget } from './mutation.ts';
import { digest, openRun, runGit } from './workflow-store.ts';

export function planAudit(repositoryPath: string, tools: string, only?: string[]) {
  const require = createRequire(join(realpathSync(tools), 'package.json'));
  const { Linter } = require('eslint');
  const sonarjs = require('eslint-plugin-sonarjs');
  const parser = require('@typescript-eslint/parser');
  const { version } = require('eslint-plugin-sonarjs/package.json');
  const linter = new Linter();
  const target: MutationTarget = JSON.parse(readFileSync(new URL('../configs/date-and-time.json', import.meta.url), 'utf8'));
  const inventory = [...calendarContracts, calendarTransitionContract];
  const selected = only?.length ? inventory.filter(contract => only.includes(contract.id)) : inventory;
  if (only?.some(id => !selected.some(contract => contract.id === id))) throw new Error('Unknown calendar contract');

  const readPinned = (file: string) => runGit(repositoryPath, ['show', target.revision + ':' + file]);
  return selected.map(contract => {
    const { id, path, ruleId, findingLine, before, after, testPath, witness, heldOut } = contract;
    const source = readPinned(path);
    const policy = 'complexityThreshold' in contract ? contract.complexityThreshold : undefined;
    const messages: { ruleId: string; line: number }[] = linter.verify(source, [{
      files: ['**/*.ts'], languageOptions: { parser, ecmaVersion: 2022, sourceType: 'module' },
      plugins: { sonarjs }, rules: { [ruleId]: policy === undefined ? 'error' : ['error', { threshold: policy }] },
    }], { filename: path });
    if (!messages.some(message => message.ruleId === ruleId && message.line === findingLine)) {
      throw new Error('Expected local SonarJS finding absent');
    }
    const offset = source.indexOf(before);
    if (offset < 0 || source.indexOf(before, offset + before.length) !== -1) {
      throw new Error('Pinned calendar mutation anchor missing or ambiguous');
    }
    const line = source.slice(0, offset).split('\n').length;
    const localFinding: LocalFinding = { engine: 'SonarJS ESLint', version, ruleId, path, line: findingLine, ...(policy === undefined ? {} : { complexityThreshold: policy }) };
    const test = readPinned(testPath);
    return {
      candidate: { targetId: target.id, revision: target.revision, candidateId: id },
      target: { ...target, install: [...target.install, '--offline'], testPaths: [testPath],
        mutation: { path, line, sourceSha256: digest(source), before, after } },
      localFinding, ...('oracle' in contract ? { oracle: contract.oracle } : {}), witness: buildDateTestPatch(testPath, 'local calendar witness ' + id, witness, test),
      heldOut: buildDateTestPatch(testPath, 'local calendar holdout ' + id, heldOut, test),
    };
  });
}

export async function runCalendarCandidate(
  item: ReturnType<typeof planAudit>[number], repositoryPath: string, runDir: string, signal: AbortSignal,
  agents?: LocalAgentOptions,
) {
  const { target, localFinding, witness, heldOut, candidate } = item;
  const contract = [...calendarContracts, calendarTransitionContract].find(contract => contract.id === candidate.candidateId);
  if (!contract) throw new Error('Local contract missing');
  if (agents) {
    return runLocalInvestigation({
      item: { candidate, target, localFinding, witness: contract.witness, heldOut: contract.heldOut, oracle: item.oracle },
      repositoryPath, runDir, signal, agents,
      maxAttempts: candidate.candidateId === 'dateline-gap-fallback' ? 2 : 3,
      configHash: digest(JSON.stringify({ item, mode: 'local-agents',
        investigator: [agents.investigator.provider, agents.investigator.model], worker: [agents.worker.provider, agents.worker.model],
      })),
    });
  }
  const run = openRun(runDir, {
    ...candidate, configHash: digest(JSON.stringify(item)), issueKey: localFinding.ruleId, sonarBranch: 'local-audit',
  });
  const state = run.state as typeof run.state & { localFinding?: LocalFinding; localOracle?: unknown };
  const request = { target, repositoryPath };
  const defer = (reason: string) => {
    state.reason = reason;
    state.outcome = 'deferred';
    run.save('done', 'local_audit_completed');
  };
  try {
    while (state.stage !== 'done' && !signal.aborted) {
      switch (state.stage) {
        case 'baseline':
          state.localFinding = localFinding;
          if (item.oracle) state.localOracle = item.oracle;
          run.save('survivor', 'local_sonarjs_finding_verified');
          break;
        case 'survivor':
          state.survivor = await verifyMutation(request);
          if (state.survivor.verdict === 'survived') run.save('challenge', 'local_survivor_reproduced');
          else defer('Mutation did not pass the unchanged suite.');
          break;
        case 'challenge': {
          const mutation = await verifyMutation({ ...request, ...witness });
          if (mutation.verdict === 'killed') {
            const patchSha256 = run.writePatch('challenger.patch', witness.challengerPatch);
            state.challenger = { mutation, patchSha256 };
            run.save('holdout', 'local_witness_verified');
          } else {
            state.challenger = { mutation, patchSha256: digest(witness.challengerPatch) };
            defer('Local witness did not demonstrate an assertion-specific kill.');
          }
          break;
        }
        case 'holdout':
          if (state.challenger?.mutation.verdict !== 'killed') throw new Error('Verified local witness missing');
          run.readPatch('challenger.patch', state.challenger.patchSha256);
          state.heldOut = await verifyMutation({ ...request, ...heldOut });
          if (state.heldOut.verdict !== 'killed') defer('Separate local assertion did not reproduce the gap.');
          else defer('Local witness and separate held-out assertion reproduced the gap. Cloud acceptance is pending.');
          break;
        default:
          throw new Error('Unexpected local audit checkpoint stage');
      }
    }
  } finally {
    run.close();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    repo: { type: 'string' }, tools: { type: 'string' }, run: { type: 'string' },
    only: { type: 'string', multiple: true }, agents: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: npm run calendar:audit -- --repo <pinned date-and-time clone> --tools <local lint package directory> --run <run directory> [--only <contract>] [--agents]');
  } else {
    let home: string | undefined;
    let detail = 'Provide --repo, --tools and --run. The lint tool directory must already contain ESLint, SonarJS and the TypeScript ESLint parser.';
    try {
      if (!values.repo || !values.tools || !values.run) throw new Error('Missing arguments');
      detail = 'Confirm the pinned revision and local ESLint, SonarJS and TypeScript ESLint parser installation.';
      const repositoryPath = realpathSync(values.repo);
      const plan = planAudit(repositoryPath, values.tools, values.only);
      let agents: LocalAgentOptions | undefined;
      if (values.agents) {
        const executable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
        if (!executable) throw new Error('Tirion executable missing');
        const investigator = route('AGENT'), worker = route('WORKER');
        home = mkdtempSync(join(realpathSync(tmpdir()), 'falsegreen-local-audit-'));
        configureTirionHome(home, worker);
        agents = { investigator, worker, tirionHome: home, executable };
      }
      const signal = new AbortController();
      process.once('SIGINT', () => signal.abort());
      process.once('SIGTERM', () => signal.abort());
      detail = 'Inspect campaign and child checkpoint evidence in the run directory.';
      const state = await runCampaign({
        directory: resolve(values.run), candidates: plan.map(item => item.candidate), signal: signal.signal,
        planContext: digest(JSON.stringify(agents ? { plan, mode: 'local-agents',
          investigator: [agents.investigator.provider, agents.investigator.model], worker: [agents.worker.provider, agents.worker.model], } : plan)),
        resolveTarget: candidate => plan.find(item => item.candidate.candidateId === candidate.candidateId)?.target,
        runCandidate: (candidate, runDir) => {
          const item = plan.find(item => item.candidate.candidateId === candidate.candidateId);
          if (!item) throw new Error('Unregistered calendar contract');
          return runCalendarCandidate(item, repositoryPath, runDir, signal.signal, agents);
        },
      });
      console.log(JSON.stringify({ campaignId: state.campaignId, report: join(resolve(values.run), 'morning-report.html') }));
      if (state.entries.some(entry => entry.status !== 'done')) process.exitCode = 1;
    } catch {
      console.error(detail);
      process.exitCode = 1;
    } finally {
      if (home) rmSync(home, { recursive: true, force: true });
    }
  }
}
