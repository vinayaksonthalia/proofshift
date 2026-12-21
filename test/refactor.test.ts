import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyGuardedRefactor } from '../src/refactor.ts';
import type { MutationTarget } from '../src/mutation.ts';

const pattern = 'milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|months?|mo|years?|yrs?|y';
const originalLine = '    /^(?<value>-?\\d*\\.?\\d+) *(?<unit>' + pattern + ')?$/i.exec(';
const types = [
  "type Years = 'years' | 'year' | 'yrs' | 'yr' | 'y';",
  "type Months = 'months' | 'month' | 'mo';",
  "type Weeks = 'weeks' | 'week' | 'w';",
  "type Days = 'days' | 'day' | 'd';",
  "type Hours = 'hours' | 'hour' | 'hrs' | 'hr' | 'h';",
  "type Minutes = 'minutes' | 'minute' | 'mins' | 'min' | 'm';",
  "type Seconds = 'seconds' | 'second' | 'secs' | 'sec' | 's';",
  "type Milliseconds = 'milliseconds' | 'millisecond' | 'msecs' | 'msec' | 'ms';",
];
const source = types.join('\n') + '\n'.repeat(69) + '  const match =\n' + originalLine + '\n      str,\n    );\n';
const challenge = [
  'diff --git a/src/parse.test.ts b/src/parse.test.ts',
  '--- a/src/parse.test.ts',
  '+++ b/src/parse.test.ts',
  '@@ -1 +1,2 @@',
  ' baseline',
  '+boundary',
  '',
].join('\n');

function regexPatch(after: string) {
  return [
    'diff --git a/src/index.ts b/src/index.ts', '--- a/src/index.ts', '+++ b/src/index.ts',
    '@@ -77,3 +77,3 @@', '   const match =', '-' + originalLine, '+' + after, '       str,', '',
  ].join('\n');
}

function fixture() {
  const repositoryPath = mkdtempSync(join(tmpdir(), 'proofshift-refactor-'));
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: repositoryPath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git('init');
  git('remote', 'add', 'origin', 'https://example.com/refactor-fixture.git');
  mkdirSync(join(repositoryPath, 'src'));
  writeFileSync(join(repositoryPath, 'src/index.ts'), source);
  writeFileSync(join(repositoryPath, 'src/parse.test.ts'), 'baseline\n');
  writeFileSync(join(repositoryPath, 'runner.mjs'), `
import {readFileSync,writeFileSync} from 'node:fs';
const report=process.argv.find(x=>x.startsWith('--outputFile=')).slice('--outputFile='.length);
const tests=readFileSync('src/parse.test.ts','utf8').trim().split('\\n')
  .map(title=>({title,fullName:title,status:'passed',failureDetails:[]}));
writeFileSync(report,JSON.stringify({success:true,wasInterrupted:false,numRuntimeErrorTestSuites:0,
  numTotalTestSuites:1,numPassedTestSuites:1,numFailedTestSuites:0,numTotalTests:tests.length,
  numPassedTests:tests.length,numFailedTests:0,numPendingTests:0,numTodoTests:0,
  testResults:[{assertionResults:tests}]}));
`);
  git('add', '.');
  git('-c', 'user.name=ProofShift Test', '-c', 'user.email=tests@example.test',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'fixture');
  const target: MutationTarget = {
    id:'ms', repository:'https://example.com/refactor-fixture.git', revision:git('rev-parse','HEAD'),
    install:[process.execPath,'-e',''], tests:['node','edge'].map(name=>({name,command:[process.execPath,'runner.mjs']})),
    testPaths:['src/parse.test.ts'],
    mutation:{path:'src/index.ts',line:78,sourceSha256:createHash('sha256').update(source).digest('hex'),
      before:'years?|yrs?|y',after:'years?|yr|y'},
  };
  return {repositoryPath, target, git};
}

test('accepts only the semantics-preserving regex simplification and frozen suites', async t => {
  assert.equal(source.split('\n')[77], originalLine);
  const {repositoryPath, target, git} = fixture();
  t.after(() => rmSync(repositoryPath,{recursive:true,force:true}));
  const worktrees = git('worktree','list','--porcelain');
  const equivalent = originalLine.replace('years?|yrs?|y','y(?:ears?|rs?)?');
  const result = await verifyGuardedRefactor({repositoryPath,target,challengerPatch:challenge,refactorPatch:regexPatch(equivalent)});
  assert.equal(result.passed,true,result.reason);
  assert.equal(result.differential.mismatches,0);
  assert.ok(result.differential.tested >= 1000);
  assert.equal(result.results.length,2);
  assert.ok(result.results.every(suite=>suite.totalTests === 2));
  assert.equal(git('status','--porcelain'),'');
  assert.equal(git('worktree','list','--porcelain'),worktrees);
});

test('detects alias loss and refuses other changes before running frozen suites', async t => {
  const {repositoryPath,target} = fixture();
  t.after(() => rmSync(repositoryPath,{recursive:true,force:true}));
  const broken = originalLine.replace('years?|yrs?|y','years?|yr|y');
  const result = await verifyGuardedRefactor({repositoryPath,target,challengerPatch:challenge,refactorPatch:regexPatch(broken)});
  assert.equal(result.passed,false);
  assert.ok(result.differential.mismatches > 0);
  assert.deepEqual(result.results,[]);
  const outside = await verifyGuardedRefactor({repositoryPath,target,challengerPatch:challenge,refactorPatch:challenge});
  assert.equal(outside.passed,false);
  assert.equal(outside.differential.tested,0);
});
