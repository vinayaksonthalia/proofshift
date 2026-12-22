import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { dateFnsOrigin, dateFnsRevision } from './datefns-plan.ts';
import type { LocalInvestigationItem } from './local-investigation.ts';
import { digest, runGit } from './workflow-store.ts';

export type DateFnsTzTarget = 'tzOffset' | 'tzScan' | 'dateMini';

export const dateFnsTzFiles: readonly {
  target: DateFnsTzTarget;
  helper: string;
  source: string;
  test: string;
  complexityThreshold: number;
}[] = [
  { target: 'tzOffset', helper: 'tzOffset', source: 'pkgs/tz/src/tzOffset/index.ts', test: 'pkgs/tz/src/tzOffset/tests.ts', complexityThreshold: 5 },
  { target: 'tzScan', helper: 'tzScan', source: 'pkgs/tz/src/tzScan/index.ts', test: 'pkgs/tz/src/tzScan/tests.ts', complexityThreshold: 15 },
  { target: 'dateMini', helper: 'TZDateMini', source: 'pkgs/tz/src/date/mini.js', test: 'pkgs/tz/src/date/tests.ts', complexityThreshold: 5 },
];

const findingRules = [
  'sonarjs/cognitive-complexity',
  'sonarjs/regex-complexity',
  'sonarjs/super-linear-regex',
];

const replacements: Record<string, string> = {
  '===': '!==', '!==': '===', '==': '!=', '!=': '==',
  '<': '<=', '<=': '<', '>': '>=', '>=': '>',
  '&&': '||', '||': '&&', '+': '-', '-': '+', '*': '/', '/': '*', '%': '*',
};

type Ast = { type: string; range: [number, number]; operator?: string; left?: Ast; right?: Ast; [key: string]: unknown };
type Anchor = { before: string; after: string; line: number };

function findingRanges(ast: unknown, source: string, lines: number[]): { range: [number, number]; line: number }[] {
  const functions: [number, number][] = [];
  function walk(value: unknown) {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as Ast;
    if (node.range && ['FunctionExpression', 'FunctionDeclaration', 'ArrowFunctionExpression', 'MethodDefinition'].includes(node.type)) {
      functions.push(node.range);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'parent' && key !== 'range' && key !== 'loc') walk(child);
    }
  }
  walk(ast);
  const offsets = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') offsets.push(i + 1);
  return lines.flatMap(line => {
    const start = offsets[line - 1], end = offsets[line] ?? source.length;
    const range = functions.filter(range => range[0] < end && range[1] > start)
      .sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]))[0];
    return range ? [{ range, line }] : [];
  });
}

function collectAnchors(ast: unknown, source: string, ranges: { range: [number, number]; line: number }[]): Anchor[] {
  const seen = new Set<string>();
  const out: Anchor[] = [];
  const push = (before: string, after: string, start: number) => {
    if (!before || before === after) return;
    if (source.indexOf(before) !== start || source.indexOf(before, start + 1) !== -1) return;
    const key = before + '\0' + after;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ before, after, line: source.slice(0, start).split('\n').length });
  };

  function walk(value: unknown, parent?: Ast) {
    if (Array.isArray(value)) { value.forEach(child => walk(child, parent)); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as Ast;
    if (node.range && ranges.some(({ range: [s, e] }) => node.range[0] >= s && node.range[1] <= e)) {
      const [start, end] = node.range;
      const before = source.slice(start, end);
      if ((node.type === 'BinaryExpression' || node.type === 'LogicalExpression') &&
          node.operator && Object.hasOwn(replacements, node.operator) &&
          node.left && node.right &&
          !['WhileStatement', 'ForStatement', 'DoWhileStatement'].includes(parent?.type ?? '') &&
          source.slice(node.left.range[1], node.right.range[0]).trim() === node.operator) {
        const opStart = source.indexOf(node.operator, node.left.range[1]);
        if (opStart >= 0 && opStart + node.operator.length <= node.right.range[0]) {
          const rel = opStart - start;
          push(before, before.slice(0, rel) + replacements[node.operator] + before.slice(rel + node.operator.length), start);
        }
      }
      if (node.type === 'CallExpression') {
        const rounding = before.match(/^Math\.(floor|ceil|round|trunc)\(/);
        if (rounding) {
          for (const method of ['floor', 'ceil', 'round', 'trunc']) {
            if (method !== rounding[1]) push(before, before.replace(rounding[0], 'Math.' + method + '('), start);
          }
        }
        if (/\.get(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)\(\)$/.test(before)) {
          push(before, before.replace(/\.get(\w+)\(\)$/, '.getUTC$1()'), start);
        }
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'range' && key !== 'loc' && key !== 'parent') walk(child, node.type ? node : parent);
    }
  }
  walk(ast);
  return out;
}

/**
 * Independent contract assertions for `@date-fns/tz` public APIs.
 * Expected values are derived directly from IANA/POSIX offset definitions,
 * never by calling `date-fns` or `@date-fns/tz`.
 */
export function tzContractAssertions(target: DateFnsTzTarget): string[] {
  const assertions: string[] = [];
  const add = (expr: string, expected: unknown) => {
    assertions.push(`expect(${expr}).toBe(${JSON.stringify(expected)});`);
  };
  if (target === 'tzOffset') {
    for (const [zone, iso, offset] of [
      ['UTC', '2024-06-15T12:00:00Z', 0],
      ['America/New_York', '2024-01-15T12:00:00Z', -300],
      ['America/New_York', '2024-07-15T12:00:00Z', -240],
      ['America/St_Johns', '2024-01-15T12:00:00Z', -210],
      ['America/St_Johns', '2024-07-15T12:00:00Z', -150],
      ['Asia/Kolkata', '2024-06-15T12:00:00Z', 330],
      ['Asia/Kathmandu', '2024-06-15T12:00:00Z', 345],
      ['Pacific/Chatham', '2024-01-15T12:00:00Z', 825],
      ['Pacific/Chatham', '2024-07-15T12:00:00Z', 765],
      ['Australia/Lord_Howe', '2024-01-15T12:00:00Z', 660],
      ['Australia/Lord_Howe', '2024-07-15T12:00:00Z', 630],
      ['+05:30', '2024-06-15T12:00:00Z', 330],
      ['+05:45', '2024-06-15T12:00:00Z', 345],
      ['-03:30', '2024-06-15T12:00:00Z', -210],
      ['-04:30', '2024-06-15T12:00:00Z', -270],
      // Historical local mean time (LMT) with positive seconds precision.
      ['Asia/Shanghai', '1900-01-01T00:00:00Z', 485 + 43 / 60],
      ['Europe/Paris', '1900-01-01T00:00:00Z', 9 + 21 / 60],
      ['Asia/Tokyo', '1880-01-01T00:00:00Z', 558 + 59 / 60],
      ['Asia/Manila', '1890-01-01T00:00:00Z', 483 + 52 / 60],
    ] as const) {
      add(`tzOffset(${JSON.stringify(zone)}, new Date(${JSON.stringify(iso)}))`, offset);
    }
  }
  if (target === 'tzScan') {
    for (const [zone, start, end, expectedIso, change, offset] of [
      ['Europe/London', '2024-01-01T00:00:00Z', '2024-06-01T00:00:00Z', '2024-03-31T01:00:00.000Z', 60, 60],
      ['Europe/London', '2024-06-01T00:00:00Z', '2024-12-31T00:00:00Z', '2024-10-27T01:00:00.000Z', -60, 0],
      ['Australia/Lord_Howe', '2024-01-01T00:00:00Z', '2024-06-01T00:00:00Z', '2024-04-06T15:00:00.000Z', -30, 630],
      ['Australia/Lord_Howe', '2024-06-01T00:00:00Z', '2024-12-31T00:00:00Z', '2024-10-05T15:30:00.000Z', 30, 660],
      ['Pacific/Chatham', '2024-01-01T00:00:00Z', '2024-06-01T00:00:00Z', '2024-04-06T14:00:00.000Z', -60, 765],
      ['Pacific/Chatham', '2024-06-01T00:00:00Z', '2024-12-31T00:00:00Z', '2024-09-28T14:00:00.000Z', 60, 825],
    ] as const) {
      add(
        `tzScan(${JSON.stringify(zone)}, { start: new Date(${JSON.stringify(start)}), end: new Date(${JSON.stringify(end)}) })[0]?.date.toISOString()`,
        expectedIso,
      );
      add(
        `tzScan(${JSON.stringify(zone)}, { start: new Date(${JSON.stringify(start)}), end: new Date(${JSON.stringify(end)}) })[0]?.change`,
        change,
      );
      add(
        `tzScan(${JSON.stringify(zone)}, { start: new Date(${JSON.stringify(start)}), end: new Date(${JSON.stringify(end)}) })[0]?.offset`,
        offset,
      );
    }
  }
  if (target === 'dateMini') {
    // 1. Instant + zone wall-clock & offset checks (including DST spring-forward/fall-back & fractional offsets).
    for (const [iso, zone, hours, minutes, offsetMinutes] of [
      ['2024-03-10T06:30:00.000Z', 'America/New_York', 1, 30, 300],
      ['2024-03-10T07:30:00.000Z', 'America/New_York', 3, 30, 240],
      ['2024-11-03T05:30:00.000Z', 'America/New_York', 1, 30, 240],
      ['2024-11-03T06:30:00.000Z', 'America/New_York', 1, 30, 300],
      ['2024-06-15T12:00:00.000Z', 'Asia/Kathmandu', 17, 45, -345],
      ['2024-06-15T12:00:00.000Z', 'America/St_Johns', 9, 30, 150],
      ['2024-04-06T14:30:00.000Z', 'Australia/Lord_Howe', 1, 30, -660],
      ['2024-04-06T15:30:00.000Z', 'Australia/Lord_Howe', 2, 0, -630],
      ['2024-10-05T15:00:00.000Z', 'Australia/Lord_Howe', 1, 30, -630],
      ['2024-10-05T16:00:00.000Z', 'Australia/Lord_Howe', 3, 0, -660],
      ['2024-04-06T13:30:00.000Z', 'Pacific/Chatham', 3, 15, -825],
      ['2024-04-06T14:30:00.000Z', 'Pacific/Chatham', 3, 15, -765],
      ['2024-03-31T00:30:00.000Z', 'Europe/London', 0, 30, 0],
      ['2024-03-31T01:30:00.000Z', 'Europe/London', 2, 30, -60],
      ['2024-10-27T00:30:00.000Z', 'Europe/London', 1, 30, -60],
      ['2024-10-27T01:30:00.000Z', 'Europe/London', 1, 30, 0],
      // Historical LMT with seconds precision (positive & negative).
      ['1900-01-01T00:00:00.000Z', 'Asia/Shanghai', 8, 5, -485.71666666666664],
      ['1900-01-01T00:00:00.000Z', 'Europe/Paris', 0, 9, -9.35],
      ['1880-01-01T00:00:00.000Z', 'America/New_York', 19, 3, 296.03333333333336],
      ['1900-01-01T00:00:00.000Z', 'America/Lima', 18, 51, 308.6],
      ['1900-01-01T00:00:00.000Z', 'Europe/Dublin', 23, 34, 25.35],
    ] as const) {
      add(`new TZDateMini(${JSON.stringify(iso)}, ${JSON.stringify(zone)}).getHours()`, hours);
      add(`new TZDateMini(${JSON.stringify(iso)}, ${JSON.stringify(zone)}).getMinutes()`, minutes);
      add(`new TZDateMini(${JSON.stringify(iso)}, ${JSON.stringify(zone)}).getTimezoneOffset()`, offsetMinutes);
    }
    // 2. Multi-argument wall-clock constructors across DST gaps, overlaps & fractional zones.
    for (const [args, zone, expectedIso, expectedHour] of [
      [[2024, 2, 10, 1, 30], 'America/New_York', '2024-03-10T06:30:00.000Z', 1],
      [[2024, 2, 10, 2, 30], 'America/New_York', '2024-03-10T07:30:00.000Z', 3],
      [[2024, 2, 10, 3, 30], 'America/New_York', '2024-03-10T07:30:00.000Z', 3],
      [[2024, 10, 3, 1, 30], 'America/New_York', '2024-11-03T05:30:00.000Z', 1],
      [[2024, 10, 3, 2, 30], 'America/New_York', '2024-11-03T07:30:00.000Z', 2],
      [[2024, 2, 31, 0, 30], 'Europe/London', '2024-03-31T00:30:00.000Z', 0],
      [[2024, 2, 31, 1, 30], 'Europe/London', '2024-03-31T01:30:00.000Z', 2],
      [[2024, 9, 27, 1, 30], 'Europe/London', '2024-10-27T00:30:00.000Z', 1],
      [[2024, 3, 7, 1, 30], 'Australia/Lord_Howe', '2024-04-06T14:30:00.000Z', 1],
      [[2024, 9, 6, 2, 15], 'Australia/Lord_Howe', '2024-10-05T15:45:00.000Z', 3],
      [[2024, 5, 15, 17, 45], 'Asia/Kathmandu', '2024-06-15T12:00:00.000Z', 17],
      [[2024, 5, 15, 9, 30], 'America/St_Johns', '2024-06-15T12:00:00.000Z', 9],
      [[2024, 5, 15, 17, 30], 'Asia/Kolkata', '2024-06-15T12:00:00.000Z', 17],
      [[1900, 0, 1, 8, 5, 43], 'Asia/Shanghai', '1900-01-01T00:00:00.000Z', 8],
      [[1879, 11, 31, 19, 3, 58], 'America/New_York', '1880-01-01T00:00:00.000Z', 19],
      [[1899, 11, 31, 18, 51, 24], 'America/Lima', '1900-01-01T00:00:00.000Z', 18],
      [[1899, 11, 31, 23, 34, 39], 'Europe/Dublin', '1900-01-01T00:00:00.000Z', 23],
    ] as const) {
      add(`new TZDateMini(${args.join(', ')}, ${JSON.stringify(zone)}).toISOString()`, expectedIso);
      add(`new TZDateMini(${args.join(', ')}, ${JSON.stringify(zone)}).getHours()`, expectedHour);
    }
    // 3. Single-component setter crossing DST boundaries & fractional offsets.
    for (const [iso, zone, setter, val, expectedIso] of [
      ['2024-03-10T05:30:00.000Z', 'America/New_York', 'setHours', 3, '2024-03-10T07:00:00.000Z'],
      ['2024-11-03T04:30:00.000Z', 'America/New_York', 'setHours', 2, '2024-11-03T07:00:00.000Z'],
      ['2024-03-09T06:30:00.000Z', 'America/New_York', 'setDate', 10, '2024-03-10T06:30:00.000Z'],
      ['2024-03-10T08:30:00.000Z', 'America/New_York', 'setDate', 9, '2024-03-09T09:30:00.000Z'],
      ['2024-01-15T12:00:00.000Z', 'America/New_York', 'setMonth', 6, '2024-07-15T11:00:00.000Z'],
      ['2024-07-15T11:00:00.000Z', 'America/New_York', 'setMonth', 0, '2024-01-15T12:00:00.000Z'],
      ['2024-06-15T12:00:00.000Z', 'Asia/Kathmandu', 'setHours', 12, '2024-06-15T06:15:00.000Z'],
      ['2024-03-31T00:30:00.000Z', 'Europe/London', 'setHours', 2, '2024-03-31T01:00:00.000Z'],
    ] as const) {
      add(`(() => { const d = new TZDateMini(${JSON.stringify(iso)}, ${JSON.stringify(zone)}); d.${setter}(${val}); return d.toISOString(); })()`, expectedIso);
    }
  }
  return [...new Set(assertions)];
}

export function planDateFnsTz(
  repositoryPath: string,
  tools: string,
  pnpm: string,
  excludeIds: ReadonlySet<string> = new Set(),
): LocalInvestigationItem[] {
  if (runGit(repositoryPath, ['remote', 'get-url', 'origin']).trim() !== dateFnsOrigin) {
    throw new Error('Unexpected date-fns repository origin');
  }
  if (!pnpm.startsWith('/')) throw new Error('Specify an absolute pnpm executable');
  const require = createRequire(join(realpathSync(tools), 'package.json'));
  const parser = require('@typescript-eslint/parser');
  const { Linter } = require('eslint');
  const sonarjs = require('eslint-plugin-sonarjs');
  const { version } = require('eslint-plugin-sonarjs/package.json');
  const linter = new Linter();

  const items: LocalInvestigationItem[] = [];
  for (const spec of dateFnsTzFiles) {
    const content = runGit(repositoryPath, ['show', dateFnsRevision + ':' + spec.source]);
    runGit(repositoryPath, ['show', dateFnsRevision + ':' + spec.test]);
    const messages = linter.verify(content, [{
      files: ['**/*.ts', '**/*.js'],
      languageOptions: { parser, ecmaVersion: 2022, sourceType: 'module' },
      plugins: { sonarjs },
      rules: {
        ...Object.fromEntries(findingRules.map(rule => [rule, 'error'])),
        'sonarjs/cognitive-complexity': ['error', spec.complexityThreshold],
      },
    }], { filename: spec.source });
    const ccMessages = messages.filter((message: { ruleId: string }) => message.ruleId === 'sonarjs/cognitive-complexity');
    const finding = ccMessages[0] ?? messages.find((message: { ruleId: string }) => findingRules.includes(message.ruleId));
    if (!finding) throw new Error('Expected @date-fns/tz SonarJS finding absent for ' + spec.source);
    const ast = parser.parse(content, { range: true });
    const ranges = spec.target === 'tzOffset'
      ? [{ range: [0, content.length] as [number, number], line: finding.line }]
      : findingRanges(ast, content, ccMessages.map((message: { line: number }) => message.line));
    const anchors = collectAnchors(ast, content, ranges);
    for (const anchor of anchors) {
      const candidateId = spec.helper.toLowerCase() + '-' + anchor.line + '-' +
        digest(spec.source + '\0' + anchor.before + '\0' + anchor.after).slice(0, 10);
      if (excludeIds.has(candidateId)) continue;
      const target = {
        id: 'date-fns-tz',
        repository: dateFnsOrigin,
        revision: dateFnsRevision,
        install: [pnpm, 'install', '--frozen-lockfile', '--ignore-scripts', '--offline'],
        tests: [{
          name: 'vitest-tz-utc',
          command: ['/usr/bin/env', '-C', 'pkgs/tz', 'TZ=UTC',
            process.execPath, 'node_modules/vitest/vitest.mjs', 'run',
            spec.test.replace(/^pkgs\/tz\//, '')],
          runner: 'vitest' as const,
        }],
        testPaths: [spec.test],
        mutation: { path: spec.source, sourceSha256: digest(content), ...anchor },
      };
      items.push({
        candidate: { targetId: target.id, revision: target.revision, candidateId },
        target,
        localFinding: {
          engine: 'SonarJS ESLint',
          version,
          ruleId: finding.ruleId,
          path: spec.source,
          line: finding.line,
          complexityThreshold: spec.complexityThreshold,
        },
        witness: [],
        heldOut: [],
        testFunction: 'it',
        oracle: { publicHelper: spec.helper, scope: '@date-fns/tz package' },
      });
    }
  }
  if (!items.length) throw new Error('No @date-fns/tz mutation sites');
  return items;
}
