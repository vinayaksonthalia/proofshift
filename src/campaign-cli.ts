#!/usr/bin/env node
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runCampaign } from './campaign.ts';
import { configureTirionHome, route } from './cli-config.ts';
import { planDateInvestigation } from './date-investigation.ts';
import { planInvestigation } from './investigation.ts';
import type { MutationTarget } from './mutation.ts';
import { SonarCloud } from './sonar.ts';
import { runWorkflow } from './workflow.ts';
import { digest } from './workflow-store.ts';

type Manifest = {
  targets: {
    id: 'ms' | 'date-and-time';
    repositoryPath: string;
    projectKey: string;
    sonarBranch: string;
    candidates: { id: string; issueKey?: string }[];
  }[];
};

function loadPlan(path: string) {
  const manifest: Manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(manifest.targets) || !manifest.targets.length ||
      new Set(manifest.targets.map(target => target.id)).size !== manifest.targets.length) {
    throw new Error('Manifest requires unique registered targets');
  }
  return manifest.targets.flatMap(({ id, repositoryPath, projectKey, sonarBranch, candidates }) => {
    if ((id !== 'ms' && id !== 'date-and-time') ||
        ![repositoryPath, projectKey, sonarBranch].every(value => typeof value === 'string' && value.trim()) ||
        !Array.isArray(candidates) || !candidates.length) throw new Error('Invalid campaign target');
    const repository = realpathSync(resolve(dirname(path), repositoryPath));
    const target: MutationTarget = JSON.parse(readFileSync(new URL('../configs/' + id + '.json', import.meta.url), 'utf8'));
    const plan = (id === 'date-and-time' ? planDateInvestigation : planInvestigation)({ repositoryPath: repository, target });
    return candidates.map(({ id: candidateId, issueKey }) => {
      const selected = plan.find(item => item.id === candidateId);
      const registeredKey = selected && 'issueKey' in selected ? selected.issueKey : undefined;
      const key = issueKey ?? registeredKey;
      if (!selected || typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(key) ||
          (registeredKey && registeredKey !== key)) throw new Error('Invalid candidate or issue identity');
      return {
        candidate: { targetId: id, revision: target.revision, candidateId }, selectedTarget: selected.target,
        target, repositoryPath: repository, projectKey, sonarBranch, issueKey: key,
      };
    });
  });
}

const { values } = parseArgs({ options: {
  manifest: { type: 'string' }, run: { type: 'string' }, memory: { type: 'string' },
  'max-attempts': { type: 'string' }, help: { type: 'boolean', short: 'h' },
} });
if (values.help) {
  console.log('Usage: npm run campaign -- --manifest <plan.json> --run <private run directory> [--max-attempts 1..3] [--memory <database>]');
} else {
  let home: string | undefined;
  try {
    const tirionExecutable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
    if (!values.manifest || !values.run || !tirionExecutable) throw new Error('Campaign configuration is incomplete');
    const maxAttempts = values['max-attempts'] === undefined ? 3 : Number(values['max-attempts']);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) throw new Error('Invalid worker attempt limit');
    const plan = loadPlan(resolve(values.manifest));
    const agentRoute = route('AGENT');
    const workerRoute = route('WORKER');
    const signal = new AbortController();
    process.once('SIGINT', () => signal.abort());
    process.once('SIGTERM', () => signal.abort());
    const tirionHome = mkdtempSync(join(realpathSync(tmpdir()), 'falsegreen-campaign-tirion-'));
    home = tirionHome;
    configureTirionHome(tirionHome, workerRoute);
    const byCandidate = new Map(plan.map(item => [JSON.stringify(item.candidate), item]));
    const directory = resolve(values.run);
    const state = await runCampaign({
      directory, candidates: plan.map(item => item.candidate), signal: signal.signal,
      planContext: digest(JSON.stringify({
        plan, maxAttempts, testsOnly: true, host: process.env.SONAR_HOST_URL,
        agent: [agentRoute.provider, agentRoute.model], worker: [workerRoute.provider, workerRoute.model],
      })),
      resolveTarget: candidate => byCandidate.get(JSON.stringify(candidate))?.selectedTarget,
      async runCandidate(candidate, runDir) {
        const item = byCandidate.get(JSON.stringify(candidate));
        if (!item) throw new Error('Candidate absent from campaign plan');
        await runWorkflow({
          ...item, candidateId: candidate.candidateId, runDir,
          sonar: new SonarCloud({ projectKey: item.projectKey, token: process.env.SONAR_TOKEN, hostUrl: process.env.SONAR_HOST_URL }),
          agentRoute, workerRoute, tirionExecutable, tirionHome, maxAttempts, testsOnly: true,
          signal: signal.signal, memoryPath: values.memory ? resolve(values.memory) : undefined,
        });
      },
    });
    console.log(JSON.stringify({
      campaignId: state.campaignId,
      completed: state.entries.filter(entry => entry.status === 'done').length,
      failed: state.entries.filter(entry => entry.status === 'failed').length,
      scheduled: state.entries.length,
      report: join(directory, 'morning-report.html'),
    }));
    if (state.entries.some(entry => entry.status !== 'done')) process.exitCode = 1;
  } catch {
    console.error('FalseGreen campaign stopped. Verify the manifest, provider settings and local checkpoints.');
    process.exitCode = 1;
  } finally {
    if (home) rmSync(home, { recursive: true, force: true });
  }
}
