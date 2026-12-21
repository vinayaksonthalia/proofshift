import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildChallengerPrompt, buildHeldOutPatch, planInvestigation } from '../src/investigation.ts';
import type { MutationTarget } from '../src/mutation.ts';

const pattern = 'milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|months?|mo|years?|yrs?|y';
const source = '\n'.repeat(77) + '  /^(?<value>-?\\d*\\.?\\d+) *(?<unit>' + pattern + ')?$/i.exec(string);\n';
const readme = [
  "type Years = 'years' | 'year' | 'yrs' | 'yr' | 'y'",
  "type Months = 'months' | 'month' | 'mo'",
  "type Weeks = 'weeks' | 'week' | 'w'",
  "type Days = 'days' | 'day' | 'd'",
  "type Hours = 'hours' | 'hour' | 'hrs' | 'hr' | 'h'",
  "type Minutes = 'minutes' | 'minute' | 'mins' | 'min' | 'm'",
  "type Seconds = 'seconds' | 'second' | 'secs' | 'sec' | 's'",
  "type Milliseconds = 'milliseconds' | 'millisecond' | 'msecs' | 'msec' | 'ms'",
].join('\n') + '\n';
const testSource = "import { it, expect } from '@jest/globals';\nimport { parse } from './index';\n";

function fixture() {
  const repositoryPath = mkdtempSync(join(tmpdir(), 'proofshift-investigation-'));
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: repositoryPath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git('init');
  mkdirSync(join(repositoryPath, 'src'));
  writeFileSync(join(repositoryPath, 'src/index.ts'), source);
  writeFileSync(join(repositoryPath, 'README.md'), readme);
  writeFileSync(join(repositoryPath, 'src/parse.test.ts'), testSource);
  git('add', '.');
  git('-c', 'user.name=ProofShift Test', '-c', 'user.email=tests@example.test',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'pinned fixture');
  const target: MutationTarget = {
    id: 'ms', repository: 'https://github.com/vercel/ms.git', revision: git('rev-parse', 'HEAD'),
    install: [], tests: [], testPaths: ['src/parse.test.ts'],
    mutation: {path: 'src/index.ts', line: 78, sourceSha256: createHash('sha256').update(source).digest('hex'),
      before: 'years?|yrs?|y', after: 'years?|yr|y'},
  };
  return {repositoryPath, target, git};
}

test('enumerates 39 distinct mutations from the pinned documented contract', t => {
  const {repositoryPath, target} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const cases = planInvestigation({repositoryPath, target});
  assert.equal(cases.length, 39);
  assert.equal(new Set(cases.map(candidate => candidate.id)).size, 39);
  assert.equal(new Set(cases.map(({target}) => source.replace(target.mutation.before, target.mutation.after))).size, 39);
  assert.deepEqual(cases[0].target.mutation, target.mutation);
  assert.equal(cases[0].id, 'drop-yrs');
  assert.deepEqual(cases[0].witness, {input: '2yrs', expected: 63_115_200_000});
  assert.deepEqual(cases[0].heldOut, {input: '-3 YRS', expected: -94_672_800_000});
  const yr = cases.find(candidate => candidate.id === 'drop-yr');
  assert.ok(yr?.target.mutation.after.endsWith('years?|yrs|y'));
  assert.ok(cases.every(candidate => candidate.maxAttempts === 3));
  assert.throws(() => planInvestigation({
    repositoryPath, target: {...target, mutation: {...target.mutation, sourceSha256: '0'.repeat(64)}},
  }), /fingerprint/);
});

test('supplies pinned context and keeps both curated inputs out of the handoff', t => {
  const {repositoryPath, target, git} = fixture();
  t.after(() => rmSync(repositoryPath, {recursive: true, force: true}));
  const candidate = planInvestigation({repositoryPath, target})[0];
  const prompt = buildChallengerPrompt(candidate, { source, contract: readme, tests: testSource, finding: { rule: 'S8786' } });
  assert.ok(!prompt.includes(candidate.witness.input));
  assert.ok(!prompt.includes(String(candidate.witness.expected)));
  assert.ok(prompt.includes("type Years ="));
  assert.ok(prompt.includes("S8786"));
  assert.ok(!prompt.includes(candidate.heldOut.input));
  assert.ok(!prompt.includes(String(candidate.heldOut.expected)));
  assert.ok(prompt.includes(candidate.target.mutation.after));
  const {challengerPatch, challengerTestName} = buildHeldOutPatch(candidate, testSource);
  assert.ok(challengerPatch.includes(candidate.heldOut.input));
  assert.ok(!challengerPatch.includes(candidate.witness.input));
  assert.notEqual(challengerTestName, candidate.challengerTestName);
  execFileSync('git', ['apply', '--check', '--index'], {cwd: repositoryPath, input: challengerPatch});
  assert.equal(git('status', '--porcelain'), '');
});
