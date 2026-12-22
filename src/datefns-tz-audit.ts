import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { runCampaign } from './campaign.ts';
import { configureTirionHome, route } from './cli-config.ts';
import { loadExhaustionLedger } from './datefns-audit.ts';
import { dateFnsBrowserZones } from './datefns-matrix.ts';
import { dateFnsOffsetProfiles } from './datefns-offset-profiles.ts';
import { dateFnsZones } from './datefns-plan.ts';
import { dateFnsTzFiles, planDateFnsTz, tzContractAssertions, type DateFnsTzTarget } from './datefns-tz.ts';
import { runDateFnsProcess } from './datefns-process.ts';
import { runLocalInvestigation, type LocalVerification } from './local-investigation.ts';
import { verifyMutation } from './mutation.ts';
import { renderCampaignReport } from './report.ts';
import { verificationEnv } from './verification-runtime.ts';
import { vitestReporterSource } from './vitest-reporter.ts';
import { atomicWrite, digest, withScratch } from './workflow-store.ts';

type TzScreenResult = {
  candidateId: string;
  source: string;
  line: number;
  status: 'native-killed' | 'witnesses' | 'no-distinct-witness' | 'native-error';
  witness: string[];
  heldOut: string[];
};

function targetForSource(source: string): DateFnsTzTarget {
  const entry = dateFnsTzFiles.find(file => file.source === source);
  if (!entry) throw new Error('Unknown @date-fns/tz source file');
  return entry.target;
}

const probePrefix = 'falsegreen tz probe ';

function appendBatchedAssertions(source: string, assertions: readonly string[]): string {
  return source + '\n' + assertions.map((statement, index) =>
    `it(${JSON.stringify(probePrefix + index)}, () => { ${statement} });`).join('\n') + '\n';
}

async function runTzVitest(cwd: string, testFile: string, signal: AbortSignal, tz = 'UTC'): Promise<'passed' | 'failed' | 'error'> {
  const rel = testFile.replace(/^pkgs\/tz\//, '');
  const result = await runDateFnsProcess(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', rel],
    join(cwd, 'pkgs/tz'),
    { ...verificationEnv, TZ: tz, VITEST_MAX_WORKERS: '1' },
    signal,
    60_000,
  );
  if (signal.aborted || result.timedOut || result.exitCode === null) return 'error';
  return result.exitCode === 0 ? 'passed' : 'failed';
}

async function runTzBatchedProbes(
  cwd: string,
  testFile: string,
  signal: AbortSignal,
  tz: string,
): Promise<Map<number, 'passed' | 'failed'> | undefined> {
  const rel = testFile.replace(/^pkgs\/tz\//, '');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'fg-tz-probe-'));
  const report = join(dir, 'report.json');
  const reporter = join(dir, 'reporter.mjs');
  try {
    writeFileSync(reporter, vitestReporterSource(report), { mode: 0o600 });
    await runDateFnsProcess(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', rel, '--reporter=' + reporter, `--testNamePattern=${probePrefix}`],
      join(cwd, 'pkgs/tz'),
      { ...verificationEnv, TZ: tz, VITEST_MAX_WORKERS: '1' },
      signal,
      90_000,
    );
    const info = lstatSync(report, { throwIfNoEntry: false });
    if (signal.aborted || !info?.isFile() || info.size > 8_000_000) return undefined;
    const data = JSON.parse(readFileSync(report, 'utf8'));
    const outcomes = new Map<number, 'passed' | 'failed'>();
    for (const suite of data.testResults ?? []) {
      for (const test of suite.assertionResults ?? []) {
        const title = String(test.title ?? '');
        if (!title.startsWith(probePrefix)) continue;
        const idx = Number(title.slice(probePrefix.length));
        if (Number.isInteger(idx) && (test.status === 'passed' || test.status === 'failed')) {
          outcomes.set(idx, test.status);
        }
      }
    }
    return outcomes;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function screenDateFnsTz(
  items: ReturnType<typeof planDateFnsTz>,
  repositoryPath: string,
  signal: AbortSignal,
  directory: string,
): Promise<TzScreenResult[]> {
  const results: TzScreenResult[] = [];
  if (!items.length) return results;
  await withScratch(repositoryPath, items[0].target.revision, async cwd => {
    const [executable, ...installArgs] = items[0].target.install;
    const install = await runDateFnsProcess(executable, installArgs, cwd, verificationEnv, signal, 180_000);
    if (signal.aborted || install.exitCode !== 0) throw new Error('Offline @date-fns/tz install failed');

    // Compute pristine batched probe outcomes once per (target, tz) to skip redundant work.
    const pristineCache = new Map<string, { assertions: string[]; outcomes: Map<number, 'passed' | 'failed'> }>();
    const getPristine = async (srcPath: string, testPath: string, tz: string) => {
      const key = `${srcPath}|${tz}`;
      const cached = pristineCache.get(key);
      if (cached) return cached;
      const assertions = tzContractAssertions(targetForSource(srcPath));
      const testFile = join(cwd, testPath);
      const origTest = readFileSync(testFile, 'utf8');
      try {
        writeFileSync(testFile, appendBatchedAssertions(origTest, assertions));
        const outcomes = await runTzBatchedProbes(cwd, testPath, signal, tz) ?? new Map<number, 'passed' | 'failed'>();
        const entry = { assertions, outcomes };
        pristineCache.set(key, entry);
        return entry;
      } finally {
        writeFileSync(testFile, origTest);
      }
    };

    for (const item of items) {
      if (signal.aborted) break;
      const { path: srcPath, sourceSha256, before, after, line } = item.target.mutation;
      const testPath = item.target.testPaths[0];
      const srcFile = join(cwd, srcPath);
      const testFile = join(cwd, testPath);
      const origSrc = readFileSync(srcFile, 'utf8');
      const origTest = readFileSync(testFile, 'utf8');
      if (digest(origSrc) !== sourceSha256) throw new Error('@date-fns/tz source hash mismatch');
      const offset = origSrc.indexOf(before);
      if (offset < 0 || origSrc.indexOf(before, offset + 1) >= 0) {
        results.push({ candidateId: item.candidate.candidateId, source: srcPath, line, status: 'native-error', witness: [], heldOut: [] });
        continue;
      }

      const mutatedSrc = origSrc.slice(0, offset) + after + origSrc.slice(offset + before.length);
      let status: TzScreenResult['status'] = 'native-error';
      const witness: string[] = [];
      const heldOut: string[] = [];
      try {
        writeFileSync(srcFile, mutatedSrc);
        const native = await runTzVitest(cwd, testPath, signal, 'UTC');
        if (native === 'failed') {
          status = 'native-killed';
        } else if (native === 'passed') {
          const target = targetForSource(srcPath);
          const probeZones = target === 'dateMini' ? ['UTC', 'America/New_York'] : ['UTC'];
          const hitSet = new Set<string>();
          for (const tz of probeZones) {
            if (signal.aborted || hitSet.size >= 2) break;
            writeFileSync(srcFile, origSrc);
            const { assertions, outcomes: pristine } = await getPristine(srcPath, testPath, tz);
            writeFileSync(srcFile, mutatedSrc);
            writeFileSync(testFile, appendBatchedAssertions(origTest, assertions));
            const mutated = await runTzBatchedProbes(cwd, testPath, signal, tz);
            if (!mutated) continue;
            for (const [index, statement] of assertions.entries()) {
              if (pristine.get(index) === 'passed' && mutated.get(index) === 'failed') {
                hitSet.add(statement);
              }
            }
          }
          const hits = [...hitSet];
          if (hits.length >= 2) {
            witness.push(hits[0]);
            heldOut.push(hits[1]);
            status = 'witnesses';
          } else {
            status = 'no-distinct-witness';
          }
        }
      } finally {
        writeFileSync(srcFile, origSrc);
        writeFileSync(testFile, origTest);
      }
      results.push({ candidateId: item.candidate.candidateId, source: srcPath, line, status, witness, heldOut });
      atomicWrite(directory, 'datefns-tz-probes.json', JSON.stringify({
        revision: items[0].target.revision,
        results,
      }, null, 2) + '\n');
    }
  });
  return results;
}

export const defaultTzMatrixZones = [
  'UTC',
  'America/Los_Angeles',
  'America/New_York',
  'America/St_Johns',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Australia/Lord_Howe',
  'Pacific/Chatham',
  'Pacific/Apia',
] as const;

export function dateFnsTzVerification(zones: readonly string[] = defaultTzMatrixZones): LocalVerification {
  if (!zones.length || new Set(zones).size !== zones.length) throw new Error('Invalid @date-fns/tz zone matrix');
  return async (request, context) => {
    const baseEvidence = await verifyMutation(request);
    if (context.signal.aborted) return baseEvidence;
    if (context.phase === 'survivor' && baseEvidence.verdict !== 'survived') return baseEvidence;
    if (context.phase !== 'survivor' && baseEvidence.verdict !== 'killed') return baseEvidence;
    const expectedStatus = context.phase === 'survivor' ? 'passed' : 'failed';
    const extraResults: { name: string; status: 'passed' | 'assertion-failure' | 'error'; exitCode: number | null; elapsedMs: number; totalTests: number; failedTests: number; skippedTests: number; command: string[]; at: string }[] = [];
    const testFile = request.target.testPaths[0];
    const rel = testFile.replace(/^pkgs\/tz\//, '');
    await withScratch(request.repositoryPath, request.target.revision, async cwd => {
      const [executable, ...installArgs] = request.target.install;
      const install = await runDateFnsProcess(executable, installArgs, cwd, verificationEnv, context.signal, 180_000);
      if (context.signal.aborted || install.exitCode !== 0) {
        throw new Error('Offline @date-fns/tz dependency installation failed');
      }
      if (request.challengerPatch) {
        const { runGit } = await import('./workflow-store.ts');
        runGit(cwd, ['apply', '--recount', '-'], request.challengerPatch);
      }
      const { path: srcPath, sourceSha256, before, after } = request.target.mutation;
      const srcFile = join(cwd, srcPath);
      const orig = readFileSync(srcFile, 'utf8');
      if (digest(orig) !== sourceSha256) throw new Error('@date-fns/tz source hash mismatch');
      const offset = orig.indexOf(before);
      if (offset < 0 || orig.indexOf(before, offset + 1) >= 0) throw new Error('@date-fns/tz mutation anchor mismatch');
      const mutate = context.phase === 'survivor' || context.phase === 'challenger' || context.phase === 'holdout' || context.phase === 'replay';
      if (mutate) writeFileSync(srcFile, orig.slice(0, offset) + after + orig.slice(offset + before.length));
      try {
        for (const zone of zones) {
          if (context.signal.aborted) break;
          const start = performance.now();
          const res = await runDateFnsProcess(
            process.execPath,
            ['node_modules/vitest/vitest.mjs', 'run', rel],
            join(cwd, 'pkgs/tz'),
            { ...verificationEnv, TZ: zone, VITEST_MAX_WORKERS: '1' },
            context.signal,
            90_000,
          );
          const status = res.timedOut || res.exitCode === null ? 'error' : res.exitCode === 0 ? 'passed' : 'assertion-failure';
          extraResults.push({
            name: 'tz-node-' + zone,
            status,
            exitCode: res.exitCode,
            elapsedMs: Math.round(performance.now() - start),
            totalTests: 1,
            failedTests: status === 'passed' ? 0 : 1,
            skippedTests: 0,
            command: ['TZ=' + zone, 'vitest', 'run', rel],
            at: new Date().toISOString(),
          });
          if (expectedStatus === 'passed' && status !== 'passed') break;
        }
      } finally {
        if (mutate) writeFileSync(srcFile, orig);
      }
    });
    const phaseKey = context.phase === 'survivor' ? 'mutant' : 'challenged';
    baseEvidence.phaseResults[phaseKey] = [...(baseEvidence.phaseResults[phaseKey] ?? []), ...extraResults];
    const ok = extraResults.length === zones.length && extraResults.every(r =>
      expectedStatus === 'passed' ? r.status === 'passed' : r.status === 'assertion-failure');
    if (!ok) {
      return { ...baseEvidence, verdict: 'blocked', reason: '@date-fns/tz configured Node TZ matrix did not match expected status' };
    }
    return baseEvidence;
  };
}

function validateAllowedDir(inputPath: string, label: string): string {
  if (!inputPath || inputPath.includes('\0')) throw new Error(`Invalid ${label}`);
  const cwdRoot = realpathSync(process.cwd());
  const tmpRoot = realpathSync('/tmp');
  const candidate = resolve(inputPath);
  const relCwd = relative(cwdRoot, candidate);
  const relTmp = relative(tmpRoot, candidate);
  const relRawTmp = relative('/tmp', candidate);
  const inCwd = relCwd !== '..' && !relCwd.startsWith(`..${sep}`) && !isAbsolute(relCwd);
  const inTmp = relTmp !== '..' && !relTmp.startsWith(`..${sep}`) && !isAbsolute(relTmp);
  const inRawTmp = relRawTmp !== '..' && !relRawTmp.startsWith(`..${sep}`) && !isAbsolute(relRawTmp);
  if (!inCwd && !inTmp && !inRawTmp) throw new Error(`${label} escapes allowed roots`);
  const realCandidate = realpathSync(candidate);
  const realRelCwd = relative(cwdRoot, realCandidate);
  const realRelTmp = relative(tmpRoot, realCandidate);
  const realInCwd = realRelCwd !== '..' && !realRelCwd.startsWith(`..${sep}`) && !isAbsolute(realRelCwd);
  const realInTmp = realRelTmp !== '..' && !realRelTmp.startsWith(`..${sep}`) && !isAbsolute(realRelTmp);
  if (!realInCwd && !realInTmp) throw new Error(`${label} escapes allowed roots`);
  const info = lstatSync(realCandidate);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Invalid ${label}`);
  return realCandidate;
}

export function selectTzMatrixZones(
  repositoryPath: string,
  mode: 'default' | 'quarterly' | 'full',
): string[] {
  if (mode === 'default') return [...defaultTzMatrixZones];
  const official = dateFnsZones(repositoryPath);
  if (mode === 'full') return official;
  const profiles = dateFnsOffsetProfiles(official, dateFnsBrowserZones);
  // Pick one representative member per distinct quarterly offset profile (66 total).
  return profiles.profiles.map(profile => profile.representative ?? profile.members[0]);
}

async function main() {
  const { values } = parseArgs({ options: {
    repo: { type: 'string' },
    tools: { type: 'string' },
    pnpm: { type: 'string' },
    run: { type: 'string' },
    only: { type: 'string', multiple: true },
    'exclude-ledger': { type: 'string' },
    list: { type: 'boolean' },
    'screen-only': { type: 'boolean' },
    discover: { type: 'boolean' },
    'zones-quarterly': { type: 'boolean' },
    'zones-full': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: node --env-file-if-exists=.env src/datefns-tz-audit.ts --repo <pinned date-fns clone> --tools <ESLint/SonarJS directory> --pnpm <absolute executable> [--exclude-ledger <json>] [--only <candidate ID>] [--zones-quarterly | --zones-full] [--list | --screen-only --run <private directory> | --discover --run <private directory>]');
    return;
  }
  if (values['zones-quarterly'] && values['zones-full']) {
    throw new Error('Select at most one of --zones-quarterly or --zones-full');
  }
  if (!values.repo || !values.tools || !values.pnpm) throw new Error('Missing configuration');
  const allowedBase = realpathSync(process.cwd());
  const repositoryPath = validateAllowedDir(values.repo, 'repository path');
  const toolsPath = validateAllowedDir(values.tools, 'tools path');
  const excludeIds = values['exclude-ledger'] ? loadExhaustionLedger(values['exclude-ledger']) : new Set<string>();
  const planned = planDateFnsTz(repositoryPath, toolsPath, values.pnpm, excludeIds);
  const selected = values.only?.length ? planned.filter(item => values.only!.includes(item.candidate.candidateId)) : planned;
  if (!selected.length || values.only?.some(id => !selected.some(item => item.candidate.candidateId === id))) {
    throw new Error('Invalid @date-fns/tz candidate selection');
  }
  if (values.list) {
    console.log(JSON.stringify(selected.map(({ candidate, target, localFinding }) => ({
      ...candidate, mutation: target.mutation, localFinding,
    })), null, 2));
    return;
  }
  if ((!values['screen-only'] && !values.discover) || !values.run) {
    throw new Error('Specify --list, --screen-only --run <private directory>, or --discover --run <private directory>');
  }
  const signal = new AbortController();
  process.once('SIGINT', () => signal.abort());
  process.once('SIGTERM', () => signal.abort());
  const directory = resolve(allowedBase, values.run);
  const rel = relative(allowedBase, directory);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error('Run directory escapes allowed root');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dirInfo = lstatSync(directory);
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw new Error('Invalid run directory');
  const realDirectory = realpathSync(directory);
  const realRel = relative(allowedBase, realDirectory);
  if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
    throw new Error('Run directory escapes allowed root');
  }
  const zoneMode = values['zones-full'] ? 'full' : values['zones-quarterly'] ? 'quarterly' : 'default';
  const matrixZones = selectTzMatrixZones(repositoryPath, zoneMode);
  const probesPath = join(realDirectory, 'datefns-tz-probes.json');
  const probesInfo = lstatSync(probesPath, { throwIfNoEntry: false });
  const results = probesInfo?.isFile() && !probesInfo.isSymbolicLink() && probesInfo.size <= 1_000_000
    ? (() => {
        const saved = JSON.parse(readFileSync(probesPath, 'utf8'));
        const selectedIds = new Set(selected.map(item => item.candidate.candidateId));
        if (saved.revision === selected[0].target.revision && Array.isArray(saved.results) &&
            selected.every(item => saved.results.some((r: TzScreenResult) => r.candidateId === item.candidate.candidateId))) {
          return (saved.results as TzScreenResult[]).filter(r => selectedIds.has(r.candidateId));
        }
        return undefined;
      })()
    : undefined;
  const screenedResults = results ?? await screenDateFnsTz(selected, repositoryPath, signal.signal, realDirectory);
  const witnessedResults = screenedResults.filter(result => result.status === 'witnesses');
  console.log(`@date-fns/tz distinct witnesses available for ${witnessedResults.length} of ${screenedResults.length} screened candidates (matrix: ${zoneMode}, ${matrixZones.length} configured Node TZ labels).`);
  if (values['screen-only'] || signal.signal.aborted) return;

  const executable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
  if (!executable || !witnessedResults.length) {
    throw new Error('Missing worker configuration or witnessed @date-fns/tz candidate');
  }
  const byId = new Map(selected.map(item => [item.candidate.candidateId, item]));
  const investigations = witnessedResults.flatMap(result => {
    const item = byId.get(result.candidateId);
    return item ? [{ ...item, witness: result.witness, heldOut: result.heldOut }] : [];
  });
  const investigator = route('AGENT');
  const worker = route('WORKER');
  let home: string | undefined;
  try {
    home = mkdtempSync(join(realpathSync(tmpdir()), 'falsegreen-datefns-tz-'));
    configureTirionHome(home, worker);
    const agents = { investigator, worker, tirionHome: home, executable };
    const invById = new Map(investigations.map(item => [item.candidate.candidateId, item]));
    const verify = dateFnsTzVerification(matrixZones);
    const state = await runCampaign({
      directory: realDirectory,
      candidates: investigations.map(item => item.candidate),
      signal: signal.signal,
      planContext: digest(JSON.stringify({
        investigations,
        zones: matrixZones,
        investigator: [investigator.provider, investigator.model],
        worker: [worker.provider, worker.model],
      })),
      resolveTarget: candidate => invById.get(candidate.candidateId)?.target,
      runCandidate: async (candidate, runDir) => {
        const item = invById.get(candidate.candidateId);
        if (!item) throw new Error('Unregistered @date-fns/tz candidate');
        await runLocalInvestigation({
          item,
          repositoryPath,
          runDir,
          signal: signal.signal,
          agents,
          verify,
        });
      },
    });
    const html = renderCampaignReport(
      state,
      entry => {
        const cpPath = join(realDirectory, entry.directory, 'checkpoint.json');
        const info = lstatSync(cpPath, { throwIfNoEntry: false });
        return info?.isFile() && !info.isSymbolicLink() && info.size <= 5_000_000
          ? JSON.parse(readFileSync(cpPath, 'utf8'))
          : undefined;
      },
      candidate => invById.get(candidate.candidateId)?.target,
    );
    atomicWrite(realDirectory, 'morning-report.html', html);
    console.log('@date-fns/tz audit completed ' + state.entries.filter(entry => entry.status === 'done').length + ' of ' + state.entries.length + ' candidates.');
    if (state.entries.some(entry => entry.status !== 'done')) process.exitCode = 1;
  } finally {
    if (home) rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
