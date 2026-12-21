import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyMutation, verifyRefactor, type MutationTarget } from '../src/mutation.ts';

const original = 'export const high = (value) => value >= 2;\n';
const challengerTestName = 'includes the boundary';
const challengerPatch = [
  'diff --git a/challenge.txt b/challenge.txt',
  '--- a/challenge.txt',
  '+++ b/challenge.txt',
  '@@ -1 +1,2 @@',
  ' baseline',
  '+boundary',
  '',
].join('\n');

function fixture() {
  const repositoryPath = mkdtempSync(join(tmpdir(), 'proofshift-fixture-'));
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: repositoryPath,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git('init');
  git('remote', 'add', 'origin', 'https://example.com/proofshift-fixture.git');
  writeFileSync(join(repositoryPath, 'candidate.mjs'), original);
  writeFileSync(join(repositoryPath, 'challenge.txt'), 'baseline\n');
  writeFileSync(join(repositoryPath, 'fake-jest.mjs'), `
import { readFileSync, writeFileSync } from 'node:fs';
import { high } from './candidate.mjs';
const fileFlag = process.argv.find(arg => arg.startsWith('--outputFile='));
const reportPath = fileFlag?.slice('--outputFile='.length) ??
  process.argv[process.argv.indexOf('--outputFile') + 1];
const challenged = readFileSync('challenge.txt', 'utf8').includes('boundary');
if (challenged && process.argv.includes('runner-error')) process.exit(1);
const failed = challenged && !high(2);
const focus = {
  title: 'includes the boundary',
  fullName: 'includes the boundary',
  status: failed ? 'failed' : 'passed',
  failureDetails: failed ? [{matcherResult: {name: 'toBe', expected: true, actual: false, pass: false}}] : [],
};
const baseline = {title: 'supports ordinary values', fullName: 'supports ordinary values', status: 'passed', failureDetails: []};
writeFileSync(reportPath, JSON.stringify({
  success: !failed, wasInterrupted: false, numRuntimeErrorTestSuites: 0,
  numTotalTestSuites: 1, numPassedTestSuites: failed ? 0 : 1, numFailedTestSuites: failed ? 1 : 0,
  numTotalTests: challenged ? 2 : 1, numPassedTests: challenged && !failed ? 2 : 1,
  numFailedTests: failed ? 1 : 0, numPendingTests: 0, numTodoTests: 0,
  testResults: [{ name: 'challenge.txt', assertionResults: challenged ? [baseline, focus] : [baseline] }],
}));
process.exitCode = Number(failed);
`);
  git('add', '.');
  git('-c', 'user.name=ProofShift Test', '-c', 'user.email=tests@example.test',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'fixture');

  const target: MutationTarget = {
    id: 'fixture',
    repository: 'https://example.com/proofshift-fixture.git',
    revision: git('rev-parse', 'HEAD'),
    install: [process.execPath, '-e', ''],
    tests: ['node', 'edge'].map(name => ({
      name,
      command: [process.execPath, 'fake-jest.mjs'],
    })),
    testPaths: ['challenge.txt'],
    mutation: {
      path: 'candidate.mjs',
      line: 1,
      sourceSha256: createHash('sha256').update(original).digest('hex'),
      before: 'value >= 2',
      after: 'value > 2',
    },
  };
  return {repositoryPath, target, git};
}

test('records both suites through a verified kill and leaves the checkout clean', async t => {
  const {repositoryPath, target, git} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const originalWorktrees = git('worktree', 'list', '--porcelain');

  const result = await verifyMutation({repositoryPath, target, challengerPatch, challengerTestName});

  assert.equal(result.verdict, 'killed', result.reason);
  for (const phase of ['baseline', 'mutant', 'challenged', 'restored'] as const) {
    assert.equal(result.phaseResults[phase]?.length, 2, phase);
  }
  assert.equal(readFileSync(join(repositoryPath, 'candidate.mjs'), 'utf8'), original);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('worktree', 'list', '--porcelain'), originalWorktrees);
});

test('blocks a stale source fingerprint and a challenger outside its test paths', async t => {
  const {repositoryPath, target} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const stale = await verifyMutation({
    repositoryPath,
    target: {...target, mutation: {...target.mutation, sourceSha256: '0'.repeat(64)}},
  });
  assert.equal(stale.verdict, 'blocked');

  const unexpectedPatch = [
    'diff --git a/candidate.mjs b/candidate.mjs',
    '--- a/candidate.mjs',
    '+++ b/candidate.mjs',
    '@@ -1 +1 @@',
    '-' + original.trim(),
    '+export const high = () => false;',
    '',
  ].join('\n');
  const unexpected = await verifyMutation({
    repositoryPath, target, challengerPatch: unexpectedPatch, challengerTestName,
  });
  assert.equal(unexpected.verdict, 'blocked');
  assert.equal(readFileSync(join(repositoryPath, 'candidate.mjs'), 'utf8'), original);
});

test('a command failure without a Jest matcher failure cannot kill a mutation', async t => {
  const {repositoryPath, target} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  target.tests[0].command.push('runner-error');

  const result = await verifyMutation({repositoryPath, target, challengerPatch, challengerTestName});

  assert.equal(result.verdict, 'blocked');
});

test('records the unchallenged survivor and checks the original source with frozen challenge', async t => {
  const {repositoryPath, target, git} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const survivor = await verifyMutation({repositoryPath, target});
  assert.equal(survivor.verdict, 'survived', survivor.reason);
  assert.equal(survivor.phaseResults.baseline?.length, 2);
  assert.equal(survivor.phaseResults.mutant?.length, 2);
  const refactorPatch = [
    'diff --git a/candidate.mjs b/candidate.mjs',
    '--- a/candidate.mjs',
    '+++ b/candidate.mjs',
    '@@ -1 +1 @@',
    '-' + original.trim(),
    '+export const high = (value) => !(value < 2);',
    '',
  ].join('\n');
  const result = await verifyRefactor({repositoryPath, target, challengerPatch, refactorPatch});
  assert.equal(result.passed, true);
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every(suite => suite.totalTests === 2));
  assert.equal(git('status', '--porcelain'), '');
});

test('rejects a test patch that changes file mode', async t => {
  const {repositoryPath, target} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const result = await verifyMutation({
    repositoryPath, target, challengerTestName,
    challengerPatch: challengerPatch.replace(
      '--- a/challenge.txt',
      'old mode 100644\nnew mode 100755\n--- a/challenge.txt',
    ),
  });
  assert.equal(result.verdict, 'blocked');
});

test('a matcher failure in an unexpected test is blocked', async t => {
  const {repositoryPath, target} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const result = await verifyMutation({
    repositoryPath, target, challengerPatch, challengerTestName: 'different test',
  });
  assert.equal(result.verdict, 'blocked');
});

test('Vitest preserves pre-existing skips and rejects a runtime error during a challenger assertion', async t => {
  const {repositoryPath, target, git} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  writeFileSync(join(repositoryPath, 'fake-vitest.mjs'), `
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { high } from './candidate.mjs';
const file = process.argv.find(arg => arg.startsWith('--reporter=')).slice('--reporter='.length);
const { default: Reporter } = await import(pathToFileURL(file));
const challenged = readFileSync('challenge.txt','utf8').includes('boundary');
const failed = challenged && !high(2);
const state = failed ? 'failed' : 'passed';
const makeTest = (name, result) => ({name, fullName: name, result: () => result});
const tests = [
  makeTest('supports ordinary values', {state: 'passed'}),
  makeTest('known skip', {state: challenged && process.argv.includes('changed-skip') ? 'passed' : 'skipped'}),
];
if (challenged) tests.push(makeTest('includes the boundary', {
  state,
  errors: failed ? [{name:'AssertionError',showDiff:true,actual:false,expected:true}] : [],
}));
const modules = [{
  relativeModuleId:'challenge.txt', state:()=>state, errors:()=>[],
  children:{allTests:()=>tests, allSuites:()=>[]},
}];
new Reporter().onTestRunEnd(modules, failed && process.argv.includes('runtime-error') ? [new Error('runtime error')] : [], state);
process.exitCode = Number(failed);
`);
  git('add', 'fake-vitest.mjs');
  git('-c', 'user.name=ProofShift Test', '-c', 'user.email=tests@example.test',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'vitest fixture');
  target.revision = git('rev-parse', 'HEAD');
  target.tests = [{name: 'vitest', command: [process.execPath, 'fake-vitest.mjs'], runner: 'vitest'}];
  const request = {repositoryPath, target, challengerPatch, challengerTestName};
  const valid = await verifyMutation(request);
  assert.equal(valid.verdict, 'killed', valid.reason);
  assert.equal(valid.phaseResults.challenged?.[0].skippedTests, 1);
  assert.deepEqual(valid.phaseResults.challenged?.[0].failedTestNames, [challengerTestName]);

  target.tests[0].command.push('runtime-error');
  const runtime = await verifyMutation(request);
  assert.equal(runtime.verdict, 'blocked');
  assert.equal(runtime.phaseResults.challenged?.[0].status, 'error');

  target.tests[0].command.pop();
  target.tests[0].command.push('changed-skip');
  const changedSkip = await verifyMutation(request);
  assert.equal(changedSkip.verdict, 'blocked');
});
