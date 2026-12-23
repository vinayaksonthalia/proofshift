import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { runEngineer } from './agents.ts';
import { summarizeMutation } from './agent-evidence.ts';
import { runCampaign, type CampaignCandidate } from './campaign.ts';
import { configureTirionHome, route } from './cli-config.ts';
import { dateFnsZones } from './datefns-plan.ts';
import { runDateFnsProcess } from './datefns-process.ts';
import type { MutationEvidence, MutationTarget, SuiteResult } from './mutation.ts';
import { verificationEnv } from './verification-runtime.ts';
import { runTirion, workerRouteForAttempt, type TirionRoute } from './worker.ts';
import { atomicWrite, capturePatch, digest, isProviderLimit, openRun, runGit, withScratch } from './workflow-store.ts';

export const dayjsOrigin = 'https://github.com/iamkun/dayjs.git';
export const dayjsRevision = 'eafca5bdac745f320844a546011db445d2458af8';

export const dayjsPlugins = [
  { name: 'calendar', source: 'src/plugin/calendar/index.js', test: 'test/plugin/calendar.test.js' },
  { name: 'duration', source: 'src/plugin/duration/index.js', test: 'test/plugin/duration.test.js' },
  { name: 'weekOfYear', source: 'src/plugin/weekOfYear/index.js', test: 'test/plugin/weekOfYear.test.js' },
  { name: 'utc', source: 'src/plugin/utc/index.js', test: 'test/plugin/utc.test.js' },
  { name: 'customParseFormat', source: 'src/plugin/customParseFormat/index.js', test: 'test/plugin/customParseFormat.test.js' },
  { name: 'minMax', source: 'src/plugin/minMax/index.js', test: 'test/plugin/minMax.test.js' },
  { name: 'relativeTime', source: 'src/plugin/relativeTime/index.js', test: 'test/plugin/relativeTime.test.js' },
  { name: 'objectSupport', source: 'src/plugin/objectSupport/index.js', test: 'test/plugin/objectSupport.test.js' },
] as const;

export type DayjsPluginName = (typeof dayjsPlugins)[number]['name'];

export type DayjsItem = {
  candidate: CampaignCandidate;
  target: MutationTarget;
  plugin: DayjsPluginName;
  localFinding: { engine: 'SonarJS ESLint'; version: string; ruleId: string; path: string; line: number };
  witness: string[];
  heldOut: string[];
  oracle?: { source: string; probeKills?: number };
  challengerTestName: string;
};

type DayjsZoneResult = SuiteResult & {
  zone: string;
  testsSha256?: string;
};

const replacements: Record<string, string> = {
  '<': '<=', '<=': '<', '>': '>=', '>=': '>',
  '===': '!==', '!==': '===', '&&': '||', '||': '&&',
};

function isContained(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function validateDayjsDir(inputPath: string, label: string): string {
  if (!inputPath || inputPath.includes('\0')) throw new Error(`Invalid ${label}`);
  const cwd = process.cwd();
  const realCwd = realpathSync(cwd);
  const rawTmp = '/tmp';
  const realTmp = realpathSync(rawTmp);
  const candidate = resolve(inputPath);
  const inCwd = isContained(cwd, candidate) || isContained(realCwd, candidate);
  const inTmp = isContained(rawTmp, candidate) || isContained(realTmp, candidate);
  if (!inCwd && !inTmp) throw new Error(`${label} escapes allowed roots`);
  const realCandidate = realpathSync(candidate);
  if (!isContained(realCwd, realCandidate) && !isContained(realTmp, realCandidate)) {
    throw new Error(`${label} escapes allowed roots`);
  }
  const info = lstatSync(realCandidate);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Invalid ${label}`);
  return realCandidate;
}

export function dayjsContractAssertions(plugin: DayjsPluginName): string[] {
  if (plugin === 'calendar') {
    const refs = [
      ['2024-06-15T12:00:00Z', '2024-06-08T12:00:00Z', '06/08/2024', '2024-06-09T00:00:00Z', 'Last Sunday at 12:00 AM', '2024-06-09T12:00:00Z', 'Last Sunday at 12:00 PM', '2024-06-14T00:00:00Z', 'Yesterday at 12:00 AM', '2024-06-15T00:00:00Z', 'Today at 12:00 AM', '2024-06-16T00:00:00Z', 'Tomorrow at 12:00 AM', '2024-06-17T00:00:00Z', 'Monday at 12:00 AM', '2024-06-22T00:00:00Z', '06/22/2024'],
      ['2024-08-20T12:00:00Z', '2024-08-13T12:00:00Z', '08/13/2024', '2024-08-14T00:00:00Z', 'Last Wednesday at 12:00 AM', '2024-08-14T12:00:00Z', 'Last Wednesday at 12:00 PM', '2024-08-19T00:00:00Z', 'Yesterday at 12:00 AM', '2024-08-20T00:00:00Z', 'Today at 12:00 AM', '2024-08-21T00:00:00Z', 'Tomorrow at 12:00 AM', '2024-08-22T00:00:00Z', 'Thursday at 12:00 AM', '2024-08-27T00:00:00Z', '08/27/2024'],
    ];
    return refs.flatMap(([r, d1, e1, d2, e2, d3, e3, d4, e4, d5, e5, d6, e6, d7, e7, d8, e8]) => [
      `expect(dayjs('${d1}').utc().calendar(dayjs('${r}').utc())).toBe('${e1}');`,
      `expect(dayjs('${d2}').utc().calendar(dayjs('${r}').utc())).toBe('${e2}');`,
      `expect(dayjs('${d3}').utc().calendar(dayjs('${r}').utc())).toBe('${e3}');`,
      `expect(dayjs('${d4}').utc().calendar(dayjs('${r}').utc())).toBe('${e4}');`,
      `expect(dayjs('${d5}').utc().calendar(dayjs('${r}').utc())).toBe('${e5}');`,
      `expect(dayjs('${d6}').utc().calendar(dayjs('${r}').utc())).toBe('${e6}');`,
      `expect(dayjs('${d7}').utc().calendar(dayjs('${r}').utc())).toBe('${e7}');`,
      `expect(dayjs('${d8}').utc().calendar(dayjs('${r}').utc())).toBe('${e8}');`,
    ]);
  }
  if (plugin === 'duration') {
    return [
      `expect(dayjs.duration(0).toISOString()).toBe('P0D');`,
      `expect(dayjs.duration(-1, 'years').toISOString()).toBe('-P1Y');`,
      `expect(dayjs.duration(-2, 'years').toISOString()).toBe('-P2Y');`,
      `expect(dayjs.duration(-1, 'months').toISOString()).toBe('-P1M');`,
      `expect(dayjs.duration(-3, 'months').toISOString()).toBe('-P3M');`,
      `expect(dayjs.duration(-1, 'days').toISOString()).toBe('-P1D');`,
      `expect(dayjs.duration(-4, 'days').toISOString()).toBe('-P4D');`,
      `expect(dayjs.duration(-1, 'hours').toISOString()).toBe('-PT1H');`,
      `expect(dayjs.duration(-5, 'hours').toISOString()).toBe('-PT5H');`,
      `expect(dayjs.duration(-1, 'minutes').toISOString()).toBe('-PT1M');`,
      `expect(dayjs.duration(-6, 'minutes').toISOString()).toBe('-PT6M');`,
      `expect(dayjs.duration(-1, 'seconds').toISOString()).toBe('-PT1S');`,
      `expect(dayjs.duration(-7, 'seconds').toISOString()).toBe('-PT7S');`,
      `expect(dayjs.duration(0, 'seconds').toISOString()).toBe('P0D');`,
      `expect(dayjs.duration({ years: 1, months: 2, days: 3, hours: 4, minutes: 5, seconds: 6 }).toISOString()).toBe('P1Y2M3DT4H5M6S');`,
      `expect(dayjs.duration({ years: 0, seconds: -2 }).toISOString()).toBe('-PT2S');`,
      `expect(dayjs.duration({ minutes: -3 }).toISOString()).toBe('-PT3M');`,
      `expect(dayjs.duration({ hours: -4 }).toISOString()).toBe('-PT4H');`,
      `expect(dayjs.duration({ days: -5 }).toISOString()).toBe('-P5D');`,
      `expect(dayjs.duration({ months: -6 }).toISOString()).toBe('-P6M');`,
      `expect(dayjs.duration({ years: -7 }).toISOString()).toBe('-P7Y');`,
    ];
  }
  if (plugin === 'weekOfYear') {
    return [
      `expect(dayjs('2024-06-28').week()).toBe(26);`,
      `expect(dayjs('2024-07-26').week()).toBe(30);`,
      `expect(dayjs('2024-12-24').week()).toBe(52);`,
      `expect(dayjs('2024-12-25').week()).toBe(52);`,
      `expect(dayjs('2024-12-26').week()).toBe(52);`,
      `expect(dayjs('2024-12-28').week()).toBe(52);`,
      `expect(dayjs('2024-12-29').week()).toBe(1);`,
      `expect(dayjs('2024-12-31').week()).toBe(1);`,
      `expect(dayjs('2025-12-25').week()).toBe(52);`,
      `expect(dayjs('2025-12-28').week()).toBe(1);`,
      `expect(dayjs('2023-12-25').week()).toBe(52);`,
      `expect(dayjs('2023-12-31').week()).toBe(1);`,
    ];
  }
  if (plugin === 'utc') {
    return [
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(16).utcOffset()).toBe(960);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(-16).utcOffset()).toBe(-960);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(17).utcOffset()).toBe(17);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(-17).utcOffset()).toBe(-17);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(0).utcOffset()).toBe(0);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(5.5).utcOffset()).toBe(330);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(330).utcOffset()).toBe(330);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(16, true).utcOffset()).toBe(960);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').utcOffset(17, true).utcOffset()).toBe(17);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').isSame(dayjs.utc('2024-06-15T12:00:00Z'))).toBe(true);`,
      `expect(dayjs.utc('2024-06-15T12:00:00Z').isSame(dayjs('2024-06-15T12:00:00Z'))).toBe(true);`,
    ];
  }
  if (plugin === 'customParseFormat') {
    return [
      `expect(dayjs('68-01-15', 'YY-MM-DD', true).year()).toBe(2068);`,
      `expect(dayjs('68-06-01', 'YY-MM-DD', true).year()).toBe(2068);`,
      `expect(dayjs('69-01-15', 'YY-MM-DD', true).year()).toBe(1969);`,
      `expect(dayjs('69-06-01', 'YY-MM-DD', true).year()).toBe(1969);`,
      `expect(dayjs('00-01-01', 'YY-MM-DD', true).year()).toBe(2000);`,
      `expect(dayjs('99-12-31', 'YY-MM-DD', true).year()).toBe(1999);`,
      `expect(dayjs('2024-05-10 12:00 PM', 'YYYY-MM-DD hh:mm A', true).hour()).toBe(12);`,
      `expect(dayjs('2024-05-10 12:00 AM', 'YYYY-MM-DD hh:mm A', true).hour()).toBe(0);`,
      `expect(dayjs('2024-01-01T12:00:00+05:30', 'YYYY-MM-DDTHH:mm:ssZ', true).utc().hour()).toBe(6);`,
      `expect(dayjs('2024-01-01T12:00:00-04:00', 'YYYY-MM-DDTHH:mm:ssZ', true).utc().hour()).toBe(16);`,
      `expect(dayjs('2024-02-29', 'YYYY-MM-DD', true).isValid()).toBe(true);`,
      `expect(dayjs('2023-02-29', 'YYYY-MM-DD', true).isValid()).toBe(false);`,
    ];
  }
  return [];
}

function caseKey(assertion: string): string {
  const m = /^expect\((.+)\)\.(?:toBe|toBeNull)\(/.exec(assertion);
  return (m ? m[1] : assertion).replaceAll(/\s+/g, '');
}

function appendAssertions(base: string, assertions: string[], plugin: DayjsPluginName, testName?: string): string {
  const extra = plugin === 'calendar' && !base.includes('plugin/utc')
    ? "\nimport _fgUtc from '../../src/plugin/utc'\ndayjs.extend(_fgUtc)\n"
    : '';
  const wrap = (stmts: string[]) => plugin === 'calendar'
    ? `  const _fgPrevLocale = dayjs.locale()\n  dayjs.locale('en')\n  try {\n    ${stmts.join('\n    ')}\n  } finally {\n    dayjs.locale(_fgPrevLocale)\n  }`
    : plugin === 'customParseFormat'
      ? `  jest.resetModules()\n  const _fgD = require('../../src')\n  const _fgP = require('../../src/plugin/customParseFormat')\n  const dayjs = _fgD.default || _fgD\n  dayjs.extend(_fgP.default || _fgP)\n  ${stmts.join('\n  ')}`
      : `  ${stmts.join('\n  ')}`;
  const body = testName
    ? `it(${JSON.stringify(testName)}, () => {\n${wrap(assertions)}\n})`
    : assertions.map((a, i) => `it('falsegreen dayjs probe ${i}', () => {\n${wrap([a])}\n})`).join('\n');
  return `${base}${extra}\n${body}\n`;
}

function linkNodeModules(cwd: string, repoPath: string) {
  const target = join(repoPath, 'node_modules');
  const dest = join(cwd, 'node_modules');
  if (!lstatSync(dest, { throwIfNoEntry: false })) symlinkSync(target, dest);
}

type JestAssertion = {
  title: string;
  fullName: string;
  status: string;
  failureDetails?: Array<{ matcherResult?: unknown }>;
  failureMessages?: string[];
};

export function isFocusedJestMatcherFailure(assertion: JestAssertion, focusTestName: string): boolean {
  if (assertion.title !== focusTestName && assertion.fullName !== focusTestName) return false;
  if (Array.isArray(assertion.failureDetails) &&
      assertion.failureDetails.some(d => d?.matcherResult && typeof d.matcherResult === 'object')) {
    return true;
  }
  // Jest 22-25 omits failureDetails and reports expect() matcher failures via failureMessages.
  return Array.isArray(assertion.failureMessages) &&
    assertion.failureMessages.some(msg =>
      typeof msg === 'string' &&
      /^Error: expect\(received\)\.(?:toBe|toBeNull)\(/.test(msg.trim()),
    );
}

async function runJestJson(cwd: string, testFile: string, tz: string, signal: AbortSignal, namePattern?: string) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'fg-dayjs-'));
  const out = join(dir, 'jest.json');
  const start = performance.now();
  try {
    const args = ['./node_modules/.bin/jest', testFile, '--coverage=false', '--runInBand', '--json', `--outputFile=${out}`];
    if (namePattern) args.push('--testNamePattern', namePattern);
    const res = await runDateFnsProcess(process.execPath, args, cwd, { ...verificationEnv, TZ: tz }, signal, 60_000);
    if (signal.aborted || res.timedOut || res.exitCode === null) return undefined;
    const info = lstatSync(out, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 8_000_000) return undefined;
    const parsed = JSON.parse(readFileSync(out, 'utf8'));
    const assertions: JestAssertion[] = (parsed.testResults ?? []).flatMap(
      (s: { assertionResults?: JestAssertion[] }) => s.assertionResults ?? [],
    );
    const testsSha256 = digest(JSON.stringify(
      assertions.map(a => JSON.stringify([a.fullName, a.status === 'pending' || a.status === 'skipped'])).toSorted((x, y) => x.localeCompare(y)),
    ));
    return {
      exitCode: res.exitCode,
      success: parsed.success === true,
      durationMs: Math.round(performance.now() - start),
      passed: Number(parsed.numPassedTests ?? 0),
      failed: Number(parsed.numFailedTests ?? 0),
      total: Number(parsed.numTotalTests ?? 0),
      runtimeErrors: Number(parsed.numRuntimeErrorTestSuites ?? 0),
      wasInterrupted: parsed.wasInterrupted === true,
      testsSha256,
      assertions,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function planDayjs(repositoryPath: string, toolsPath: string): DayjsItem[] {
  if (runGit(repositoryPath, ['remote', 'get-url', 'origin']).trim() !== dayjsOrigin) {
    throw new Error('Unexpected dayjs repository origin');
  }
  const req = createRequire(join(realpathSync(toolsPath), 'package.json'));
  const parser = req('@typescript-eslint/parser');
  const { Linter } = req('eslint');
  const sonarjs = req('eslint-plugin-sonarjs');
  const { version } = req('eslint-plugin-sonarjs/package.json');
  const linter = new Linter({ configType: 'flat' });
  const items: DayjsItem[] = [];
  for (const plugin of dayjsPlugins) {
    const source = runGit(repositoryPath, ['show', `${dayjsRevision}:${plugin.source}`]);
    runGit(repositoryPath, ['show', `${dayjsRevision}:${plugin.test}`]);
    const msgs = linter.verify(source, [{
      files: ['**/*.js'],
      languageOptions: { parser, ecmaVersion: 2022, sourceType: 'module' },
      plugins: { sonarjs },
      rules: { 'sonarjs/cognitive-complexity': ['error', 5] },
    }], { filename: plugin.source });
    const finding = msgs.find((m: { ruleId: string }) => m.ruleId === 'sonarjs/cognitive-complexity');
    if (!finding) continue;
    const ast = parser.parse(source, { range: true, ecmaVersion: 2022, sourceType: 'module' });
    const nodes: Array<{ opStart: number; opEnd: number; operator: string }> = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      const node = n as {
        type?: string; operator?: string;
        left?: { range?: [number, number] }; right?: { range?: [number, number] };
        [k: string]: unknown;
      };
      if ((node.type === 'BinaryExpression' || node.type === 'LogicalExpression') &&
          node.operator && Object.hasOwn(replacements, node.operator) &&
          node.left?.range && node.right?.range) {
        const gap = source.slice(node.left.range[1], node.right.range[0]);
        const rel = gap.indexOf(node.operator);
        if (rel >= 0) {
          const opStart = node.left.range[1] + rel;
          nodes.push({ opStart, opEnd: opStart + node.operator.length, operator: node.operator });
        }
      }
      for (const [k, v] of Object.entries(node)) {
        if (k !== 'range' && k !== 'loc' && k !== 'parent') walk(v);
      }
    };
    walk(ast);
    const seen = new Set<string>();
    const seenAnchor = new Set<string>();
    for (const node of nodes) {
      let winStart = Math.max(0, source.lastIndexOf('\n', node.opStart - 1) + 1);
      let winEnd = source.indexOf('\n', node.opEnd);
      if (winEnd < 0) winEnd = source.length;
      // Expand window until unique in source (up to 4 lines total).
      let expansions = 0;
      while (expansions < 4) {
        const candidate = source.slice(winStart, winEnd);
        const first = source.indexOf(candidate);
        if (first === winStart && source.indexOf(candidate, first + 1) < 0) break;
        const prevNl = winStart > 0 ? source.lastIndexOf('\n', winStart - 2) : -1;
        winStart = prevNl >= 0 ? prevNl + 1 : 0;
        const nextNl = source.indexOf('\n', winEnd + 1);
        winEnd = nextNl >= 0 ? nextNl : source.length;
        expansions++;
      }
      const before = source.slice(winStart, winEnd);
      const firstIdx = source.indexOf(before);
      if (before.length > 260 || firstIdx !== winStart || source.indexOf(before, firstIdx + 1) >= 0) continue;
      const relOp = node.opStart - winStart;
      const after = before.slice(0, relOp) + replacements[node.operator] + before.slice(relOp + node.operator.length);
      const anchorKey = `${plugin.source}\0${node.opStart}\0${replacements[node.operator]}`;
      if (seenAnchor.has(anchorKey)) continue;
      seenAnchor.add(anchorKey);
      const line = source.slice(0, firstIdx).split('\n').length;
      const candidateId = `${plugin.name.toLowerCase()}-${line}-${digest(plugin.source + '\0' + node.opStart + '\0' + after).slice(0, 10)}`;
      if (seen.has(candidateId)) continue;
      seen.add(candidateId);
      items.push({
        plugin: plugin.name,
        candidate: {
          candidateId,
          targetId: 'dayjs',
          repository: dayjsOrigin,
          revision: dayjsRevision,
        },
        target: {
          id: 'dayjs',
          repository: dayjsOrigin,
          revision: dayjsRevision,
          install: ['true'],
          tests: [{ name: 'jest-utc', command: ['TZ=UTC', 'jest', plugin.test], runner: 'jest' }],
          testPaths: [plugin.test],
          mutation: {
            path: plugin.source,
            sourceSha256: digest(source),
            line,
            before,
            after,
          },
        },
        localFinding: { engine: 'SonarJS ESLint', version, ruleId: finding.ruleId, path: plugin.source, line: finding.line },
        witness: [],
        heldOut: [],
        challengerTestName: `guards ${plugin.name} boundary ${candidateId}`,
      });
    }
  }
  return items;
}

type DayjsProbeEntry = {
  status: 'native-killed' | 'witnesses' | 'no-distinct-witness' | 'native-error';
  probeKills?: number;
  witness?: string[];
  heldOut?: string[];
};

export async function screenDayjs(
  items: DayjsItem[],
  repositoryPath: string,
  signal: AbortSignal,
  directory: string,
  readOnly = false,
): Promise<DayjsItem[]> {
  const file = 'dayjs-probes.json';
  let results: Record<string, DayjsProbeEntry> = {};
  const existing = lstatSync(join(directory, file), { throwIfNoEntry: false });
  if (existing?.isFile() && existing.size <= 2_000_000) {
    const parsed = JSON.parse(readFileSync(join(directory, file), 'utf8'));
    if (parsed.revision === dayjsRevision && parsed.results && typeof parsed.results === 'object') {
      results = parsed.results;
    }
  }
  const pending = items.filter(i => !results[i.candidate.candidateId]);
  if (pending.length && !readOnly) {
    await withScratch(repositoryPath, dayjsRevision, async cwd => {
      linkNodeModules(cwd, repositoryPath);
      const pristineCache = new Map<string, { assertions: string[]; passed: Set<string> }>();
      for (const item of pending) {
        if (signal.aborted) break;
        const plugin = dayjsPlugins.find(p => p.name === item.plugin)!;
        const srcPath = join(cwd, plugin.source);
        const testPath = join(cwd, plugin.test);
        const origSrc = readFileSync(srcPath, 'utf8');
        const origTest = readFileSync(testPath, 'utf8');
        const { before, after } = item.target.mutation;
        const off = origSrc.indexOf(before);
        if (off < 0 || origSrc.indexOf(before, off + 1) >= 0) {
          results[item.candidate.candidateId] = { status: 'native-error' };
          continue;
        }
        const mutatedSrc = origSrc.slice(0, off) + after + origSrc.slice(off + before.length);
        try {
          writeFileSync(srcPath, mutatedSrc);
          const native = await runJestJson(cwd, plugin.test, 'UTC', signal);
          if (!native) {
            results[item.candidate.candidateId] = { status: 'native-error' };
          } else if (native.failed > 0 || native.exitCode !== 0) {
            results[item.candidate.candidateId] = { status: 'native-killed' };
          } else {
            let cached = pristineCache.get(plugin.name);
            if (!cached) {
              const assertions = dayjsContractAssertions(plugin.name);
              writeFileSync(srcPath, origSrc);
              writeFileSync(testPath, appendAssertions(origTest, assertions, plugin.name));
              const pr = await runJestJson(cwd, plugin.test, 'UTC', signal, 'falsegreen dayjs probe ');
              const passed = new Set<string>(
                (pr?.assertions ?? []).filter(a => a.status === 'passed').map(a => a.title),
              );
              cached = { assertions, passed };
              pristineCache.set(plugin.name, cached);
              writeFileSync(srcPath, mutatedSrc);
            }
            writeFileSync(testPath, appendAssertions(origTest, cached.assertions, plugin.name));
            const mu = await runJestJson(cwd, plugin.test, 'UTC', signal, 'falsegreen dayjs probe ');
            const killed = (mu?.assertions ?? [])
              .filter(a => cached!.passed.has(a.title) && a.status === 'failed')
              .map(a => cached!.assertions[Number(a.title.replace('falsegreen dayjs probe ', ''))])
              .filter(Boolean);
            const unique = [...new Set(killed)];
            const witness = unique[0];
            const heldOut = unique.find(a => caseKey(a) !== caseKey(witness));
            if (witness && heldOut) {
              results[item.candidate.candidateId] = { status: 'witnesses', probeKills: unique.length, witness: [witness], heldOut: [heldOut] };
            } else {
              results[item.candidate.candidateId] = { status: 'no-distinct-witness', probeKills: unique.length };
            }
          }
        } finally {
          writeFileSync(srcPath, origSrc);
          writeFileSync(testPath, origTest);
        }
        atomicWrite(directory, file, JSON.stringify({ revision: dayjsRevision, results }, null, 2) + '\n');
      }
    });
  }
  return items.map(item => {
    const r = results[item.candidate.candidateId];
    return r?.status === 'witnesses' && r.witness?.length && r.heldOut?.length
      ? { ...item, witness: r.witness, heldOut: r.heldOut, oracle: { source: 'Independent dayjs contract assertions', probeKills: r.probeKills } }
      : item;
  });
}

function buildDayjsPatch(workspacePath: string, plugin: DayjsPluginName, testPath: string, statement: string, testName: string): string {
  const full = join(workspacePath, testPath);
  const orig = readFileSync(full, 'utf8');
  try {
    writeFileSync(full, appendAssertions(orig, [statement], plugin, testName));
    return runGit(workspacePath, ['diff', '--', testPath]);
  } finally {
    writeFileSync(full, orig);
  }
}

function toSuiteResult(r: DayjsZoneResult): SuiteResult {
  return {
    name: r.name,
    command: r.command,
    status: r.status,
    exitCode: r.exitCode,
    elapsedMs: r.elapsedMs,
    totalTests: r.totalTests,
    failedTests: r.failedTests,
    ...(r.failedTestNames ? { failedTestNames: r.failedTestNames } : {}),
  };
}

async function runDayjsSuiteZone(
  cwd: string,
  testFile: string,
  zone: string,
  signal: AbortSignal,
  focusTestName?: string,
): Promise<DayjsZoneResult> {
  const r = await runJestJson(cwd, testFile, zone, signal);
  const base: DayjsZoneResult = {
    zone,
    name: `timezone-${zone}`,
    command: [`TZ=${zone}`, 'jest', testFile],
    status: 'error',
    exitCode: r?.exitCode ?? null,
    elapsedMs: r?.durationMs ?? 0,
    totalTests: r?.total ?? 0,
    failedTests: r?.failed ?? 0,
  };
  if (!r || r.wasInterrupted || r.runtimeErrors !== 0 || r.total < 1) return base;
  base.testsSha256 = r.testsSha256;
  if (r.exitCode === 0 && r.success && r.failed === 0) {
    base.status = 'passed';
    return base;
  }
  const failed = r.assertions.filter(a => a.status === 'failed');
  if (r.exitCode === 1 && !r.success && failed.length === 1 && focusTestName &&
      isFocusedJestMatcherFailure(failed[0], focusTestName)) {
    base.status = 'assertion-failure';
    base.failedTestNames = [focusTestName];
  }
  return base;
}

export async function filterPassingDayjsZones(
  repositoryPath: string,
  pluginName: DayjsPluginName,
  zones: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  const plugin = dayjsPlugins.find(p => p.name === pluginName)!;
  const passing: string[] = [];
  await withScratch(repositoryPath, dayjsRevision, async cwd => {
    linkNodeModules(cwd, repositoryPath);
    for (const zone of zones) {
      if (signal.aborted) break;
      const r = await runDayjsSuiteZone(cwd, plugin.test, zone, signal);
      if (r.status === 'passed') passing.push(zone);
    }
  });
  return passing;
}

async function runDayjsMatrix(
  item: DayjsItem,
  repositoryPath: string,
  zones: readonly string[],
  phase: 'survivor' | 'challenger' | 'holdout' | 'replay',
  signal: AbortSignal,
  options?: { patch?: string; testName?: string; baselineShas?: Map<string, string> },
): Promise<{ evidence: MutationEvidence; baselineShas?: Map<string, string> }> {
  const plugin = dayjsPlugins.find(p => p.name === item.plugin)!;
  const evidence: MutationEvidence = {
    targetId: item.target.id,
    revision: dayjsRevision,
    verdict: 'blocked',
    phaseResults: {},
  };
  let baselineShas = options?.baselineShas;
  await withScratch(repositoryPath, dayjsRevision, async cwd => {
    linkNodeModules(cwd, repositoryPath);
    const srcPath = join(cwd, plugin.source);
    const origBytes = readFileSync(srcPath);
    const origSrc = origBytes.toString('utf8');
    const { sourceSha256, before, after, line } = item.target.mutation;
    const off = origSrc.indexOf(before);
    if (digest(origSrc) !== sourceSha256 || off < 0 || origSrc.indexOf(before, off + 1) >= 0 ||
        origSrc.slice(0, off).split('\n').length !== line) {
      evidence.reason = 'Source fingerprint or mutation anchor mismatch.';
      return;
    }
    const mutatedSrc = origSrc.slice(0, off) + after + origSrc.slice(off + before.length);
    const runAll = async (focusTestName?: string, expectedStatus: SuiteResult['status'] = 'passed') => {
      const results: DayjsZoneResult[] = [];
      for (const zone of zones) {
        if (signal.aborted) break;
        const r = await runDayjsSuiteZone(cwd, plugin.test, zone, signal, focusTestName);
        results.push(r);
        if (r.status !== expectedStatus) break;
      }
      return results;
    };

    if (phase === 'survivor') {
      const base = await runAll();
      if (signal.aborted) return;
      evidence.phaseResults.baseline = base.map(toSuiteResult);
      if (base.length !== zones.length || base.some(r => r.status !== 'passed' || !r.testsSha256)) {
        evidence.reason = 'Baseline suite did not pass across all configured zones.';
        return;
      }
      baselineShas = new Map(base.map(r => [r.zone, r.testsSha256!]));
      try {
        writeFileSync(srcPath, mutatedSrc);
        const mut = await runAll();
        if (signal.aborted) return;
        evidence.phaseResults.mutant = mut.map(toSuiteResult);
        if (mut.length !== zones.length || mut.some(r => r.status !== 'passed' || r.testsSha256 !== baselineShas?.get(r.zone))) {
          evidence.reason = 'Mutant did not survive unchanged suite across all configured zones.';
          return;
        }
      } finally {
        writeFileSync(srcPath, origBytes);
      }
      const restored = await runAll();
      if (signal.aborted) return;
      evidence.phaseResults.restored = restored.map(toSuiteResult);
      if (restored.length !== zones.length || restored.some(r => r.status !== 'passed' || r.testsSha256 !== baselineShas?.get(r.zone))) {
        evidence.reason = 'Restored suite did not match baseline across all configured zones.';
        return;
      }
      evidence.verdict = 'survived';
      return;
    }

    if (!options?.patch || !options.testName) {
      evidence.reason = 'Missing challenger patch or test name.';
      return;
    }
    if (phase === 'challenger' || phase === 'replay') {
      const base = await runAll();
      if (signal.aborted) return;
      evidence.phaseResults.baseline = base.map(toSuiteResult);
      if (base.length !== zones.length || base.some(r => r.status !== 'passed' || !r.testsSha256)) {
        evidence.reason = 'Baseline suite did not pass before applying challenger patch.';
        return;
      }
      baselineShas = new Map(base.map(r => [r.zone, r.testsSha256!]));
    }
    runGit(cwd, ['apply', '--recount', '-'], options.patch);
    let challenged: DayjsZoneResult[] = [];
    try {
      writeFileSync(srcPath, mutatedSrc);
      challenged = await runAll(options.testName, 'assertion-failure');
      if (signal.aborted) return;
      evidence.phaseResults.challenged = challenged.map(toSuiteResult);
      if (challenged.length !== zones.length || challenged.some(r => r.status !== 'assertion-failure')) {
        evidence.reason = 'Assertion did not fail with a single focused matcher failure across all configured zones.';
        return;
      }
    } finally {
      writeFileSync(srcPath, origBytes);
    }
    if (phase === 'challenger' || phase === 'replay') {
      const restored = await runAll();
      if (signal.aborted) return;
      evidence.phaseResults.restored = restored.map(toSuiteResult);
      const challengedShas = new Map(challenged.map(r => [r.zone, r.testsSha256]));
      if (restored.length !== zones.length ||
          restored.some(r => r.status !== 'passed' || !r.testsSha256 || r.testsSha256 !== challengedShas.get(r.zone))) {
        evidence.reason = 'Restored patched suite failed or changed test identities across configured zones.';
        return;
      }
    }
    evidence.verdict = 'killed';
  });
  return { evidence, baselineShas };
}

export async function runDayjsInvestigation({
  item, repositoryPath, runDir, signal, agents, zones, maxAttempts = 3,
}: {
  item: DayjsItem;
  repositoryPath: string;
  runDir: string;
  signal: AbortSignal;
  agents: { investigator: TirionRoute; worker: TirionRoute; tirionHome: string; executable: string };
  zones: readonly string[];
  maxAttempts?: number;
}) {
  const plugin = dayjsPlugins.find(p => p.name === item.plugin)!;
  const run = openRun(runDir, {
    ...item.candidate,
    configHash: digest(JSON.stringify({ item: item.candidate.candidateId, zones, mode: 'dayjs-local', investigator: agents.investigator.model, worker: agents.worker.model })),
    issueKey: item.localFinding.ruleId,
    sonarBranch: 'local-audit',
  });
  const state = run.state as typeof run.state & { localFinding?: unknown; localOracle?: unknown };
  const agent = { runDir, route: agents.investigator, signal };
  const defer = (reason: string) => { state.reason = reason; state.outcome = 'deferred'; run.save('done', 'local_audit_completed'); };
  const pause = (reason: string) => { state.reason = reason; run.save(state.stage, 'provider_limit_paused'); return state; };

  try {
    while (state.stage !== 'done' && !signal.aborted) {
      switch (state.stage) {
        case 'baseline':
          state.localFinding = item.localFinding;
          if (item.oracle) state.localOracle = item.oracle;
          run.save('survivor', 'local_sonarjs_finding_verified');
          break;
        case 'survivor': {
          const { evidence } = await runDayjsMatrix(item, repositoryPath, zones, 'survivor', signal);
          if (signal.aborted) break;
          state.survivor = evidence;
          if (state.survivor.verdict === 'survived') run.save('investigate', 'local_survivor_reproduced');
          else defer(evidence.reason ?? 'Mutation did not pass the unchanged suite.');
          break;
        }
        case 'investigate': {
          const snippet = await withScratch(repositoryPath, dayjsRevision, async cwd => {
            const lines = readFileSync(join(cwd, plugin.source), 'utf8').split('\n');
            return lines.slice(Math.max(0, item.target.mutation.line - 20), item.target.mutation.line + 18).join('\n');
          });
          state.investigator = await runEngineer({
            ...agent,
            role: 'investigator',
            evidence: {
              finding: item.localFinding,
              revision: dayjsRevision,
              experimentVerdict: state.survivor?.verdict,
              mutation: item.target.mutation,
              publicApis: [`dayjs.${plugin.name}`],
              scope: 'SonarJS finding verified on pinned iamkun/dayjs checkout. Judge whether the logic change alters the public contract.',
            },
            evidenceSections: { finding: item.localFinding, execution: summarizeMutation(state.survivor), source: { source: snippet } },
          });
          if (signal.aborted) break;
          if (isProviderLimit(state.investigator.failure)) return pause(state.investigator.failure);
          if (state.investigator.decision === 'strengthen') {
            delete state.reason;
            run.save('challenge', 'local_investigator_delegated');
          } else defer(state.investigator.reason);
          break;
        }
        case 'challenge': {
          if (state.challengerAttempts.length >= maxAttempts) { defer('Local challenger attempts exhausted.'); break; }
          const previousWorkers = state.challengerAttempts.map(a => a.worker).filter((w): w is NonNullable<typeof w> => Boolean(w));
          const selectedRoute = workerRouteForAttempt(agents.worker, previousWorkers);
          if (!selectedRoute) { defer('All configured free worker routes unavailable.'); break; }
          const prev = state.challengerAttempts.at(-1);
          const sameRoute = prev?.worker?.model === selectedRoute.model && prev?.worker?.provider === selectedRoute.provider;
          const retryWait = sameRoute && prev?.worker?.reason === 'provider_unavailable' && prev.worker.retryAfterMs
            ? Math.min(prev.worker.retryAfterMs, 65_000) : 0;
          if (retryWait > 0) {
            await delay(retryWait, undefined, { signal }).catch(err => { if (!signal.aborted) throw err; });
            if (signal.aborted) break;
          }
          const switchedRoute = selectedRoute.provider !== agents.worker.provider || selectedRoute.model !== agents.worker.model;
          const feedback = prev?.worker?.reason === 'assertion_policy_rejected'
            ? `Previous proposal rejected (${prev.worker.policyReason ?? 'policy'}). Return raw JSON with one valid expect(dayjs...).toBe(...) statement.`
            : prev?.mutation?.verdict === 'blocked'
              ? 'Previous assertion did not fail uniquely on the mutated code while passing pristine code.'
              : '';
          const attempt = { attempt: state.challengerAttempts.length + 1 } as typeof state.challengerAttempts[number];
          state.challengerAttempts.push(attempt);
          run.save('challenge', 'local_challenger_started', attempt.attempt);
          const attemptHome = switchedRoute ? mkdtempSync(join(realpathSync(tmpdir()), 'fg-dayjs-w-')) : undefined;
          let patch: string | undefined;
          try {
            if (attemptHome) configureTirionHome(attemptHome, selectedRoute);
            patch = await withScratch(repositoryPath, dayjsRevision, async cwd => {
              const lines = readFileSync(join(cwd, plugin.source), 'utf8').split('\n');
              const snippet = lines.slice(Math.max(0, item.target.mutation.line - 20), item.target.mutation.line + 18).join('\n');
              const prompt = [
                `Write ONE deterministic Jest regression assertion for iamkun/dayjs plugin "${plugin.name}" (${plugin.source}).`,
                `Changed line ${item.target.mutation.line}: ${JSON.stringify(item.target.mutation.before)} -> ${JSON.stringify(item.target.mutation.after)}`,
                'Source excerpt:',
                snippet,
                'Return ONLY raw JSON (no markdown fences, no commentary):',
                '{"assertion":"expect(dayjs(...).method(...)).toBe(...);"}',
                plugin.name === 'calendar' ? 'Note: use dayjs(iso).utc().calendar(dayjs(ref).utc()) for timezone-independent calendar assertions.' : '',
                plugin.name === 'duration' ? 'Note: use dayjs.duration(...).toISOString() for duration assertions.' : '',
                plugin.name === 'utc' ? 'Note: use dayjs.utc(...).utcOffset(...).utcOffset() for UTC offset boundary assertions.' : '',
                plugin.name === 'customParseFormat' ? 'Note: use dayjs(str, fmt, true).year() (or .hour()/.isValid()) for parse format assertions.' : '',
                'Forbidden: eval, require, import, process, Date.now().',
                feedback,
              ].filter(Boolean).join('\n\n');
              const res = await runTirion({
                executable: agents.executable,
                tirionHome: attemptHome ?? agents.tirionHome,
                workspacePath: cwd,
                route: selectedRoute,
                prompt,
                signal,
                requireEffectiveModel: switchedRoute,
                dayjsTest: {
                  path: plugin.test,
                  title: item.challengerTestName,
                  plugin: plugin.name,
                  heldOut: item.heldOut,
                },
              });
              attempt.worker = res;
              if (res.status !== 'succeeded') return undefined;
              return capturePatch(cwd, [plugin.test]);
            });
          } catch {
            attempt.reason = 'local_challenger_patch_rejected';
          } finally {
            if (attemptHome) rmSync(attemptHome, { recursive: true, force: true });
          }
          if (signal.aborted) break;
          if (!patch) { run.save('challenge', 'local_challenger_rejected', attempt.attempt); break; }
          const { evidence: mutation } = await runDayjsMatrix(item, repositoryPath, zones, 'challenger', signal, {
            patch, testName: item.challengerTestName,
          });
          if (signal.aborted) break;
          attempt.mutation = mutation;
          if (mutation.verdict === 'killed') {
            const patchSha256 = run.writePatch('challenger.patch', patch);
            state.challenger = { mutation, patchSha256 };
            attempt.patchSha256 = patchSha256;
            run.save('holdout', 'local_witness_verified');
          } else {
            run.save('challenge', 'local_challenger_did_not_kill', attempt.attempt);
          }
          break;
        }
        case 'holdout': {
          if (state.challenger?.mutation.verdict !== 'killed') throw new Error('Verified local witness missing');
          run.readPatch('challenger.patch', state.challenger.patchSha256);
          const holdoutTestName = `local dayjs holdout ${item.candidate.candidateId}`;
          const heldPatch = await withScratch(repositoryPath, dayjsRevision, async cwd =>
            buildDayjsPatch(cwd, plugin.name, plugin.test, item.heldOut[0], holdoutTestName));
          const { evidence: holdout } = await runDayjsMatrix(item, repositoryPath, zones, 'holdout', signal, {
            patch: heldPatch, testName: holdoutTestName,
          });
          if (signal.aborted) break;
          state.heldOut = holdout;
          if (holdout.verdict !== 'killed') defer('Separate local assertion did not reproduce the gap.');
          else run.save('verify', 'local_holdout_verified');
          break;
        }
        case 'verify': {
          if (!state.challenger || state.heldOut?.verdict !== 'killed') throw new Error('Local verified evidence missing');
          const challengerPatch = run.readPatch('challenger.patch', state.challenger.patchSha256);
          const { evidence: replay } = await runDayjsMatrix(item, repositoryPath, zones, 'replay', signal, {
            patch: challengerPatch, testName: item.challengerTestName,
          });
          if (signal.aborted) break;
          state.replay = replay;
          if (replay.verdict !== 'killed') { defer('Local independent replay failed.'); break; }
          state.verifier = await runEngineer({
            ...agent,
            role: 'verifier',
            evidence: {
              localFinding: item.localFinding,
              mutation: item.target.mutation,
              challenger: summarizeMutation(state.challenger.mutation),
              challengerPatch,
              replay: summarizeMutation(state.replay),
              heldOut: summarizeMutation(state.heldOut),
              scope: 'Review local dayjs test strength and evidence. Cloud acceptance is tracked separately.',
            },
          });
          if (signal.aborted) break;
          if (isProviderLimit(state.verifier.failure)) return pause(state.verifier.failure);
          defer(state.verifier.decision === 'accept-tests'
            ? 'Independent agent accepted local test evidence; Cloud acceptance is pending.'
            : state.verifier.reason);
          break;
        }
        default:
          defer('Unsupported investigation stage.');
          break;
      }
    }
    return state;
  } finally {
    run.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string' },
      tools: { type: 'string' },
      'zones-repo': { type: 'string' },
      run: { type: 'string' },
      only: { type: 'string', multiple: true },
      zones: { type: 'string' },
      list: { type: 'boolean' },
      'screen-only': { type: 'boolean' },
      discover: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: node --env-file-if-exists=.env src/dayjs-audit.ts --repo <dayjs clone> --tools <ESLint/SonarJS dir> [--zones-repo <date-fns checkout>] [--zones <N>] [--only <id>] [--list | --screen-only --run <dir> | --discover --run <dir>]');
    return;
  }
  if (!values.repo || !values.tools) throw new Error('Missing --repo or --tools');
  const repoPath = validateDayjsDir(values.repo, 'repository path');
  const toolsPath = validateDayjsDir(values.tools, 'tools path');
  const allPlanned = planDayjs(repoPath, toolsPath);
  const planned = values.only?.length ? allPlanned.filter(i => values.only!.includes(i.candidate.candidateId)) : allPlanned;
  if (!planned.length) throw new Error('No matching dayjs candidates');
  if (values.list) {
    console.log(JSON.stringify({ total: planned.length, byPlugin: planned.reduce<Record<string, number>>((a, x) => { a[x.plugin] = (a[x.plugin] ?? 0) + 1; return a; }, {}) }, null, 2));
    return;
  }
  if (!values.run) throw new Error('Missing --run');
  const cwdBase = realpathSync(process.cwd());
  const directory = resolve(cwdBase, values.run);
  if (!isContained(cwdBase, directory)) throw new Error('Run directory escapes cwd');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const realDir = realpathSync(directory);
  if (!isContained(cwdBase, realDir) || !lstatSync(realDir).isDirectory()) throw new Error('Invalid run directory');

  const ac = new AbortController();
  process.once('SIGINT', () => ac.abort());
  process.once('SIGTERM', () => ac.abort());
  const screened = await screenDayjs(planned, repoPath, ac.signal, realDir);
  const witnessed = screened.filter(i => i.witness.length && i.heldOut.length);
  console.log(`dayjs distinct witnesses: ${witnessed.length} of ${screened.length} planned.`);
  if (values['screen-only']) return;

  const executable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
  if (!executable || !witnessed.length) throw new Error('Missing worker configuration or witnessed candidates');
  const investigator = route('AGENT');
  const worker = route('WORKER');
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'falsegreen-dayjs-'));
  try {
    configureTirionHome(home, worker);
    const zoneCount = Math.max(1, Math.min(378, Number(values.zones ?? 25)));
    const zonesRepo = values['zones-repo'] ? validateDayjsDir(values['zones-repo'], 'zones repo') : undefined;
    const allZones = zonesRepo ? dateFnsZones(zonesRepo) : ['UTC'];
    const selectedZones = ['UTC', ...allZones.filter(z => z !== 'UTC').slice(0, zoneCount - 1)];
    const byId = new Map(witnessed.map(i => [i.candidate.candidateId, i]));
    const state = await runCampaign({
      directory: realDir,
      candidates: witnessed.map(i => i.candidate),
      signal: ac.signal,
      planContext: digest(JSON.stringify({ witnessed: witnessed.map(i => i.candidate.candidateId), zones: selectedZones, investigator: investigator.model, worker: worker.model })),
      resolveTarget: c => byId.get(c.candidateId)?.target,
      runCandidate: async (candidate, runDir) => {
        const item = byId.get(candidate.candidateId);
        if (!item) throw new Error('Unregistered dayjs candidate');
        await runDayjsInvestigation({
          item,
          repositoryPath: repoPath,
          runDir,
          signal: ac.signal,
          agents: { investigator, worker, tirionHome: home, executable },
          zones: selectedZones,
        });
      },
    });
    console.log(`dayjs audit completed ${state.entries.filter(e => e.status === 'done').length} of ${state.entries.length} candidates.`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
