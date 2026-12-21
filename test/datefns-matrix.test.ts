import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { dateFnsVerification } from '../src/datefns-matrix.ts';
import { dateFnsCaseKey } from '../src/datefns-probes.ts';
import { digest, runGit } from '../src/workflow-store.ts';

const testPath = 'pkgs/core/src/example/test.ts';
const mutationPath = 'pkgs/core/src/example/index.ts';
const runnerPath = 'pkgs/core/node_modules/vitest/vitest.mjs';
const challengerTestName = 'accepts [a+b] (boundary)';
const before = 'export const includes = offset => offset >= 2;\n';

test('holding out a reversed date pair requires a different input', () => {
  const first = `expect(formatDistance(new TZDate(1000, 'UTC'), new TZDate(0, 'UTC'))).toBe("in 1 second");`;
  const reversed = `expect(formatDistance(new TZDate(0, 'UTC'), new TZDate(1000, 'UTC'))).toBe("1 second ago");`;
  assert.equal(dateFnsCaseKey(first), dateFnsCaseKey(reversed));
  assert.notEqual(dateFnsCaseKey(first), dateFnsCaseKey(reversed.replace('1000', '2000')));
});

test('checks the actual additive test on pristine code in every zone and reuses only an exact replay', async t => {
  const root = mkdtempSync(join(tmpdir(), 'proofshift-datefns-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repositoryPath = join(root, 'checkout');
  const runDir = join(root, 'run');
  mkdirSync(repositoryPath);
  mkdirSync(runDir);
  const git = (args: string[]) => runGit(repositoryPath, args).trim();
  git(['init']);
  const repository = 'https://example.invalid/date-fns.git';
  git(['remote', 'add', 'origin', repository]);
  for (const path of [testPath, runnerPath]) mkdirSync(dirname(join(repositoryPath, path)), { recursive: true });
  writeFileSync(join(repositoryPath, testPath), 'ordinary\n');
  writeFileSync(join(repositoryPath, mutationPath), before);
  writeFileSync(join(repositoryPath, runnerPath), `
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const file = process.argv.find(arg => arg.startsWith('--reporter=')).slice('--reporter='.length);
const { default: Reporter } = await import(pathToFileURL(file));
const pattern = process.argv.find(arg => arg.startsWith('--testNamePattern='));
const [ordinary, mode] = readFileSync('src/example/test.ts', 'utf8').trim().split('\\n');
const unchanged = readFileSync('src/example/index.ts', 'utf8').includes('>=');
const title = ${JSON.stringify(challengerTestName)};
const tests = [];
function add(name, state) {
  const fullName = 'example > ' + name;
  if (pattern && !new RegExp(pattern.slice('--testNamePattern='.length)).test(fullName)) state = 'skipped';
  const errors = state === 'failed' ? [{name:'AssertionError', showDiff:true, actual:false, expected:true}] : [];
  tests.push({ name, fullName, result: () => ({ state, errors }) });
}
add(ordinary, 'passed');
if (mode) {
  const affected = process.env.TZ === 'Pacific/Apia';
  if (!(affected && mode === 'missing')) {
    add(title, (!unchanged && !(affected && mode === 'misses')) || affected && mode === 'fails' ? 'failed' :
      affected && mode === 'skips' ? 'skipped' : 'passed');
  }
}
const state = tests.some(test => test.result().state === 'failed') ? 'failed' : 'passed';
new Reporter().onTestRunEnd([{
  relativeModuleId: 'src/example/test.ts', state: () => state, errors: () => [],
  children: { allSuites: () => [], allTests: () => tests },
}], [], state);
process.exitCode = Number(state === 'failed');
`);
  git(['add', '.']);
  git(['-c', 'user.name=ProofShift Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture']);
  const target = {
    id: 'fixture', repository, revision: git(['rev-parse', 'HEAD']),
    install: [process.execPath, '-e', ''],
    tests: [{
      name: 'utc', runner: 'vitest' as const, command: [
        '/usr/bin/env', '-C', 'pkgs/core', 'TZ=UTC', process.execPath, 'node_modules/vitest/vitest.mjs',
      ],
    }],
    testPaths: [testPath],
    mutation: { path: mutationPath, line: 1, sourceSha256: digest(before), before: 'offset >= 2', after: 'offset > 2' },
  };
  const verify = dateFnsVerification(['UTC', 'Pacific/Apia']);
  const context = { runDir, signal: new AbortController().signal };
  const patchFor = (mode: string) => [
    'diff --git a/' + testPath + ' b/' + testPath,
    '--- a/' + testPath, '+++ b/' + testPath, '@@ -1 +1,2 @@', ' ordinary', '+' + mode, '',
  ].join('\n');
  const request = { repositoryPath, target, challengerTestName, challengerPatch: patchFor('passes') };
  const accepted = await verify(request, { ...context, phase: 'challenger' });
  assert.equal(accepted.verdict, 'killed', accepted.reason);
  assert.deepEqual(accepted.phaseResults.restored?.slice(1).map(suite => [suite.name, suite.status]).sort(),
    [['timezone-Pacific/Apia', 'passed'], ['timezone-UTC', 'passed']]);
  assert.deepEqual(accepted.phaseResults.challenged?.slice(1).map(suite => [suite.name, suite.status]).sort(),
    [['timezone-Pacific/Apia', 'assertion-failure'], ['timezone-UTC', 'assertion-failure']]);
  const receipt = readdirSync(runDir).find(file => file.startsWith('datefns-pristine-')) ?? '';
  assert.match(receipt, /^datefns-pristine-[a-f0-9]{64}\.json$/);
  const saved = readFileSync(join(runDir, receipt), 'utf8');
  assert.equal((await verify(request, { ...context, phase: 'replay' })).verdict, 'killed');
  assert.equal(readFileSync(join(runDir, receipt), 'utf8'), saved);

  for (const mode of ['fails', 'skips', 'missing']) {
    const rejected = await verify({ ...request, challengerPatch: patchFor(mode) }, { ...context, phase: 'holdout' });
    assert.equal(rejected.verdict, 'blocked', mode);
    assert.equal(rejected.phaseResults.restored?.find(suite => suite.name === 'timezone-Pacific/Apia')?.status,
      mode === 'fails' ? 'assertion-failure' : 'error');
  }
  const misses = await verify({ ...request, challengerPatch: patchFor('misses') }, { ...context, phase: 'holdout' });
  assert.equal(misses.verdict, 'blocked');
  assert.equal(misses.phaseResults.challenged?.find(suite => suite.name === 'timezone-Pacific/Apia')?.status, 'passed');
  assert.equal(readdirSync(runDir).length, 7);
  assert.equal(git(['status', '--porcelain']), '');
});
