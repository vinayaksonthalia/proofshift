import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gitExecutable, verificationCommand, verificationDirectory, verificationEnv } from './verification-runtime.ts';
import { vitestReporterSource } from './vitest-reporter.ts';

export type MutationTarget = {
  id: string;
  repository: string;
  revision: string;
  install: string[];
  tests: { name: string; command: string[]; runner?: 'jest' | 'vitest' }[];
  testPaths: string[];
  mutation: { path: string; line: number; sourceSha256: string; before: string; after: string };
};
export type SuiteResult = {
  name: string;
  command: string[];
  status: 'passed' | 'assertion-failure' | 'error';
  exitCode: number | null;
  elapsedMs: number;
  totalTests: number;
  failedTests: number;
  skippedTests?: number;
  failedTestNames?: string[];
};
export type MutationEvidence = {
  targetId: string;
  revision: string;
  verdict: 'survived' | 'killed' | 'blocked';
  phaseResults: Partial<Record<'baseline' | 'mutant' | 'challenged' | 'restored', SuiteResult[]>>;
  reason?: string;
};
type Request = { repositoryPath: string; target: MutationTarget };
function run(cwd: string, command: string[], input?: string) {
  const [executable, ...args] = verificationCommand(command);
  return spawnSync(executable, args, {
    cwd, input, env: verificationEnv, encoding: 'utf8', timeout: 180_000, maxBuffer: 8 * 1024 * 1024,
  });
}
function git(cwd: string, args: string[], input?: string) {
  return run(cwd, [gitExecutable, '-c', 'core.hooksPath=/dev/null', ...args], input);
}
function requireSuccess(result: ReturnType<typeof run>, message: string) {
  if (result.error || result.status !== 0) throw new Error(message);
  return result.stdout;
}
function checkPath(cwd: string, path: string) {
  if (!path || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error('Invalid target path');
  }
  let current = cwd;
  for (const part of path.split('/')) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error('Symlink target path');
  }
  if (!lstatSync(current).isFile()) throw new Error('Target path must be an ordinary file');
  const index = requireSuccess(git(cwd, ['ls-files', '--stage', '--', path]), 'Cannot validate tracked path');
  if (!/^100(?:644|755) [0-9a-f]{40} 0\t/.test(index)) throw new Error('Target path must be tracked');
  return current;
}
function checkedSource(cwd: string, target: MutationTarget) {
  const path = checkPath(cwd, target.mutation.path);
  const bytes = readFileSync(path);
  const source = bytes.toString('utf8');
  const {before, after, sourceSha256, line} = target.mutation;
  const index = source.indexOf(before);
  if (createHash('sha256').update(bytes).digest('hex') !== sourceSha256 ||
      !before || before === after || index < 0 || source.indexOf(before, index + 1) !== -1 ||
      source.slice(0, index).split('\n').length !== line || !Buffer.from(source).equals(bytes)) {
    throw new Error('Source fingerprint or mutation anchor mismatch');
  }
  return {path, bytes, changed: source.slice(0, index) + after + source.slice(index + before.length)};
}
function validatePatch(cwd: string, patch: string, paths: string[], addOnly = false) {
  if (!patch || /^(?:old mode|new mode|new file mode|deleted file mode|rename from|rename to|copy from|copy to|GIT binary patch|Binary files) /m.test(patch)) {
    throw new Error('Patch must contain regular text modifications');
  }
  const output = requireSuccess(git(cwd, ['apply', '--numstat', '-z'], patch), 'Invalid patch');
  if (!output.endsWith('\0')) throw new Error('Missing patch changes');
  const entries = output.slice(0, -1).split('\0');
  for (const entry of entries) {
    const match = /^(\d+)\t(\d+)\t([^\t\n]+)$/.exec(entry);
    if (!match || !paths.includes(match[3])) throw new Error('Patch touches an unauthorized path');
    if (addOnly && (Number(match[2]) !== 0 || Number(match[1]) < 1)) {
      throw new Error('Challenger patch must only add tests');
    }
    checkPath(cwd, match[3]);
  }
  requireSuccess(git(cwd, ['apply', '--check', '--index'], patch), 'Patch does not apply');
}
function applyPatch(cwd: string, patch: string, paths: string[], addOnly = false) {
  validatePatch(cwd, patch, paths, addOnly);
  requireSuccess(git(cwd, ['apply', '--index'], patch), 'Patch application failed');
}

function withCheckout<T>({repositoryPath, target}: Request, callback: (cwd: string, root: string) => T): T {
  if (!/^[a-f0-9]{40}$/.test(target.revision)) throw new Error('Invalid pinned revision');
  const repository = realpathSync(repositoryPath);
  if (requireSuccess(git(repository, ['rev-parse', '--show-toplevel']), 'Invalid git repository').trim() !== repository ||
      requireSuccess(git(repository, ['remote', 'get-url', 'origin']), 'Missing repository origin').trim() !== target.repository) {
    throw new Error('Repository identity mismatch');
  }
  if (!target.tests.length || new Set(target.tests.map(suite => suite.name)).size !== target.tests.length ||
      target.testPaths.includes(target.mutation.path)) throw new Error('Invalid target configuration');
  const root = verificationDirectory('worktree', repository);
  const cwd = join(root, 'checkout');
  let added = false;
  try {
    requireSuccess(git(repository, ['worktree', 'add', '--detach', cwd, target.revision]), 'Cannot check out pinned revision');
    added = true;
    if (requireSuccess(git(cwd, ['rev-parse', 'HEAD']), 'Cannot verify checkout revision').trim() !== target.revision) throw new Error('Checkout revision mismatch');
    for (const path of target.testPaths) checkPath(cwd, path);
    return callback(cwd, root);
  } finally {
    const cleanup = added && git(repository, ['worktree', 'remove', '--force', cwd]);
    rmSync(root, {recursive: true, force: true});
    if (cleanup && cleanup.status !== 0) throw new Error('Could not remove temporary checkout');
  }
}
type TestIdentity = {title: string; fullName: string; file: string; skipped: boolean};
type TestNames = Map<SuiteResult, TestIdentity[]>;
function runSuites(cwd: string, root: string, target: MutationTarget, names: TestNames, focusedName?: string): SuiteResult[] {
  return target.tests.map((suite, index) => {
    const reportPath = join(root, `report-${index}.json`);
    rmSync(reportPath, {force: true});
    const vitest = suite.runner === 'vitest';
    const reporterPath = join(root, 'vitest-reporter-' + index + '.mjs');
    if (vitest) writeFileSync(reporterPath, vitestReporterSource(reportPath), {mode: 0o600});
    const command = [...suite.command, ...(vitest
      ? ['--reporter=' + reporterPath] : ['--json', '--outputFile=' + reportPath])];
    const start = performance.now();
    const result = run(cwd, command);
    const summary: SuiteResult = {
      name: suite.name, command: [...suite.command], status: 'error', exitCode: result.status,
      elapsedMs: Math.round(performance.now() - start), totalTests: 0, failedTests: 0,
    };
    try {
      if (result.error) return summary;
      const reportInfo = lstatSync(reportPath);
      if (!reportInfo.isFile() || reportInfo.size > 8 * 1024 * 1024) return summary;
      const report = JSON.parse(readFileSync(reportPath, 'utf8'));
      const counts = [
        report.numTotalTests, report.numPassedTests, report.numFailedTests,
        report.numPendingTests, report.numTodoTests, report.numTotalTestSuites,
        report.numPassedTestSuites, report.numFailedTestSuites, report.numRuntimeErrorTestSuites,
      ];
      if (counts.some(value => !Number.isSafeInteger(value) || value < 0)) return summary;
      summary.totalTests = report.numTotalTests;
      summary.failedTests = report.numFailedTests;
      if (vitest) summary.skippedTests = report.numPendingTests;
      if (report.wasInterrupted !== false || report.numRuntimeErrorTestSuites !== 0 ||
          report.numTotalTestSuites < 1 || report.numTotalTests < 1 ||
          (!vitest && report.numPendingTests !== 0) || report.numTodoTests !== 0 ||
          report.numPassedTests < 1 ||
          report.numPassedTests + report.numFailedTests + report.numPendingTests !== report.numTotalTests ||
          report.numPassedTestSuites + report.numFailedTestSuites !== report.numTotalTestSuites ||
          !Array.isArray(report.testResults) || report.testResults.length !== report.numTotalTestSuites) return summary;
      const assertions = report.testResults.flatMap(suite => {
        const file = typeof suite.name === 'string' ? relative(cwd, resolve(cwd, suite.name)) : '';
        return suite.assertionResults.map(assertion => ({...assertion, file}));
      });
      const allowed = vitest ? ['passed', 'failed', 'skipped'] : ['passed', 'failed'];
      if (assertions.length !== report.numTotalTests ||
          assertions.some(assertion => !allowed.includes(assertion.status) ||
            typeof assertion.title !== 'string' || typeof assertion.fullName !== 'string') ||
          assertions.filter(assertion => assertion.status === 'skipped').length !== report.numPendingTests) return summary;
      names.set(summary, assertions.map(({title, fullName, file, status}) =>
        ({title, fullName, file, skipped: status === 'skipped'})));
      const failed = assertions.filter(assertion => assertion.status === 'failed');
      if (failed.length !== report.numFailedTests) return summary;
      if (result.status === 0 && report.success === true && !failed.length && report.numFailedTestSuites === 0) {
        summary.status = 'passed';
      } else if (result.status === 1 && report.success === false && failed.length === 1 &&
          report.numFailedTestSuites === 1 && focusedName &&
          (failed[0].title === focusedName || failed[0].fullName === focusedName) &&
          Array.isArray(failed[0].failureDetails) &&
          failed[0].failureDetails.some(detail => detail?.matcherResult && typeof detail.matcherResult === 'object')) {
        summary.status = 'assertion-failure';
        summary.failedTestNames = [focusedName];
      }
    } catch {
      // Invalid or absent reports are runner errors.
    }
    return summary;
  });
}
function passed(results: SuiteResult[]) {
  return results.every(result => result.status === 'passed');
}
function retainsTests(names: TestNames, previous: SuiteResult[], current: SuiteResult[]) {
  return previous.every((suite, index) => {
    const before = names.get(suite);
    const after = names.get(current[index]);
    if (!before || !after) return false;
    const key = (test: TestIdentity) => JSON.stringify([test.file, test.fullName, test.skipped]);
    const remaining = after.map(key);
    for (const test of before) {
      const index = remaining.indexOf(key(test));
      if (index < 0) return false;
      remaining.splice(index, 1);
    }
    return before.filter(test => test.skipped).length === after.filter(test => test.skipped).length;
  });
}
function sameTests(names: TestNames, previous: SuiteResult[], current: SuiteResult[]) {
  return previous.every((suite, index) => suite.totalTests === current[index].totalTests) &&
    retainsTests(names, previous, current);
}
function addsFocusedTest(names: TestNames, previous: SuiteResult[], current: SuiteResult[], focusedName: string) {
  return retainsTests(names, previous, current) && previous.every((suite, index) => {
    const matches = (test: TestIdentity) => test.title === focusedName || test.fullName === focusedName;
    return !names.get(suite)?.some(matches) &&
      names.get(current[index])?.filter(matches).length === 1 &&
      current[index].totalTests > suite.totalTests;
  });
}
export async function verifyMutation(request: Request & { challengerPatch?: string; challengerTestName?: string }): Promise<MutationEvidence> {
  const {target, challengerPatch, challengerTestName} = request;
  const evidence: MutationEvidence = {targetId: target.id, revision: target.revision, verdict: 'blocked', phaseResults: {}};
  const phases = evidence.phaseResults;
  try {
    withCheckout(request, (cwd, root) => {
      const source = checkedSource(cwd, target);
      const names: TestNames = new Map();
      if (challengerPatch !== undefined) {
        if (!challengerTestName) throw new Error('Missing challenger test name');
        validatePatch(cwd, challengerPatch, target.testPaths, true);
      }
      requireSuccess(run(cwd, target.install), 'Dependency installation failed');
      phases.baseline = runSuites(cwd, root, target, names);
      if (!passed(phases.baseline)) throw new Error('Baseline suites must pass');
      writeFileSync(source.path, source.changed);
      try {
        phases.mutant = runSuites(cwd, root, target, names);
        if (!passed(phases.mutant) || !sameTests(names, phases.baseline, phases.mutant)) throw new Error('Mutant must survive unchanged tests');
        if (challengerPatch !== undefined) {
          applyPatch(cwd, challengerPatch, target.testPaths, true);
          phases.challenged = runSuites(cwd, root, target, names, challengerTestName);
        }
      } finally {
        writeFileSync(source.path, source.bytes);
      }
      phases.restored = runSuites(cwd, root, target, names);
      if (!passed(phases.restored)) throw new Error('Restored suites must pass');
      if (!phases.challenged) {
        if (!sameTests(names, phases.baseline, phases.restored)) throw new Error('Restored test counts changed');
        evidence.verdict = 'survived';
      } else {
        if (phases.challenged.some(suite => suite.status !== 'assertion-failure') ||
            !challengerTestName || !addsFocusedTest(names, phases.baseline, phases.challenged, challengerTestName) ||
            !sameTests(names, phases.challenged, phases.restored)) throw new Error('Challenger did not demonstrate a new matcher failure in configured suites');
        evidence.verdict = 'killed';
      }
    });
  } catch (error) {
    evidence.verdict = 'blocked';
    evidence.reason = error instanceof Error && !('code' in error) ? error.message : 'Mutation verification failed';
  }
  return evidence;
}
export async function verifyRefactor(request: Request & { challengerPatch: string; refactorPatch: string }): Promise<{passed:boolean;results:SuiteResult[]}> {
  try {
    return withCheckout(request, (cwd, root) => {
      checkedSource(cwd, request.target);
      const names: TestNames = new Map();
      validatePatch(cwd, request.challengerPatch, request.target.testPaths, true);
      validatePatch(cwd, request.refactorPatch, [request.target.mutation.path]);
      requireSuccess(run(cwd, request.target.install), 'Dependency installation failed');
      const baseline = runSuites(cwd, root, request.target, names);
      if (!passed(baseline)) return {passed: false, results: baseline};
      applyPatch(cwd, request.challengerPatch, request.target.testPaths, true);
      const frozen = runSuites(cwd, root, request.target, names);
      if (!passed(frozen) || !retainsTests(names, baseline, frozen) ||
          frozen.some((suite, index) => suite.totalTests <= baseline[index].totalTests)) {
        return {passed: false, results: frozen};
      }
      applyPatch(cwd, request.refactorPatch, [request.target.mutation.path]);
      const results = runSuites(cwd, root, request.target, names);
      return {passed: passed(results) && sameTests(names, frozen, results), results};
    });
  } catch {
    return {passed: false, results: []};
  }
}
