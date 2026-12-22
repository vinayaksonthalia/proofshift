import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoverTransitions } from '../src/calendar-timezones.ts';
import { configureTirionHome } from '../src/cli-config.ts';
import { runLocalInvestigation, type LocalInvestigationItem } from '../src/local-investigation.ts';

test('independent Intl transition oracle covers fractional folds, gaps, and full-day dateline skips', () => {
  const lordHowe = discoverTransitions('Australia/Lord_Howe', 2024);
  assert.equal(lordHowe.length, 2);
  assert.deepEqual(lordHowe.map(item => [item.type, item.laterMinutes - item.priorMinutes, item.expected]), [
    ['fold', -30, '2024-04-06T14:45:00.000Z'],
    ['gap', 30, '2024-10-05T15:45:00.000Z'],
  ]);
  const apia = discoverTransitions('Pacific/Apia', 2011).find(item => item.laterMinutes - item.priorMinutes === 1440);
  assert.equal(apia?.input, '2011-12-30T12:00:00.000');
  assert.equal(apia?.expected, '2011-12-30T22:00:00.000Z');
  assert.deepEqual(discoverTransitions('UTC', 2024), []);
  assert.throws(() => discoverTransitions('UTC', 2024.5));
});

test('a blocked unchanged-suite experiment defers without model calls and stays completed', async t => {
  const runDir = mkdtempSync(join(tmpdir(), 'falsegreen-local-investigation-test-'));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const revision = 'a'.repeat(40);
  const targetId = 'calendar';
  const item: LocalInvestigationItem = {
    candidate: { targetId, revision, candidateId: 'missing-regression' },
    target: {
      id: targetId, revision, repository: '', install: [], tests: [], testPaths: ['test.ts'],
      mutation: { path: 'source.ts', line: 12, sourceSha256: 'a'.repeat(64), before: 'x', after: 'y' },
    },
    localFinding: { engine: 'SonarJS ESLint', version: '4.2.3', ruleId: 'sonarjs/cyclomatic-complexity', path: 'source.ts', line: 3 },
    witness: [], heldOut: [],
  };
  let calls = 0;
  const options = {
    item, repositoryPath: runDir, runDir, signal: new AbortController().signal,
    agents: { investigator: { provider: 'groq' as const, model: 'intentionally-invalid' },
      worker: { provider: 'groq' as const, model: 'intentionally-invalid' }, tirionHome: '', executable: '' },
    verify: async () => {
      calls++;
      return { targetId, revision, verdict: 'blocked' as const, phaseResults: {} };
    },
  };
  const first = await runLocalInvestigation(options);
  const second = await runLocalInvestigation(options);
  assert.equal(calls, 1);
  assert.equal(first.outcome, 'deferred');
  assert.equal(second.stage, 'done');
  assert.equal(second.investigator, undefined);
});

test('local challenger genuinely fails over with isolated fallback home and enforces effective_model', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'falsegreen-local-failover-test-')));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  const primaryHome = join(root, 'primary-home');
  const executable = join(root, 'fake-tirion');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(repo);
  mkdirSync(runDir);
  mkdirSync(primaryHome, { mode: 0o700 });
  writeFileSync(join(repo, 'source.ts'), 'export function parse(s: string) { return s; }\n');
  writeFileSync(join(repo, 'test.ts'), 'import { test } from "vitest";\nimport { parse } from "@/index.ts";\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

  const primary = {
    provider: 'groq' as const,
    model: 'qwen/qwen3.8-27b',
    apiKey: 'fake-groq-key',
    fallback: { provider: 'groq' as const, model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' },
  };
  configureTirionHome(primaryHome, primary);

  writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const val = k => args[args.indexOf(k) + 1];
const model = val('--build-base-model');
const home = process.env.TIRION_HOME;
const toml = fs.readFileSync(path.join(home, 'config', 'user-settings.toml'), 'utf8');
if (model === 'qwen/qwen3.8-27b') {
  if (home !== ${JSON.stringify(primaryHome)}) process.exit(81);
  if (!toml.includes('base_model = "qwen/qwen3.8-27b"')) process.exit(82);
  console.error('error: provider request failed: Groq 429 rate limit exceeded, try again in 5s');
  console.log(JSON.stringify({ schema_version: 1, session_id: 'sess_1111111111111111', provider: 'groq', configured_model: model, exit_code: 1, exit_classification: 'failure', outcome: { status: 'failed' } }));
  process.exit(1);
}
if (model === 'openai/gpt-oss-20b') {
  // Fallback MUST run in an isolated home pinned to the fallback model, never the primary home.
  if (home === ${JSON.stringify(primaryHome)}) process.exit(83);
  if (!toml.includes('base_model = "openai/gpt-oss-20b"')) process.exit(84);
  if (!toml.includes('build_base_model_fallback = "openai/gpt-oss-20b"')) process.exit(85);
}
const proposal = { api: 'parse', args: ['2024-01-01', 'YYYY-MM-DD'], result: 'iso', expected: '2024-01-01T00:00:00.000Z' };
console.log(JSON.stringify({ schema_version: 1, session_id: 'sess_2222222222222222', provider: 'groq', configured_model: model, effective_model: model, exit_code: 0, exit_classification: 'success', outcome: { status: 'completed' }, incomplete: false, sandbox_degraded: false, approval_bypass: false, final_text: JSON.stringify(proposal), usage: { session: { input_tokens: 50, output_tokens: 15, estimated_usd_micros: 0, provider_requests: [{ requested_provider: 'groq', requested_model: model, served_model: model }] } } }));
process.exit(0);
`, { mode: 0o700 });

  const item: LocalInvestigationItem = {
    candidate: { targetId: 'calendar', revision, candidateId: 'failover-case' },
    target: {
      id: 'calendar', revision, repository: '', install: [], tests: [], testPaths: ['test.ts'],
      mutation: { path: 'source.ts', line: 1, sourceSha256: 'a'.repeat(64), before: 's', after: 's' },
    },
    localFinding: { engine: 'SonarJS ESLint', version: '4.2.3', ruleId: 'sonarjs/cyclomatic-complexity', path: 'source.ts', line: 1 },
    witness: ['expect(parse("2024-02-02").toISOString()).toBe("2024-02-02T00:00:00.000Z");'],
    heldOut: ['expect(parse("2024-03-03").toISOString()).toBe("2024-03-03T00:00:00.000Z");'],
  };

  // Seed checkpoint directly at challenge stage to avoid invoking an investigator LLM.
  const configHash = 'test-failover-hash';
  writeFileSync(join(runDir, 'checkpoint.json'), JSON.stringify({
    ...item.candidate, configHash, issueKey: item.localFinding.ruleId, sonarBranch: 'local-audit',
    schemaVersion: 1, runId: 'run-failover', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    stage: 'challenge', challengerAttempts: [], refactorAttempts: [], events: [],
    localFinding: item.localFinding, survivor: { targetId: 'calendar', revision, verdict: 'survived', phaseResults: {} },
  }));

  const state = await runLocalInvestigation({
    item, repositoryPath: repo, runDir, signal: new AbortController().signal, configHash, maxAttempts: 2,
    agents: { investigator: primary, worker: primary, tirionHome: primaryHome, executable },
    verify: async (_req, ctx) => ({
      targetId: 'calendar', revision,
      verdict: ctx.phase === 'challenger' ? 'blocked' as const : 'survived' as const,
      phaseResults: {},
    }),
  });

  assert.equal(state.challengerAttempts.length, 2);
  assert.equal(state.challengerAttempts[0].worker?.provider, 'groq');
  assert.equal(state.challengerAttempts[0].worker?.model, 'qwen/qwen3.8-27b');
  assert.equal(state.challengerAttempts[0].worker?.reason, 'provider_unavailable');
  assert.equal(state.challengerAttempts[0].worker?.errorCategory, 'rate_limited');
  assert.equal(state.challengerAttempts[1].worker?.provider, 'groq');
  assert.equal(state.challengerAttempts[1].worker?.model, 'openai/gpt-oss-20b');
  assert.equal(state.challengerAttempts[1].worker?.effectiveModel, 'openai/gpt-oss-20b');
  assert.equal(state.challengerAttempts[1].worker?.status, 'succeeded');
  // Primary home remains pinned to primary model and untouched.
  assert.match(readFileSync(join(primaryHome, 'config', 'user-settings.toml'), 'utf8'), /base_model = "qwen\/qwen3\.8-27b"/);
});

test('local challenger defers immediately when all configured free worker routes are unavailable', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'falsegreen-all-unavail-test-')));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  const primaryHome = join(root, 'primary-home');
  const executable = join(root, 'fake-tirion');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(repo);
  mkdirSync(runDir);
  mkdirSync(primaryHome, { mode: 0o700 });
  writeFileSync(join(repo, 'source.ts'), 'export function parse(s: string) { return s; }\n');
  writeFileSync(join(repo, 'test.ts'), 'import { test } from "vitest";\nimport { parse } from "@/index.ts";\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

  const primary = {
    provider: 'groq' as const,
    model: 'qwen/qwen3.8-27b',
    apiKey: 'fake-groq-key',
    fallbacks: [{ provider: 'groq' as const, model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' }],
  };
  configureTirionHome(primaryHome, primary);

  writeFileSync(executable, `#!${process.execPath}
const args = process.argv.slice(2);
const model = args[args.indexOf('--build-base-model') + 1];
console.error('error: provider request failed: Groq 429 rate limit exceeded');
console.log(JSON.stringify({ schema_version: 1, session_id: 'sess_3333333333333333', provider: 'groq', configured_model: model, exit_code: 1, exit_classification: 'failure', outcome: { status: 'failed' } }));
process.exit(1);
`, { mode: 0o700 });

  const item: LocalInvestigationItem = {
    candidate: { targetId: 'calendar', revision, candidateId: 'all-routes-unavail' },
    target: {
      id: 'calendar', revision, repository: '', install: [], tests: [], testPaths: ['test.ts'],
      mutation: { path: 'source.ts', line: 1, sourceSha256: 'a'.repeat(64), before: 's', after: 's' },
    },
    localFinding: { engine: 'SonarJS ESLint', version: '4.2.3', ruleId: 'sonarjs/cyclomatic-complexity', path: 'source.ts', line: 1 },
    witness: ['expect(parse("2024-02-02").toISOString()).toBe("2024-02-02T00:00:00.000Z");'],
    heldOut: ['expect(parse("2024-03-03").toISOString()).toBe("2024-03-03T00:00:00.000Z");'],
  };

  const configHash = 'test-all-unavail-hash';
  writeFileSync(join(runDir, 'checkpoint.json'), JSON.stringify({
    ...item.candidate, configHash, issueKey: item.localFinding.ruleId, sonarBranch: 'local-audit',
    schemaVersion: 1, runId: 'run-unavail', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    stage: 'challenge', challengerAttempts: [], refactorAttempts: [], events: [],
    localFinding: item.localFinding, survivor: { targetId: 'calendar', revision, verdict: 'survived', phaseResults: {} },
  }));

  const state = await runLocalInvestigation({
    item, repositoryPath: repo, runDir, signal: new AbortController().signal, configHash, maxAttempts: 3,
    agents: { investigator: primary, worker: primary, tirionHome: primaryHome, executable },
    verify: async () => ({ targetId: 'calendar', revision, verdict: 'survived' as const, phaseResults: {} }),
  });

  // Only 2 attempts (primary + fallback), NOT 3 — stopped cleanly instead of looping blind 429s.
  assert.equal(state.challengerAttempts.length, 2);
  assert.equal(state.outcome, 'deferred');
  assert.equal(state.reason, 'All configured free worker routes unavailable.');
});
