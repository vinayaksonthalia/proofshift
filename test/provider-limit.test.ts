import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runCampaign, type CampaignCandidate } from '../src/campaign.ts';
import { runLocalInvestigation, type LocalInvestigationItem } from '../src/local-investigation.ts';
import type { MutationEvidence, MutationTarget } from '../src/mutation.ts';
import type { SonarCloud } from '../src/sonar.ts';
import { runWorkflow } from '../src/workflow.ts';

const agentRoute = { provider: 'groq' as const, model: 'openai/gpt-oss-120b', apiKey: 'fake-groq-key' };
const issueKey = 'fixture-issue';
type Reply = { status: number } | { text: string };

/** Replaces only the network. The Omega agent, checkpoints and scratch clones stay real. */
function provider(t: TestContext, replies: Reply[]) {
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const reply = replies.shift();
    assert.ok(reply, 'unexpected provider request');
    if ('status' in reply) return Response.json({ error: { message: 'limited' } }, { status: reply.status });
    const { model } = JSON.parse(String(init?.body));
    const chunk = (delta: unknown, finish_reason: string | null) =>
      'data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    return new Response(chunk({ role: 'assistant', content: reply.text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
}

function repository(t: TestContext, files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'falsegreen-provider-limit-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(runDir);
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'init');
  return { repo, runDir, revision: git('rev-parse', 'HEAD') };
}

const saved = (runDir: string) => JSON.parse(readFileSync(join(runDir, 'checkpoint.json'), 'utf8'));
const evidence = (targetId: string, revision: string, verdict: MutationEvidence['verdict']): MutationEvidence =>
  ({ targetId, revision, verdict, phaseResults: {} });

function localCase(t: TestContext, stage: 'investigate' | 'verify') {
  const { repo, runDir, revision } = repository(t, {
    'source.ts': 'export function parse(s: string) { return s; }\n',
    'test.ts': 'import { test } from "vitest";\nimport { parse } from "@/index.ts";\n',
  });
  const item: LocalInvestigationItem = {
    candidate: { targetId: 'calendar', revision, candidateId: 'limited-case' },
    target: {
      id: 'calendar', revision, repository: '', install: [], tests: [], testPaths: ['test.ts'],
      mutation: { path: 'source.ts', line: 1, sourceSha256: 'a'.repeat(64), before: 's', after: 's' },
    },
    localFinding: { engine: 'SonarJS ESLint', version: '4.2.3', ruleId: 'sonarjs/cyclomatic-complexity', path: 'source.ts', line: 1 },
    witness: ['expect(parse("a")).toBe("a");'], heldOut: ['expect(parse("b")).toBe("b");'],
  };
  const patch = 'verified patch fixture\n';
  const killed = evidence('calendar', revision, 'killed');
  writeFileSync(join(runDir, 'challenger.patch'), patch);
  writeFileSync(join(runDir, 'checkpoint.json'), JSON.stringify({
    ...item.candidate, configHash: 'fixture', issueKey: item.localFinding.ruleId, sonarBranch: 'local-audit',
    schemaVersion: 1, runId: 'fixture', startedAt: '', updatedAt: '', stage,
    challengerAttempts: [], refactorAttempts: [], events: [], survivor: evidence('calendar', revision, 'survived'),
    ...(stage === 'verify' && {
      challenger: { mutation: killed, patchSha256: createHash('sha256').update(patch).digest('hex') }, heldOut: killed,
    }),
  }));
  const run = (signal = new AbortController().signal) => runLocalInvestigation({
    item, repositoryPath: repo, runDir, configHash: 'fixture', signal,
    agents: { investigator: agentRoute, worker: agentRoute, tirionHome: '', executable: '' }, verify: async () => killed,
  });
  return { run, runDir };
}

for (const [status, reason] of [[429, 'provider_rate_limited'], [503, 'provider_unavailable']] as const) {
  test('local investigation keeps the investigate stage when the investigator gets HTTP ' + status, async t => {
    const { run, runDir } = localCase(t, 'investigate');
    provider(t, [{ status }]);
    const state = await run();
    assert.equal(state.stage, 'investigate');
    assert.equal(state.outcome, undefined);
    assert.equal(state.reason, reason);
    assert.equal(saved(runDir).stage, 'investigate');
    assert.equal(saved(runDir).investigator.failure, reason);
  });
}

test('local investigation resumes a rate-limited verifier to a decision and clears the limit reason', async t => {
  const { run, runDir } = localCase(t, 'verify');
  provider(t, [{ status: 429 }, { text: '{"decision":"accept-tests","reason":"local_assertion_verified"}' }]);
  assert.equal((await run()).stage, 'verify');
  assert.equal(saved(runDir).reason, 'provider_rate_limited');
  const resumed = await run();
  assert.equal(resumed.stage, 'done');
  assert.match(resumed.reason ?? '', /accepted local test evidence/);
});

test('an agent deferral about the evidence still ends the local investigation', async t => {
  const { run } = localCase(t, 'verify');
  provider(t, [{ text: '{"decision":"defer","reason":"assertion_weak"}' }]);
  const state = await run();
  assert.equal(state.stage, 'done');
  assert.equal(state.outcome, 'deferred');
  assert.equal(state.reason, 'assertion_weak');
});

function cloudCase(t: TestContext) {
  const units = 'milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|months?|mo|years?|yrs?|y';
  const source = '\n'.repeat(77) + '  /^(?<value>-?\\d*\\.?\\d+) *(?<unit>' + units + ')?$/i.exec(string);\n';
  const aliases = {
    Years: 'years year yrs yr y', Months: 'months month mo', Weeks: 'weeks week w', Days: 'days day d',
    Hours: 'hours hour hrs hr h', Minutes: 'minutes minute mins min m', Seconds: 'seconds second secs sec s',
    Milliseconds: 'milliseconds millisecond msecs msec ms',
  };
  const { repo, runDir, revision } = repository(t, {
    'src/index.ts': source,
    'README.md': Object.entries(aliases).map(([family, names]) =>
      'type ' + family + ' = ' + names.split(' ').map(name => "'" + name + "'").join(' | ')).join('\n') + '\n',
    'src/parse.test.ts': "import { it, expect } from '@jest/globals';\nimport { parse } from './index';\n",
  });
  const target: MutationTarget = {
    id: 'ms', repository: 'https://github.com/vercel/ms.git', revision, install: [], tests: [], testPaths: ['src/parse.test.ts'],
    mutation: { path: 'src/index.ts', line: 78, sourceSha256: createHash('sha256').update(source).digest('hex'), before: 'years?|yrs?|y', after: 'years?|yr|y' },
  };
  const issue = { key: issueKey, rule: 'typescript:S8786', path: 'src/index.ts', line: 78, status: 'OPEN' };
  const options = {
    repositoryPath: repo, runDir, target, candidateId: 'drop-yrs', issueKey, sonarBranch: 'main',
    sonar: { readBaseline: async () => ({ sha: revision, issues: [issue] }) } as unknown as SonarCloud,
    agentRoute, workerRoute: agentRoute, tirionHome: '', tirionExecutable: '',
  };
  return { options, runDir, revision, target };
}

test('Cloud workflow keeps the accepted tests when every refactor worker is unavailable', async t => {
  const { options: base, runDir, revision } = cloudCase(t);
  const fallback = { provider: 'groq' as const, model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' };
  const options = { ...base, workerRoute: { ...agentRoute, fallback } };
  await runWorkflow({ ...options, stopAt: 'survivor' });
  const patch = 'verified patch fixture\n';
  const killed = evidence('ms', revision, 'killed');
  const unavailable = (attempt: number, model: string) =>
    ({ attempt, worker: { status: 'failed', durationMs: 1, provider: 'groq', model, reason: 'provider_unavailable' } });
  writeFileSync(join(runDir, 'challenger.patch'), patch);
  writeFileSync(join(runDir, 'checkpoint.json'), JSON.stringify({
    ...saved(runDir), stage: 'refactor', outcome: 'tests-improved', survivor: evidence('ms', revision, 'survived'),
    challenger: { mutation: killed, patchSha256: createHash('sha256').update(patch).digest('hex') },
    heldOut: killed, replay: killed, verifier: { decision: 'accept-tests' },
    refactorAttempts: [unavailable(1, agentRoute.model), unavailable(2, fallback.model)],
  }));
  const state = await runWorkflow(options);
  // Looking only at the last attempt would go back to the first model, which already failed.
  assert.equal(state.refactorAttempts.length, 2);
  assert.equal(state.stage, 'done');
  assert.equal(state.outcome, 'tests-improved');
  assert.equal(state.reason, 'refactor_workers_unavailable');
});

test('Cloud workflow resumes a rate-limited investigator and clears the limit reason', async t => {
  const { options, runDir, revision, target } = cloudCase(t);
  await runWorkflow({ ...options, stopAt: 'survivor' });
  // The mutation engine needs the real target package, so start from its recorded result.
  writeFileSync(join(runDir, 'checkpoint.json'), JSON.stringify({
    ...saved(runDir), stage: 'investigate', survivor: evidence('ms', revision, 'survived'),
  }));
  provider(t, [{ status: 429 }, { text: '{"section":"source"}' }, { text: '{"decision":"strengthen","reason":"relevant_survivor"}' }]);
  const limited = await runWorkflow({ ...options, stopAt: 'challenge' });
  assert.equal(limited.stage, 'investigate');
  assert.equal(limited.outcome, undefined);
  assert.equal(saved(runDir).reason, 'provider_rate_limited');
  // Adding a backup model is the natural response to a limit, so it must not strand the paused case.
  const fallback = { provider: 'groq' as const, model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' };
  const resumed = await runWorkflow({ ...options, agentRoute: { ...agentRoute, fallback }, stopAt: 'challenge' });
  assert.equal(resumed.stage, 'challenge');
  assert.equal(resumed.reason, undefined);
  // Checkpoints written before this change included the agent fallback in their identity.
  const legacyHash = createHash('sha256').update(JSON.stringify({ target, attemptsLimit: 3, agentFallback: fallback.model })).digest('hex');
  writeFileSync(join(runDir, 'checkpoint.json'), JSON.stringify({ ...saved(runDir), configHash: legacyHash }));
  assert.equal((await runWorkflow({ ...options, agentRoute: { ...agentRoute, fallback }, stopAt: 'challenge' })).stage, 'challenge');
  await assert.rejects(runWorkflow({ ...options, maxAttempts: 2, stopAt: 'challenge' }), /identity/);
});

const candidate: CampaignCandidate = { targetId: 'ms', revision: 'a'.repeat(40), candidateId: 'drop-yrs' };
function campaign(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'falsegreen-limit-campaign-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const write = (dir: string, state: object) =>
    writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify({ ...candidate, schemaVersion: 1, ...state }));
  return { directory, write };
}
const settings = { candidates: [candidate], maxRetries: 2, retryDelayMs: 0, providerDelayMs: 0 };

test('campaign retries a provider-limited child until it completes', async t => {
  const { directory, write } = campaign(t);
  let calls = 0;
  const state = await runCampaign({ ...settings, directory, runCandidate: async (_candidate, dir) => {
    write(dir, ++calls < 3 ? { stage: 'investigate', reason: 'provider_rate_limited' } : { stage: 'done', outcome: 'tests-improved' });
  } });
  assert.equal(calls, 3);
  assert.equal(state.entries[0].status, 'done');
  assert.equal(state.entries[0].reason, undefined);
});

test('campaign leaves a child resumable when the provider limit outlasts its retries', async t => {
  const { directory, write } = campaign(t);
  let calls = 0;
  const limited = await runCampaign({ ...settings, directory, runCandidate: async (_candidate, dir) => {
    calls++;
    write(dir, { stage: 'verify', reason: 'provider_unavailable' });
  } });
  assert.equal(calls, 3);
  assert.equal(limited.entries[0].status, 'paused');
  assert.equal(limited.entries[0].reason, 'provider_unavailable');
  const later = await runCampaign({ ...settings, directory, runCandidate: async (_candidate, dir) =>
    write(dir, { stage: 'done', outcome: 'deferred' }) });
  assert.equal(later.entries[0].status, 'done');
});

test('campaign waits out the provider delay before retrying', async t => {
  const { directory, write } = campaign(t);
  const at: number[] = [];
  await runCampaign({ ...settings, providerDelayMs: 150, maxRetries: 1, directory, runCandidate: async (_candidate, dir) => {
    at.push(performance.now());
    write(dir, { stage: 'investigate', reason: 'provider_rate_limited' });
  } });
  assert.equal(at.length, 2);
  assert.ok(at[1] - at[0] >= 140, 'retried after ' + (at[1] - at[0]) + 'ms');
});

test('campaign stops waiting on every case once the provider limit has outlasted a full wait', async t => {
  const { directory } = campaign(t);
  const candidates = ['first', 'second', 'third', 'fourth'].map(candidateId => ({ ...candidate, candidateId }));
  const calls: string[] = [];
  const state = await runCampaign({ ...settings, candidates, directory, runCandidate: async (item, dir) => {
    calls.push(item.candidateId);
    const limited = item.candidateId !== 'third' && !(item.candidateId === 'fourth' && calls.filter(id => id === 'fourth').length === 2);
    writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify({ ...item, schemaVersion: 1,
      ...(limited ? { stage: 'investigate', reason: 'provider_rate_limited' } : { stage: 'done', outcome: 'deferred' }) }));
  } });
  // 'second' is tried once; after 'third' gets through, 'fourth' may wait again.
  assert.deepEqual(calls, ['first', 'first', 'first', 'second', 'third', 'fourth', 'fourth']);
  assert.deepEqual(state.entries.map(entry => entry.status), ['paused', 'paused', 'done', 'done']);
});
