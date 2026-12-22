import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { LocalInvestigationItem } from './local-investigation.ts';
import { digest, runGit } from './workflow-store.ts';

export const dateFnsRevision = 'a9739fb3e5384a810e90d7376446f6d84ecc5029';
export const dateFnsOrigin = 'https://github.com/date-fns/date-fns.git';

// These public helpers perform local-calendar, formatting or offset-sensitive work.
const helpers = [
  'addBusinessDays', 'format', 'formatDistance', 'formatDistanceStrict',
  'intlFormatDistance', 'parse', 'parseISO', 'parseJSON',
] as const;
const extendedHelpers = [
  'differenceInMonths', 'eachDayOfInterval', 'eachHourOfInterval', 'eachMinuteOfInterval',
  'eachWeekOfInterval', 'formatISO', 'formatISO9075', 'formatRFC3339', 'formatRelative',
] as const;
const extendedComplexityThreshold = 5;
const calendarHelpers = [
  'addMonths', 'differenceInBusinessDays', 'eachMonthOfInterval', 'eachQuarterOfInterval',
  'eachYearOfInterval', 'getOverlappingDaysInIntervals', 'intervalToDuration', 'milliseconds', 'set',
] as const;
const coreExtraHelpers = [
  'differenceInDays', 'add', 'getWeekOfMonth', 'areIntervalsOverlapping',
  'max', 'min', 'getISOWeekYear', 'getWeekYear',
] as const;
const coreWave2Helpers = [
  'roundToNearestMinutes', 'roundToNearestHours', 'closestTo', 'closestIndexTo',
  'parseJSON', 'formatDuration', 'compareAsc', 'compareDesc',
  'isWithinInterval', 'isLeapYear', 'isSameMonth', 'getISODay', 'getDaysInYear',
  'differenceInYears', 'differenceInISOWeekYears',
  'setDay', 'setYear', 'endOfWeek', 'startOfWeek', 'lastDayOfWeek', 'nextDay', 'previousDay',
] as const;
export const tokenFiles = [
  { helper: 'parse', source: 'parse/_lib/utils.ts' },
  { helper: 'parse', source: 'parse/_lib/parsers/DateParser.ts' },
  { helper: 'parse', source: 'parse/_lib/parsers/DayOfYearParser.ts' },
  { helper: 'parse', source: 'parse/_lib/parsers/Hour1to12Parser.ts' },
  { helper: 'parse', source: 'parse/_lib/parsers/Hour0To11Parser.ts' },
  { helper: 'format', source: '_lib/format/formatters/index.ts' },
  { helper: 'format', source: '_lib/format/lightFormatters/index.ts' },
] as const;
export const parserFiles = [
  'LocalWeekYearParser.ts', 'YearParser.ts', 'ISODayParser.ts', 'LocalDayParser.ts',
  'StandAloneLocalDayParser.ts', 'DayParser.ts', 'MonthParser.ts', 'StandAloneMonthParser.ts',
  'QuarterParser.ts', 'StandAloneQuarterParser.ts', 'Hour1To24Parser.ts', 'Hour0to23Parser.ts',
  'ISOWeekParser.ts', 'LocalWeekParser.ts', 'MinuteParser.ts', 'SecondParser.ts',
  'AMPMMidnightParser.ts', 'AMPMParser.ts', 'DayPeriodParser.ts', 'EraParser.ts',
  'ExtendedYearParser.ts', 'ISOWeekYearParser.ts', 'ISOTimezoneParser.ts', 'ISOTimezoneWithZParser.ts',
].map(name => ({ helper: 'parse' as const, source: `parse/_lib/parsers/${name}` }));
const findingRules = [
  'sonarjs/cognitive-complexity', 'sonarjs/regex-complexity', 'sonarjs/super-linear-regex',
];
const replacements: Record<string, string> = {
  '===': '!==', '!==': '===', '==': '!=', '!=': '==',
  '<': '<=', '<=': '<', '>': '>=', '>=': '>',
  '&&': '||', '||': '&&', '+': '-', '-': '+', '*': '/', '/': '*', '%': '*',
};

type Ast = { type: string; range: [number, number]; operator?: string; left?: Ast; right?: Ast; [key: string]: unknown };
type Anchor = { before: string; after: string; line: number };
export type DateFnsPack = 'base' | 'extended' | 'variants' | 'month-days' | 'calendar' | 'tokens' | 'core-extra' | 'parsers' | 'core-wave2';

function operators(ast: unknown, includeTightenedLoops: boolean, variants: boolean, calendar = false): Ast[] {
  const hits: Ast[] = [];
  function walk(value: unknown, parent?: Ast) {
    if (typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, parent);
      return;
    }
    const node = value as Ast;
    if (variants && node.type === 'CallExpression') hits.push(node);
    if (calendar && node.type === 'IfStatement') hits.push(node);
    if ((node.type === 'BinaryExpression' || node.type === 'LogicalExpression') &&
        node.operator && Object.hasOwn(replacements, node.operator) &&
        (!['WhileStatement', 'ForStatement', 'DoWhileStatement'].includes(parent?.type ?? '') ||
          (includeTightenedLoops && node.operator === '<='))) hits.push(node);
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'range' && key !== 'loc' && key !== 'parent') walk(child, node.type ? node : parent);
    }
  }
  walk(ast);
  return hits;
}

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

function calendarAnchors(source: string, node: Ast): Anchor[] {
  if (node.type === 'IfStatement') {
    const condition = node.test as Ast;
    const [start, end] = condition.range;
    const before = source.slice(start, end);
    // Falsy component setters can silently discard zero, and duration fields
    // may be omitted when nonpositive values should be preserved.
    if (/^(years|months|days|hours|minutes|seconds)$/.test(before)) {
      const statement = source.slice(...node.range);
      if (source.indexOf(statement) === source.lastIndexOf(statement)) return [{
        before: statement, after: statement.replace('if (' + before + ')', 'if (' + before + ' > 0)'),
        line: source.slice(0, node.range[0]).split('\n').length,
      }];
    }
    if (source.indexOf(before) !== start || source.lastIndexOf(before) !== start) return [];
    const after = before.match(/^values\.\w+ != null$/) ? before.replace(' != null', '') : undefined;
    return after ? [{ before, after, line: source.slice(0, start).split('\n').length }] : [];
  }
  const before = source.slice(...node.range);
  // A changed step or direction can create a runaway iteration. Keep the
  // interval loops' progression and differenceInBusinessDays movingDate intact.
  if (/\bstep\b|diff\s*[<\/>]|weeks?\s*\*\s*7/.test(before)) return [];
  const primary = uniqueAnchor(source, node);
  const variants = semanticAnchors(source, node);
  if (node.type === 'CallExpression' &&
      /^(?:_date|endOfDesiredMonth)\.set(?:FullYear|Month|Date|Hours|Minutes|Seconds|Milliseconds)\(/.test(before) &&
      source.indexOf(before) === source.lastIndexOf(before)) {
    variants.push({
      before, after: before.replace(/\.set(\w+)\(/, '.setUTC$1('),
      line: source.slice(0, node.range[0]).split('\n').length,
    });
  }
  return primary ? [primary, ...variants] : variants;
}

function uniqueAnchor(source: string, node: Ast): Anchor | undefined {
  if (!node.left || !node.right || !node.operator) return;
  const concatenatesText = (part: Ast): boolean => typeof part.value === 'string' ||
    part.type === 'TemplateLiteral' ||
    (part.type === 'BinaryExpression' && part.operator === '+' &&
      (!!part.left && concatenatesText(part.left) || !!part.right && concatenatesText(part.right)));
  if (node.operator === '+' && (concatenatesText(node.left) || concatenatesText(node.right))) return;
  const [start, end] = node.range;
  if (source.slice(node.left.range[1], node.right.range[0]).trim() !== node.operator) return;
  const operatorStart = source.indexOf(node.operator, node.left.range[1]);
  if (operatorStart < 0 || operatorStart + node.operator.length > node.right.range[0]) return;
  const before = source.slice(start, end);
  // The zero-day path never uses this sign; the boundary mutant is equivalent.
  if (before === 'amount < 0' || before === 'step < 0' || before.endsWith(' + step')) return;
  if (!before || source.indexOf(before) !== start || source.indexOf(before, start + 1) !== -1) return;
  const relative = operatorStart - start;
  const after = before.slice(0, relative) + replacements[node.operator] + before.slice(relative + node.operator.length);
  return { before, after, line: source.slice(0, start).split('\n').length };
}

function semanticAnchors(source: string, node: Ast): Anchor[] {
  const [start, end] = node.range;
  const before = source.slice(start, end);
  if (!before || source.indexOf(before) !== start || source.indexOf(before, start + 1) !== -1) return [];
  const changes: string[] = [];
  const rounding = before.match(/^Math\.(floor|ceil|round|trunc)\(/);
  if (node.type === 'CallExpression' && rounding) {
    for (const method of ['floor', 'ceil', 'round', 'trunc']) {
      if (method !== rounding[1]) changes.push(before.replace(rounding[0], 'Math.' + method + '('));
    }
  }
  if (node.type === 'CallExpression' && /\.(?:get(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds))\(\)$/.test(before)) {
    changes.push(before.replace(/\.get(\w+)\(\)$/, '.getUTC$1()'));
  }
  if (node.right && node.operator && ['<', '<=', '>', '>=', '===', '!=='].includes(node.operator)) {
    const boundary = source.slice(...node.right.range);
    const numeric = /^\d+$/.test(boundary);
    if (numeric || /^(?:minutes|seconds|milliseconds)In\w+$/.test(boundary)) {
      const lead = source.slice(start, node.right.range[0]);
      if (!/^(?:step|amount|result|offset|tzOffset)$/.test(source.slice(...node.left!.range))) {
        for (const delta of [-1, 1]) {
          if (numeric) changes.push(lead + (Number(boundary) + delta));
          else changes.push(lead + '(' + boundary + (delta === 1 ? ' + 1)' : ' - 1)'));
        }
      }
    }
  }
  const line = source.slice(0, start).split('\n').length;
  return changes.map(after => ({ before, after, line }));
}

function monthDayAnchors(source: string): Anchor[] {
  const table = source.match(/const daysInMonths = (\[[\d, null]+\]);/);
  if (!table || table.index === undefined || table[1].split(',').length !== 12 || source.indexOf(table[1]) !== source.lastIndexOf(table[1])) {
    throw new Error('Pinned Gregorian month table missing');
  }
  const before = table[1];
  const line = source.slice(0, table.index).split('\n').length;
  return [...before.matchAll(/\b(?:30|31)\b/g)].flatMap(match => [-1, 1].map(delta => ({
    before,
    after: before.slice(0, match.index) + (Number(match[0]) + delta) + before.slice(match.index + match[0].length),
    line,
  })));
}

// Expected values are anchored in the documented ISO date and offset contract.
// They exercise separate input values and are only used if the exact mutation survives.
function contract(helper: string, before: string, after: string) {
  if (helper !== 'parseISO') return { witness: [], heldOut: [] };
  const make = (text: string, expected: string) =>
    `expect(+parseISO(${JSON.stringify(text)})).toBe(Date.parse(${JSON.stringify(expected)}));`;
  const invalid = (text: string) => `expect(Number.isNaN(+parseISO(${JSON.stringify(text)}))).toBe(true);`;
  if (before === 'minutes <= 59' && after === 'minutes < 59') {
    return { witness: [make('2024-02-29T12:00:00+03:59', '2024-02-29T08:01:00.000Z')],
      heldOut: [make('2025-08-01T12:00:00-04:59', '2025-08-01T16:59:00.000Z')] };
  }
  if (before === 'hours < 25' && after === 'hours <= 25') {
    return { witness: [invalid('2024-02-29T25:00:00Z')], heldOut: [invalid('2025-08-01T25:30:00Z')] };
  }
  if (before === 'seconds < 60' && after === 'seconds <= 60') {
    return { witness: [invalid('2024-02-29T12:00:60Z')], heldOut: [invalid('2025-08-01T23:59:60Z')] };
  }
  return { witness: [], heldOut: [] };
}

export function dateFnsZones(repositoryPath: string): string[] {
  const source = runGit(repositoryPath, ['show', dateFnsRevision + ':pkgs/dev/src/test/tz.ts']);
  const zones = [];
  for (const name of ['ianaTimeZones', 'offsetTimeZones']) {
    const section = source.match(new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];'))?.[1];
    if (!section) throw new Error('Pinned timezone matrix missing');
    for (const match of section.matchAll(/"([^"]+)"/g)) {
      if (!/^[a-zA-Z0-9_+:/-]+$/.test(match[1])) throw new Error('Invalid timezone');
      zones.push(match[1]);
    }
  }
  if (zones.length !== 378 || new Set(zones).size !== zones.length) throw new Error('Timezone matrix identity mismatch');
  return zones;
}

export function planDateFns(repositoryPath: string, tools: string, pnpm: string, pack: DateFnsPack = 'base'): LocalInvestigationItem[] {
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
  const selected: LocalInvestigationItem[] = [];
  const variants = pack === 'variants';
  const calendar = pack === 'calendar';
  const tokens = pack === 'tokens';
  const parsers = pack === 'parsers';
  const coreExtra = pack === 'core-extra';
  const coreWave2 = pack === 'core-wave2';
  const scope = pack === 'month-days' ? ['parseISO'] : variants ? [...helpers, ...extendedHelpers] :
    pack === 'extended' ? extendedHelpers : calendar ? calendarHelpers : coreExtra ? coreExtraHelpers : coreWave2 ? coreWave2Helpers : helpers;
  const files = tokens ? tokenFiles : parsers ? parserFiles : scope.map(helper => ({ helper, source: helper + '/index.ts' }));
  for (const { helper, source: sourcePath } of files) {
    const threshold = coreExtra ? 1 : (parsers || coreWave2) ? 0 : (calendar || tokens) ?
      (sourcePath === 'parse/_lib/parsers/Hour0To11Parser.ts' ? 2 :
        ['addMonths/index.ts', 'getOverlappingDaysInIntervals/index.ts', 'parse/_lib/parsers/DateParser.ts',
          'parse/_lib/parsers/DayOfYearParser.ts', 'parse/_lib/parsers/Hour1to12Parser.ts',
          '_lib/format/lightFormatters/index.ts'].includes(sourcePath) ? 3 : extendedComplexityThreshold) :
      (extendedHelpers as readonly string[]).includes(helper) ? extendedComplexityThreshold : undefined;
    const path = `pkgs/core/src/${sourcePath}`;
    const testPath = `pkgs/core/src/${helper}/test.ts`;
    const source = runGit(repositoryPath, ['show', dateFnsRevision + ':' + path]);
    const content = source;
    runGit(repositoryPath, ['show', dateFnsRevision + ':' + testPath]);
    const messages = linter.verify(content, [{
      files: ['**/*.ts'], languageOptions: { parser, ecmaVersion: 2022, sourceType: 'module' },
      plugins: { sonarjs }, rules: {
        ...Object.fromEntries(findingRules.map(rule => [rule, 'error'])),
        'sonarjs/cognitive-complexity': threshold === undefined ? 'error' : ['error', threshold],
      },
    }], { filename: path });
    const finding = messages.find((message: { ruleId: string }) => message.ruleId === 'sonarjs/cognitive-complexity') ??
      messages.find((message: { ruleId: string }) => findingRules.includes(message.ruleId));
    if (!finding) throw new Error('Expected date-fns SonarJS finding absent');
    const ast = parser.parse(content, { range: true });
    const ranges = (tokens || parsers) ? findingRanges(ast, content,
      messages.filter((message: { ruleId: string }) => message.ruleId === 'sonarjs/cognitive-complexity')
        .map((message: { line: number }) => message.line)) : [];
    const anchors = pack === 'month-days' ? monthDayAnchors(content) :
      operators(ast, threshold !== undefined, variants || calendar || tokens || coreExtra || parsers || coreWave2, calendar)
      .filter(node => !(tokens || parsers) || ranges.some(({ range: [start, end] }) => node.range[0] >= start && node.range[1] <= end))
      .flatMap(node => calendar ? calendarAnchors(content, node) : (tokens || coreExtra || parsers || coreWave2) ?
        [uniqueAnchor(content, node), ...semanticAnchors(content, node)] :
        variants ? semanticAnchors(content, node) : [uniqueAnchor(content, node)])
      .filter((anchor): anchor is Anchor => anchor !== undefined);
    for (const anchor of anchors) {
      const offset = content.indexOf(anchor.before);
      const matchingLine = (tokens || parsers) ? ranges.find(({ range: [start, end] }) =>
        offset >= start && offset + anchor.before.length <= end)?.line : undefined;
      const candidateId = helper.toLowerCase() + '-' + anchor.line + '-' +
        digest(((tokens || parsers) ? path + '\0' : '') + anchor.before + '\0' + anchor.after).slice(0, 10);
      const target = {
        id: 'date-fns', repository: dateFnsOrigin, revision: dateFnsRevision,
        install: [pnpm, 'install', '--frozen-lockfile', '--ignore-scripts', '--offline'],
        tests: [{ name: 'vitest-utc', command: ['/usr/bin/env', '-C', 'pkgs/core', 'TZ=UTC',
          process.execPath, 'node_modules/vitest/vitest.mjs', 'run', '--project', 'main'], runner: 'vitest' as const }],
        testPaths: [testPath],
        mutation: { path, sourceSha256: digest(content), ...anchor },
      };
      selected.push({
        candidate: { targetId: target.id, revision: target.revision, candidateId },
        target, localFinding: {
          engine: 'SonarJS ESLint', version, ruleId: finding.ruleId, path, line: matchingLine ?? finding.line,
          ...(threshold === undefined ? {} : { complexityThreshold: threshold }),
        },
        ...contract(helper, anchor.before, anchor.after), testFunction: 'it',
        oracle: { publicHelper: helper, scope: 'Pinned helper and its private implementation' },
      });
    }
  }
  if (!selected.length) throw new Error('No date-fns mutation sites');
  return selected;
}
