import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { loadExhaustionLedger } from './datefns-audit.ts';
import { dateFnsTzFiles, planDateFnsTz, tzContractAssertions, type DateFnsTzTarget } from './datefns-tz.ts';
import { runDateFnsProcess } from './datefns-process.ts';
import { verificationEnv } from './verification-runtime.ts';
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

function appendTestAssertion(source: string, title: string, assertion: string): string {
  return source + `\nit(${JSON.stringify(title)}, () => { ${assertion} });\n`;
}

async function runTzVitest(cwd: string, testFile: string, signal: AbortSignal): Promise<'passed' | 'failed' | 'error'> {
  const rel = testFile.replace(/^pkgs\/tz\//, '');
  const result = await runDateFnsProcess(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', rel],
    join(cwd, 'pkgs/tz'),
    { ...verificationEnv, TZ: 'UTC', VITEST_MAX_WORKERS: '1' },
    signal,
    60_000,
  );
  if (signal.aborted || result.timedOut || result.exitCode === null) return 'error';
  return result.exitCode === 0 ? 'passed' : 'failed';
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
        const native = await runTzVitest(cwd, testPath, signal);
        if (native === 'failed') {
          status = 'native-killed';
        } else if (native === 'passed') {
          const assertions = tzContractAssertions(targetForSource(srcPath));
          const hits: string[] = [];
          for (const [index, statement] of assertions.entries()) {
            if (signal.aborted || hits.length >= 2) break;
            writeFileSync(testFile, appendTestAssertion(origTest, `falsegreen tz witness ${index}`, statement));
            writeFileSync(srcFile, origSrc);
            const onPristine = await runTzVitest(cwd, testPath, signal);
            if (onPristine !== 'passed') continue;
            writeFileSync(srcFile, mutatedSrc);
            const onMutated = await runTzVitest(cwd, testPath, signal);
            if (onMutated === 'failed') hits.push(statement);
          }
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
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: node src/datefns-tz-audit.ts --repo <pinned date-fns clone> --tools <ESLint/SonarJS directory> --pnpm <absolute executable> [--exclude-ledger <json>] [--only <candidate ID>] [--list | --screen-only --run <private directory>]');
    return;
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
  if (!values['screen-only'] || !values.run) {
    throw new Error('Specify --list or --screen-only --run <private directory>');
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
  const results = await screenDateFnsTz(selected, repositoryPath, signal.signal, realDirectory);
  const witnessed = results.filter(result => result.status === 'witnesses').length;
  console.log(`@date-fns/tz distinct witnesses available for ${witnessed} of ${results.length} screened candidates.`);
}

if (import.meta.main) await main();
