import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { loadExhaustionLedger } from '../src/datefns-audit.ts';
import { dateFnsVerification } from '../src/datefns-matrix.ts';
import { dateFnsCaseKey } from '../src/datefns-probes.ts';
import { calendarContractAssertions, coreExtraContractAssertions, tokenContractAssertions } from '../src/datefns-followup-probes.ts';
import { runDateFnsProcess } from '../src/datefns-process.ts';
import { dateFnsOffsetProfiles, profileTimes } from '../src/datefns-offset-profiles.ts';
import { digest, runGit } from '../src/workflow-store.ts';

const testPath = 'pkgs/core/src/example/test.ts';
const mutationPath = 'pkgs/core/src/example/index.ts';
const runnerPath = 'pkgs/core/node_modules/vitest/vitest.mjs';
const challengerTestName = 'accepts [a+b] (boundary)';
const before = 'export const includes = offset => offset >= 2;\n';

test('quarterly offset profiles prioritize existing IANA representatives and record unsupported fixed offsets', () => {
  const zones = ['UTC', 'Africa/Monrovia', 'America/New_York', 'America/Detroit',
    'Asia/Kathmandu', 'UTC+05:45', 'UTC-12:00', 'UTC-04:30'];
  const selected = dateFnsOffsetProfiles(zones, ['America/Detroit', 'UTC']);
  assert.deepEqual(selected.zones, ['America/Detroit', 'UTC', 'Asia/Kathmandu', 'Etc/GMT+12']);
  assert.deepEqual(selected.profiles.map(profile => profile.offsets), [
    [-300, -240, -240, -240], [0, 0, 0, 0], [345, 345, 345, 345],
    [-720, -720, -720, -720], [-270, -270, -270, -270],
  ]);
  assert.equal(selected.profiles.at(-1)?.representative, null);
  assert.deepEqual(selected.profiles.flatMap(profile => profile.members).toSorted(), zones.toSorted());
});

test('aborting a verification process stops its descendant workers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'proofshift-datefns-process-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const heartbeat = join(root, 'heartbeat');
  const worker = `require('node:fs').appendFileSync(${JSON.stringify(heartbeat)}, 'x');`;
  const program = `require('node:child_process').spawn(process.execPath, [
    '-e', ${JSON.stringify(worker + 'setInterval(() => {' + worker + '}, 10);')},
  ], { stdio: 'ignore', detached: true }); setInterval(() => {}, 1000);`;
  const controller = new AbortController();
  const running = runDateFnsProcess(process.execPath, ['-e', program], root, {}, controller.signal, 10_000);
  for (let wait = 0; !existsSync(heartbeat) && wait < 100; wait++) await delay(10);
  assert.ok(existsSync(heartbeat), 'descendant was active');
  controller.abort();
  assert.deepEqual(await running, { exitCode: null, timedOut: false });
  const stopped = readFileSync(heartbeat, 'utf8');
  await delay(100);
  assert.equal(readFileSync(heartbeat, 'utf8'), stopped);
  const timeout = await runDateFnsProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], root, {}, new AbortController().signal, 75);
  assert.deepEqual(timeout, { exitCode: null, timedOut: true });
});
test('holding out a reversed date pair requires a different input', () => {
  const first = `expect(formatDistance(new TZDate(1000, 'UTC'), new TZDate(0, 'UTC'))).toBe("in 1 second");`;
  const reversed = `expect(formatDistance(new TZDate(0, 'UTC'), new TZDate(1000, 'UTC'))).toBe("1 second ago");`;
  assert.equal(dateFnsCaseKey(first), dateFnsCaseKey(reversed));
  assert.notEqual(dateFnsCaseKey(first), dateFnsCaseKey(reversed.replace('1000', '2000')));
  const parse = 'expect(+parse("2024-366", "yyyy-DDD", new UTCDate(1000))).toBe(1);';
  assert.equal(dateFnsCaseKey(parse), dateFnsCaseKey(parse.replace('1000', '2000')));
  assert.notEqual(dateFnsCaseKey(parse), dateFnsCaseKey(parse.replace('2024-366', '2020-366')));
});

test('follow-up corpora describe distinct documented input cases with syntactically valid assertions', () => {
  for (const [build, names] of [
    [calendarContractAssertions, ['addMonths', 'differenceInBusinessDays', 'set', 'eachMonthOfInterval',
      'eachQuarterOfInterval', 'eachYearOfInterval', 'intervalToDuration', 'milliseconds', 'getOverlappingDaysInIntervals']],
    [coreExtraContractAssertions, ['differenceInDays', 'add', 'getWeekOfMonth', 'areIntervalsOverlapping',
      'max', 'min', 'getISOWeekYear', 'getWeekYear']],
    [tokenContractAssertions, ['parse', 'format']],
  ] as const) {
    for (const helper of names) {
      const assertions = build(helper);
      assert.ok(assertions.length > 10, helper);
      assert.ok(new Set(assertions.map(dateFnsCaseKey)).size > 1);
      assert.equal(new Set(assertions).size, assertions.length);
      for (const statement of assertions) assert.doesNotThrow(() => new Function(statement));
    }
  }
});

test('differenceInDays checks catch every ignored clock unit on at least two distinct cases', () => {
  const day = 86_400_000;
  const fixedOffset = /'?"?(UTC|Asia\/Kathmandu|Pacific\/Marquesas)"?'?\)/;
  const assertions = coreExtraContractAssertions('differenceInDays').filter(text => fixedOffset.test(text));
  const failures = (precision: number) => assertions.filter(text => {
    let passed = true;
    const expect = (actual: number) => ({ toBe(expected: number) { passed = Object.is(actual, expected); } });
    const floor = (time: number) => Math.floor(time / precision) * precision;
    const differenceInDays = (later: Date, earlier: Date) => Math.trunc((floor(+later) - floor(+earlier)) / day) || 0;
    class TZDate extends Date { constructor(time: number, _zone: string) { super(time); } }
    new Function('expect', 'differenceInDays', 'TZDate', text)(expect, differenceInDays, TZDate);
    return !passed;
  });
  assert.deepEqual(failures(1), []);
  for (const precision of [1000, 60_000, 3_600_000, day]) {
    assert.ok(new Set(failures(precision).map(dateFnsCaseKey)).size >= 2, 'precision ' + precision);
  }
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
  writeFileSync(join(repositoryPath, 'pkgs/core/vitest.config.ts'),
    'enabled: true,\nprovider: playwright(),\ninstances: [{ browser: "chromium" }],\n' +
    '// enabled: true,\nprovider: playwright(),\ninstances: [{ browser: "chromium" }],\n');
  writeFileSync(join(repositoryPath, runnerPath), `
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const file = process.argv.find(arg => arg.startsWith('--reporter=')).slice('--reporter='.length);
const { default: Reporter } = await import(pathToFileURL(file));
const pattern = process.argv.find(arg => arg.startsWith('--testNamePattern='));
const browser = process.argv.includes('browser');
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
    add(title, (!unchanged && !(affected && mode === 'misses')) || affected && (mode === 'fails' || browser && mode === 'browserFails') ? 'failed' :
      affected && mode === 'skips' ? 'skipped' : 'passed');
  }
}
const state = tests.some(test => test.result().state === 'failed') ? 'failed' : 'passed';
const modules = [{
  relativeModuleId: 'src/example/test.ts', state: () => state, errors: () => [],
  children: { allSuites: () => [], allTests: () => tests },
}];
if (browser) {
  const config = readFileSync('vitest.config.ts','utf8');
  const sentinel = readFileSync('src/falsegreen-browser-environment/test.ts','utf8');
  const name = 'falsegreen verifies browser timezone';
  const selected = !pattern || new RegExp(pattern.slice('--testNamePattern='.length)).test(name);
  const valid = selected && sentinel.includes(name) && config.includes('timezoneId') &&
    process.env.VITE_FALSEGREEN_BROWSER_ZONE === process.env.TZ &&
    (!sentinel.includes('VITE_FALSEGREEN_BROWSER_OFFSETS') ||
      process.env.VITE_FALSEGREEN_BROWSER_OFFSETS === JSON.stringify(${JSON.stringify(profileTimes)}.map(time => -new Date(time).getTimezoneOffset() || 0)));
  modules.push({
    relativeModuleId: 'src/falsegreen-browser-environment/test.ts', state: () => valid ? 'passed' : 'skipped', errors: () => [],
    children: { allSuites: () => [], allTests: () => [{ name, fullName: name,
      result: () => ({ state: valid ? 'passed' : 'skipped' }) }] },
  });
}
new Reporter().onTestRunEnd(modules, [], state);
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
  const browserVerify = dateFnsVerification(['UTC', 'Pacific/Apia'], ['UTC', 'Pacific/Apia']);
  const browserAccepted = await browserVerify(request, { ...context, phase: 'challenger' });
  assert.equal(browserAccepted.verdict, 'killed', browserAccepted.reason);
  assert.deepEqual(browserAccepted.phaseResults.restored?.filter(suite => suite.name.startsWith('chromium-'))
    .map(suite => [suite.name, suite.status]), [
      ['chromium-timezone-UTC', 'passed'], ['chromium-timezone-Pacific/Apia', 'passed'],
    ]);
  const browserRejected = await browserVerify({ ...request, challengerPatch: patchFor('browserFails') }, { ...context, phase: 'holdout' });
  assert.equal(browserRejected.verdict, 'blocked');
  assert.equal(browserRejected.phaseResults.restored?.find(suite => suite.name === 'chromium-timezone-Pacific/Apia')?.status, 'assertion-failure');
  const profiles = dateFnsOffsetProfiles(['UTC', 'Pacific/Apia', 'UTC-04:30'], ['Pacific/Apia', 'UTC']);
  const profileVerify = dateFnsVerification(['UTC', 'Pacific/Apia'], profiles.zones, profiles);
  assert.equal((await profileVerify(request, { ...context, phase: 'replay' })).verdict, 'killed');
  assert.ok(readdirSync(runDir).some(file => file.startsWith('datefns-chromium-profiles-pristine-')));
  assert.ok(readdirSync(runDir).some(file => file.startsWith('datefns-chromium-pristine-')));
  assert.equal(git(['status', '--porcelain']), '');
});

test('loadExhaustionLedger validates schema, rejects symlinks and oversized files, and merges IDs', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'proofshift-ledger-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const valid = join(root, 'ledger.json');
  writeFileSync(valid, JSON.stringify({
    version: 1,
    exhausted: ['parseiso-276-c83e6159a8', 'drop-yrs'],
    excludedPrior: ['parseiso-319-5f6cb2cdad', 'parseiso-276-25b254ac66'],
  }));
  const loaded = loadExhaustionLedger(valid, root);
  assert.deepEqual([...loaded].sort(), [
    'drop-yrs',
    'parseiso-276-25b254ac66',
    'parseiso-276-c83e6159a8',
    'parseiso-319-5f6cb2cdad',
  ]);
  const badId = join(root, 'bad-id.json');
  writeFileSync(badId, JSON.stringify({ exhausted: ['../escape'] }));
  assert.throws(() => loadExhaustionLedger(badId, root), /Invalid exhaustion ledger candidate ID/);
  const empty = join(root, 'empty.json');
  writeFileSync(empty, JSON.stringify({ version: 1 }));
  assert.throws(() => loadExhaustionLedger(empty, root), /no candidate lists/);
  const huge = join(root, 'huge.json');
  writeFileSync(huge, JSON.stringify({ exhausted: ['a'.repeat(210_000)] }));
  assert.throws(() => loadExhaustionLedger(huge, root), /Invalid exhaustion ledger file/);
  const link = join(root, 'link.json');
  symlinkSync(valid, link);
  assert.throws(() => loadExhaustionLedger(link, root), /Invalid exhaustion ledger file/);
  // Reject path traversal escaping allowed base directory
  assert.throws(() => loadExhaustionLedger('../outside.json', root), /escapes allowed directory/);
});
