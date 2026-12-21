import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import type { LocalVerification } from './local-investigation.ts';
import { verifyMutation, type MutationTarget, type SuiteResult } from './mutation.ts';
import { verificationEnv } from './verification-runtime.ts';
import { vitestReporterSource } from './vitest-reporter.ts';
import { atomicWrite, digest, runGit, withScratch } from './workflow-store.ts';

type ZoneResult = {
  zone: string;
  at: string;
  status: SuiteResult['status'];
  exitCode: number | null;
  elapsedMs: number;
  totalTests: number;
  failedTests: number;
  skippedTests: number;
  testsSha256?: string;
};
type MatrixReceipt = { identity: string; results: ZoneResult[] };
type Focus = { patch: string; testName: string; testPaths: string[] };

function focusedArguments(focus?: Focus): string[] {
  if (!focus) return [];
  const title = focus.testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...focus.testPaths.map(path => path.replace(/^pkgs\/core\//, '')),
    '--testNamePattern=(?:^| )' + title + '$'];
}

function loadMatrix(directory: string, file: string, identity: string, zones: readonly string[]): MatrixReceipt {
  const path = join(directory, file);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return { identity, results: [] };
  if (!info.isFile() || info.size > 1_000_000) throw new Error('Invalid timezone evidence file');
  const receipt: MatrixReceipt = JSON.parse(readFileSync(path, 'utf8'));
  if (receipt.identity !== identity || !Array.isArray(receipt.results) ||
      new Set(receipt.results.map(item => item.zone)).size !== receipt.results.length ||
      receipt.results.some(item => !zones.includes(item.zone) ||
        !['passed', 'assertion-failure', 'error'].includes(item.status) ||
        ![item.elapsedMs, item.totalTests, item.failedTests, item.skippedTests].every(n => Number.isSafeInteger(n) && n >= 0) ||
        (item.status === 'passed' && (item.exitCode !== 0 || item.failedTests !== 0 || item.totalTests === 0 ||
          !/^[a-f0-9]{64}$/.test(item.testsSha256 ?? ''))))) throw new Error('Timezone checkpoint identity mismatch');
  return receipt;
}

function install(cwd: string, target: MutationTarget) {
  const [executable, ...args] = target.install;
  const result = spawnSync(executable, args, {
    cwd, env: verificationEnv, timeout: 180_000, stdio: 'ignore',
  });
  if (result.status !== 0 || result.error) throw new Error('Offline date-fns dependency installation failed');
}

async function runZone(cwd: string, zone: string, index: number, signal: AbortSignal, focus?: Focus): Promise<ZoneResult> {
  const report = join(dirname(cwd), 'report-' + index + '.json');
  const reporter = join(dirname(cwd), 'reporter-' + index + '.mjs');
  writeFileSync(reporter, vitestReporterSource(report), { mode: 0o600 });
  const start = performance.now();
  const result: ZoneResult = {
    zone, at: new Date().toISOString(), status: 'error', exitCode: null,
    elapsedMs: 0, totalTests: 0, failedTests: 0, skippedTests: 0,
  };
  try {
    if (signal.aborted) return result;
    const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--project', 'main',
      '--reporter=' + reporter, ...focusedArguments(focus)], {
      cwd: join(cwd, 'pkgs/core'), env: { ...verificationEnv, TZ: zone, VITEST_MAX_WORKERS: '1' },
      stdio: 'ignore', detached: true,
    });
    const stop = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
    };
    const timeout = setTimeout(stop, 90_000);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    try {
      result.exitCode = await new Promise<number | null>(resolve => {
        child.once('error', () => resolve(null));
        child.once('close', code => resolve(code));
      });
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
    }
    const info = lstatSync(report, { throwIfNoEntry: false });
    if (signal.aborted || !info?.isFile() || info.size > 8_000_000) return result;
    const data = JSON.parse(readFileSync(report, 'utf8'));
    const counts = [data.numTotalTests, data.numFailedTests, data.numPendingTests, data.numPassedTests];
    if (counts.some(n => !Number.isSafeInteger(n) || n < 0) ||
        data.numTotalTests !== data.numFailedTests + data.numPendingTests + data.numPassedTests ||
        data.numTotalTests < 1 || data.numRuntimeErrorTestSuites !== 0 || data.wasInterrupted !== false) return result;
    result.totalTests = data.numTotalTests;
    result.failedTests = data.numFailedTests;
    result.skippedTests = data.numPendingTests;
    const assertions = data.testResults.flatMap((suite: { name: string; assertionResults: unknown[] }) =>
      suite.assertionResults.map((test: any) => ({ file: suite.name, ...test })));
    if (assertions.length !== result.totalTests ||
        assertions.some((test: any) => !['passed', 'failed', 'skipped'].includes(test.status))) return result;
    if (focus) {
      const named = assertions.filter((test: any) =>
        test.title === focus.testName && focus.testPaths.includes('pkgs/core/' + test.file));
      if (named.length !== 1 || named[0].status === 'skipped' ||
          assertions.filter((test: any) => test.status !== 'skipped').length !== 1) return result;
    }
    result.testsSha256 = digest(JSON.stringify(assertions.map((test: any) =>
      JSON.stringify([test.file, test.fullName, test.status === 'skipped'])).sort((a: string, b: string) => a.localeCompare(b))));
    if (result.exitCode === 0 && data.success === true && !result.failedTests) result.status = 'passed';
    else if (result.exitCode === 1 && data.success === false && result.failedTests > 0 &&
        assertions.filter((test: any) => test.status === 'failed').every((test: any) =>
          test.failureDetails?.some((detail: any) => detail?.matcherResult))) result.status = 'assertion-failure';
    return result;
  } catch {
    return result;
  } finally {
    result.elapsedMs = Math.round(performance.now() - start);
    rmSync(report, { force: true });
    rmSync(reporter, { force: true });
  }
}

function suite(result: ZoneResult, focus?: Focus): SuiteResult {
  return {
    ...result,
    name: 'timezone-' + result.zone,
    command: ['TZ=' + result.zone, 'vitest', 'run', '--project', 'main', ...focusedArguments(focus)],
  };
}

async function matrix(options: {
  repositoryPath: string;
  target: MutationTarget;
  zones: readonly string[];
  directory: string;
  baseline?: MatrixReceipt;
  focus?: Focus;
  signal: AbortSignal;
}): Promise<MatrixReceipt> {
  const { repositoryPath, target, zones, directory, baseline, focus, signal } = options;
  const identity = digest(JSON.stringify({
    revision: target.revision, zones, node: process.version,
    mutation: baseline ? target.mutation : null, baselineId: baseline?.identity,
    focus,
  }));
  const file = focus ? 'datefns-' + (baseline ? 'challenged-' : 'pristine-') + identity + '.json' :
    baseline ? 'datefns-matrix.json' : 'datefns-baseline.json';
  const expectedStatus = focus && baseline ? 'assertion-failure' : 'passed';
  const receipt = loadMatrix(directory, file, identity, zones);
  if (receipt.results.length === zones.length || receipt.results.some(result => result.status !== expectedStatus) || signal.aborted) {
    return receipt;
  }
  const completed = new Set(receipt.results.map(item => item.zone));
  const pending = zones.filter(zone => !completed.has(zone));
  await withScratch(repositoryPath, target.revision, async cwd => {
    install(cwd, target);
    if (focus) runGit(cwd, ['apply', '--recount', '-'], focus.patch);
    if (baseline) {
      const { path, sourceSha256, before, after, line } = target.mutation;
      const sourceFile = join(cwd, path);
      const source = readFileSync(sourceFile, 'utf8');
      const offset = source.indexOf(before);
      if (digest(source) !== sourceSha256 || offset < 0 || source.indexOf(before, offset + 1) >= 0 ||
          source.slice(0, offset).split('\n').length !== line) throw new Error('Date-fns mutation source mismatch');
      writeFileSync(sourceFile, source.slice(0, offset) + after + source.slice(offset + before.length));
    }
    const baselineByZone = new Map(baseline?.results.map(result => [result.zone, result]));
    let next = 0;
    let stopped = false;
    const workers = Array.from({ length: Math.min(6, availableParallelism(), pending.length) }, async () => {
      while (!signal.aborted && !stopped && next < pending.length) {
        const zone = pending[next++];
        const result = await runZone(cwd, zone, zones.indexOf(zone), signal, focus);
        if (signal.aborted) return;
        const original = baselineByZone.get(zone);
        if (baseline && (!original || result.testsSha256 !== original.testsSha256)) result.status = 'error';
        if (result.status !== expectedStatus) stopped = true;
        receipt.results.push(result);
        atomicWrite(directory, file, JSON.stringify(receipt, null, 2) + '\n');
      }
    });
    await Promise.all(workers);
  });
  return receipt;
}

export function dateFnsVerification(zones: readonly string[]): LocalVerification {
  if (!zones.length || new Set(zones).size !== zones.length) throw new Error('Invalid date-fns timezone matrix');
  return async (request, context) => {
    if (context.phase !== 'survivor') {
      const evidence = await verifyMutation(request);
      if (evidence.verdict !== 'killed' || context.signal.aborted) return evidence;
      const { challengerPatch, challengerTestName, target } = request;
      if (!challengerPatch || !challengerTestName) throw new Error('Missing verified date-fns test');
      const focus = { patch: challengerPatch, testName: challengerTestName, testPaths: target.testPaths };
      const pristine = await matrix({ ...request, zones, directory: context.runDir, focus, signal: context.signal });
      evidence.phaseResults.restored = [...(evidence.phaseResults.restored ?? []), ...pristine.results.map(result => suite(result, focus))];
      if (pristine.results.length !== zones.length || pristine.results.some(result => result.status !== 'passed')) {
        return { ...evidence, verdict: 'blocked', reason: 'Proposed test did not pass on pristine date-fns in every official timezone' };
      }
      if (/offset|\.get(?:UTC)?(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)\(/i.test(target.mutation.before)) {
        const challenged = await matrix({ ...request, zones, directory: context.runDir, focus, baseline: pristine, signal: context.signal });
        evidence.phaseResults.challenged = [
          ...(evidence.phaseResults.challenged ?? []), ...challenged.results.map(result => suite(result, focus)),
        ];
        if (challenged.results.length !== zones.length || challenged.results.some(result => result.status !== 'assertion-failure')) {
          return { ...evidence, verdict: 'blocked', reason: 'Proposed test did not expose the timezone-sensitive mutation in every official timezone' };
        }
      }
      return evidence;
    }
    // The UTC checks are complete before the timezone matrix starts. Preserve
    // that result if the process is killed between independent environments.
    const nativeFile = 'datefns-native.json';
    const nativePath = join(context.runDir, nativeFile);
    const identity = digest(JSON.stringify({ target: request.target, node: process.version }));
    const info = lstatSync(nativePath, { throwIfNoEntry: false });
    let evidence;
    if (info) {
      if (!info.isFile() || info.size > 1_000_000) throw new Error('Invalid date-fns native receipt');
      const saved = JSON.parse(readFileSync(nativePath, 'utf8'));
      if (saved.identity !== identity || saved.evidence?.revision !== request.target.revision ||
          saved.evidence?.targetId !== request.target.id ||
          !['survived', 'blocked'].includes(saved.evidence?.verdict)) throw new Error('Date-fns native receipt mismatch');
      evidence = saved.evidence as Awaited<ReturnType<typeof verifyMutation>>;
    } else {
      evidence = await verifyMutation(request);
      atomicWrite(context.runDir, nativeFile, JSON.stringify({ identity, evidence }, null, 2) + '\n');
    }
    if (evidence.verdict !== 'survived' || context.signal.aborted) return evidence;
    const baseline = await matrix({ ...request, zones, directory: dirname(context.runDir), signal: context.signal });
    evidence.phaseResults.baseline = [...(evidence.phaseResults.baseline ?? []), ...baseline.results.map(result => suite(result))];
    if (baseline.results.length !== zones.length || baseline.results.some(result => result.status !== 'passed')) {
      return { ...evidence, verdict: 'blocked', reason: 'Official timezone baseline incomplete or failed' };
    }
    const mutated = await matrix({ ...request, zones, directory: context.runDir, baseline, signal: context.signal });
    evidence.phaseResults.mutant = [...(evidence.phaseResults.mutant ?? []), ...mutated.results.map(result => suite(result))];
    if (mutated.results.length !== zones.length || mutated.results.some(result => result.status !== 'passed')) {
      return { ...evidence, verdict: 'blocked', reason: 'Mutation failed or did not complete the official timezone matrix' };
    }
    return evidence;
  };
}
