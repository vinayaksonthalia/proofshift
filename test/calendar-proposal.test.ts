import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { calendarProposal, evaluateCalendarProposal } from '../src/calendar-proposal.ts';
import { buildDateChallengerPrompt, dateChallengerContext } from '../src/workflow-date.ts';

test('calendar worker handoff excludes curated and held-out assertions', () => {
  const context = {
    path: 'tests/parse.spec.ts',
    apis: ['parse'] as const,
    localeLookup: false,
    dateFns: undefined,
    mutation: { path: 'src/parser.ts', line: 20, before: 'Math.trunc(value)', after: 'Math.ceil(value)' },
    source: 'function offset(value) { return Math.trunc(value); }',
    contract: 'Offsets can include minutes',
    tests: "import { parse } from './index.ts';",
    witness: ['curated input and expectation'],
    heldOut: ['held-out input and expectation'],
  };
  const prompt = buildDateChallengerPrompt({ ...context, apis: [...context.apis] }, { rule: 'S7767' });
  for (const fragment of ['S7767', 'Math.ceil', context.source, context.tests, context.contract]) assert.ok(prompt.includes(fragment));
  for (const fragment of [...context.witness, ...context.heldOut]) assert.ok(!prompt.includes(fragment));
});

test('renders a fresh date-fns numeric expectation and rejects the held-out input', () => {
  const spec = { apis: ['parseISO'] as const, dateFns: { utcDate: false, tzDate: false, tz: false }, heldOut: ['expect(parseISO("2023-02-01T12:00:00+02:35").getTime()).toBe(1675243500000);'] };
  const proposal = { api: 'parseISO', args: ['2024-02-29T06:00:00+02:35'], result: 'epoch', expected: 1709177100000 };
  assert.deepEqual(calendarProposal(JSON.stringify(proposal), spec), {
    statements: ['expect(parseISO("2024-02-29T06:00:00+02:35").getTime()).toBe(1709177100000);'], async: false,
  });
  assert.equal(calendarProposal(JSON.stringify({ ...proposal, args: ['2023-02-01T12:00:00+02:35'] }), spec), undefined);
  assert.equal(calendarProposal(JSON.stringify({ ...proposal, api: 'process.exit' }), spec), undefined);
  assert.equal(calendarProposal(JSON.stringify({ ...proposal, result: 'constructor' }), spec), undefined);
  assert.equal(calendarProposal(JSON.stringify({ ...proposal, args: [...proposal.args, {}, {}] }), spec), undefined);
});

test('keeps user-selected strings literal even in generated callback bodies', () => {
  const code = '"); process.exit(1); //';
  const expected = 'expect(preparse("ab5", "[ab]D", { numeral: { encode: text => text, decode: text => text.replaceAll("a", ' +
    JSON.stringify(code) + ') } }).D).toBe(5);';
  const result = calendarProposal(JSON.stringify({
    api: 'preparse', args: ['ab5', '[ab]D', { replaceFrom: 'a', replaceWith: code }], result: 'day', expected: 5,
  }), { apis: ['preparse'], heldOut: [] });
  assert.deepEqual(result, { statements: [expected], async: false });
});

test('expresses date-fns distance and business-day calls with pinned timezone constructors', () => {
  const support = { utcDate: true, tzDate: true, tz: true };
  const distance = {
    api: 'formatDistance',
    args: [
      { instant: '2024-03-10T16:00Z', zone: 'America/New_York' },
      { instant: '2024-03-09T17:00Z', zone: 'America/New_York' },
    ],
    result: 'value',
    expected: '1 day',
  };
  const proposal = JSON.stringify(distance);
  const spec = { apis: ['formatDistance'] as const, heldOut: [], dateFns: support };
  assert.deepEqual(calendarProposal(proposal, spec), {
    statements: ['expect(formatDistance(new TZDate(1710086400000, "America/New_York"), new TZDate(1710003600000, "America/New_York"))).toBe("1 day");'],
    async: false,
  });
  assert.equal(calendarProposal(proposal, { ...spec, dateFns: { ...support, tzDate: false } }), undefined);
  const business = calendarProposal(JSON.stringify({
    api: 'addBusinessDays',
    args: [{ instant: '2024-04-12T12:00Z', zone: 'UTC' }, 1],
    result: 'iso',
    expected: '2024-04-15T12:00:00.000Z',
  }), { apis: ['addBusinessDays'], heldOut: [], dateFns: support });
  assert.deepEqual(business, {
    statements: ['expect(addBusinessDays(new UTCDate(1712923200000), 1).toISOString()).toBe("2024-04-15T12:00:00.000Z");'],
    async: false,
  });
});

test('renders typed calendar intervals, components and duration projections', () => {
  const dateFns = { utcDate: true, tzDate: true, tz: true };
  const args = [{ start: { instant: 1000, zone: 'UTC' }, end: { instant: 2000, zone: 'UTC' } }];
  const proposal = { api: 'intervalToDuration', args, result: 'seconds', expected: 1 };
  const spec = { apis: ['intervalToDuration'] as const, heldOut: [], dateFns };
  assert.deepEqual(calendarProposal(JSON.stringify(proposal), spec)?.statements,
    ['expect(intervalToDuration({ start: new UTCDate(1000), end: new UTCDate(2000) }).seconds ?? 0).toBe(1);']);
  assert.equal(calendarProposal(JSON.stringify({ ...proposal, result: 'constructor' }), spec), undefined);
  assert.equal(calendarProposal(JSON.stringify(proposal), { ...spec, heldOut: ['new UTCDate(2000), new UTCDate(1000)'] }), undefined);
  const month = { api: 'eachMonthOfInterval', args, result: 'epochs', expected: '0' };
  assert.deepEqual(calendarProposal(JSON.stringify(month), { ...spec, apis: ['eachMonthOfInterval'] })?.statements,
    ['expect(eachMonthOfInterval({ start: new UTCDate(1000), end: new UTCDate(2000) }).map(Number).join(\',\')).toBe("0");']);
  const setProposal = { api: 'set', args: [{ instant: 1000, zone: 'UTC' }, { hours: 0 }], result: 'epoch', expected: 1000 };
  assert.deepEqual(calendarProposal(JSON.stringify(setProposal), { ...spec, apis: ['set'] })?.statements,
    ['expect(set(new UTCDate(1000), {"hours":0}).getTime()).toBe(1000);']);
  assert.equal(calendarProposal(JSON.stringify({ ...setProposal, args: [setProposal.args[0], { eval: 0 }] }),
    { ...spec, apis: ['set'] }), undefined);
});

test('date-fns prompt uses helper JSDoc contract, trims long sources, and scopes instructions to allowed APIs', t => {
  const root = mkdtempSync(join(tmpdir(), 'proofshift-date-context-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const indexPath = 'pkgs/core/src/formatDistance/index.ts';
  const testPath = 'pkgs/core/src/formatDistance/test.ts';
  mkdirSync(dirname(join(root, indexPath)), { recursive: true });
  writeFileSync(join(root, 'README.md'), 'BADGE MARKETING README NEVER USE THIS');
  const bodyLines = Array.from({ length: 120 }, (_, i) => `  const line${i} = ${i};`).join('\n');
  writeFileSync(join(root, indexPath), [
    '/**',
    ' * @name formatDistance',
    ' * @category Common Helpers',
    ' * @summary Return the distance between the given dates in words.',
    ' * @description',
    ' * Return the distance between dates using standard rounding thresholds.',
    ' * **You don\'t need date-fns\\***:',
    ' * Promo text to strip.',
    ' * @example',
    ' * const ignoredExample = true;',
    ' */',
    'export function formatDistance() {',
    bodyLines,
    '}',
  ].join('\n'));
  writeFileSync(join(root, testPath), [
    'import { expect, it } from "vitest";',
    'import { TZDate } from "@date-fns/tz";',
    'import { formatDistance } from "./index.ts";',
    ...Array.from({ length: 60 }, (_, i) => `it("case ${i}", () => { expect(${i}).toBe(${i}); });`),
    'it("offset check", () => { expect(formatDistance(new TZDate(0, "UTC"), new TZDate(0, "UTC"))).toBe("less than a minute"); });',
  ].join('\n'));
  const ctx = dateChallengerContext({
    id: 'date-fns', repository: 'https://github.com/date-fns/date-fns.git', revision: '0'.repeat(40),
    install: [], tests: [], testPaths: [testPath],
    mutation: { path: indexPath, line: 80, sourceSha256: '0'.repeat(64), before: 'line65', after: 'line66' },
  }, root);
  assert.ok(ctx.contract?.includes('standard rounding thresholds'));
  assert.ok(!ctx.contract?.includes('BADGE MARKETING README'));
  assert.ok(!ctx.contract?.includes('Promo text to strip'));
  assert.ok(!ctx.contract?.includes('ignoredExample'));
  assert.ok(ctx.source.includes('/* … */'));
  assert.ok(ctx.source.split('\n').length < 70);
  assert.ok(ctx.tests.split('\n').length <= 30);
  const prompt = buildDateChallengerPrompt(ctx, { ruleId: 'sonarjs/cognitive-complexity' });
  assert.ok(prompt.includes('Allowed APIs: formatDistance.'));
  assert.ok(!prompt.includes('eachMonthOfInterval'));
  assert.ok(!prompt.includes('intervalToDuration'));
  assert.ok(!prompt.includes('parseISO/parseJSON'));
});

test('evaluateCalendarProposal returns all sanitized rejection reason codes while preserving calendarProposal compatibility', () => {
  const dateFns = { utcDate: false, tzDate: false, tz: false };
  const dateSpec = { apis: ['parseISO'] as const, dateFns, heldOut: ['expect(parseISO("2023-02-01T12:00:00+02:35").getTime()).toBe(1);'] };
  const legacySpec = { apis: ['parse', 'format'] as const, heldOut: [] };

  const ok = evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: ['2024-02-29T06:00:00+02:35'], result: 'epoch', expected: 1709177100000 }), dateSpec);
  assert.equal(ok.reason, undefined);
  assert.deepEqual(ok.proposal, calendarProposal(JSON.stringify({ api: 'parseISO', args: ['2024-02-29T06:00:00+02:35'], result: 'epoch', expected: 1709177100000 }), dateSpec));

  assert.equal(evaluateCalendarProposal(42, dateSpec).reason, 'answer_not_string_or_oversized');
  assert.equal(evaluateCalendarProposal('x'.repeat(4097), dateSpec).reason, 'answer_not_string_or_oversized');
  assert.equal(evaluateCalendarProposal('{not-json', dateSpec).reason, 'invalid_json');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO' }), dateSpec).reason, 'invalid_shape');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'format', args: ['x'], result: 'value', expected: 'y' }), dateSpec).reason, 'disallowed_api');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: ['x'], result: 'value', expected: 'y' }), dateSpec).reason, 'disallowed_result');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: [['nested']], result: 'epoch', expected: 1 }), dateSpec).reason, 'invalid_args_literal');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: ['2024-02-29T06:00:00Z'], result: 'epoch', expected: '1' }), dateSpec).reason, 'expected_type_mismatch');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: ['2024-02-29T06:00:00Z'], result: 'invalid-date', expected: false }), dateSpec).reason, 'expected_type_mismatch');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: ['2023-02-01T12:00:00+02:35'], result: 'epoch', expected: 1 }), dateSpec).reason, 'held_out_overlap');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'parseISO', args: ['2024-02-29T06:00:00Z', {}, {}], result: 'epoch', expected: 1 }), dateSpec).reason, 'invalid_datefns_args');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'format', args: ['not-a-date', 'YYYY'], result: 'value', expected: '2024' }), legacySpec).reason, 'invalid_legacy_args');
});

test('validates milliseconds duration proposals strictly and rejects held-out overlap or unknown keys', () => {
  const dateFns = { utcDate: false, tzDate: false, tz: false };
  const spec = { apis: ['milliseconds'] as const, dateFns, heldOut: ['expect(milliseconds({"years":-1})).toBe(-31556952000);'] };
  const valid = evaluateCalendarProposal(JSON.stringify({ api: 'milliseconds', args: [{ years: -2 }], result: 'value', expected: -63113904000 }), spec);
  assert.equal(valid.reason, undefined);
  assert.deepEqual(valid.proposal, { statements: ['expect(milliseconds({"years":-2})).toBe(-63113904000);'], async: false });
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'milliseconds', args: [{ years: -1 }], result: 'value', expected: -31556952000 }), spec).reason, 'held_out_overlap');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'milliseconds', args: [{ eval: 1 }], result: 'value', expected: 1 }), spec).reason, 'invalid_datefns_args');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'milliseconds', args: [{}], result: 'value', expected: 0 }), spec).reason, 'invalid_datefns_args');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'milliseconds', args: [{ seconds: 10001 }], result: 'value', expected: 1 }), spec).reason, 'invalid_datefns_args');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'milliseconds', args: [{ years: 1 }], result: 'epoch', expected: 1 }), spec).reason, 'disallowed_result');
});

test('validates @date-fns/tz tzOffset and TZDateMini proposals strictly and rejects overlap or unsafe inputs', () => {
  const tzOffsetSpec = { apis: ['tzOffset'] as const, dateFnsTz: true, heldOut: ['expect(tzOffset("Asia/Shanghai", new Date("1900-01-01T00:00:00Z"))).toBe(485.71666666666664);'] };
  const okOffset = evaluateCalendarProposal(JSON.stringify({ api: 'tzOffset', args: ['Europe/Paris', '1900-01-01T00:00:00Z'], result: 'value', expected: 9.35 }), tzOffsetSpec);
  assert.equal(okOffset.reason, undefined);
  assert.deepEqual(okOffset.proposal, { statements: ['expect(tzOffset("Europe/Paris", new Date("1900-01-01T00:00:00.000Z"))).toBe(9.35);'], async: false });
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'tzOffset', args: ['Asia/Shanghai', '1900-01-01T00:00:00Z'], result: 'value', expected: 485.71666666666664 }), tzOffsetSpec).reason, 'held_out_overlap');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'tzOffset', args: ['UTC;process.exit()', '2024-01-01T00:00:00Z'], result: 'value', expected: 0 }), tzOffsetSpec).reason, 'invalid_datefns_args');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'tzOffset', args: ['UTC', '2024-01-01T00:00:00Z'], result: 'epoch', expected: 0 }), tzOffsetSpec).reason, 'disallowed_result');

  const miniSpec = { apis: ['TZDateMini'] as const, dateFnsTz: true, heldOut: ['new TZDateMini(2024, 2, 10, 2, 30, "America/New_York").toISOString()'] };
  const okMini = evaluateCalendarProposal(JSON.stringify({ api: 'TZDateMini', args: ['2024-03-10T07:30:00.000Z', 'America/New_York'], result: 'hour', expected: 3 }), miniSpec);
  assert.equal(okMini.reason, undefined);
  assert.deepEqual(okMini.proposal, { statements: ['expect(new TZDateMini("2024-03-10T07:30:00.000Z", "America/New_York").getHours()).toBe(3);'], async: false });
  const okTuple = evaluateCalendarProposal(JSON.stringify({ api: 'TZDateMini', args: [2024, 2, 10, 3, 30, 'America/New_York'], result: 'iso', expected: '2024-03-10T07:30:00.000Z' }), miniSpec);
  assert.equal(okTuple.reason, undefined);
  assert.deepEqual(okTuple.proposal, { statements: ['expect(new TZDateMini(2024, 2, 10, 3, 30, "America/New_York").toISOString()).toBe("2024-03-10T07:30:00.000Z");'], async: false });
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'TZDateMini', args: [2024, 2, 10, 2, 30, 'America/New_York'], result: 'iso', expected: '2024-03-10T07:30:00.000Z' }), miniSpec).reason, 'held_out_overlap');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'TZDateMini', args: ['2024-03-10T07:30:00.000Z'], result: 'hour', expected: 3 }), miniSpec).reason, 'invalid_datefns_args');
});

test('validates all 8 core-extra helpers strictly including dateArray, duration, and boolean overlap', () => {
  const dateFns = { utcDate: true, tzDate: true, tz: false };
  const ok = (spec: Parameters<typeof evaluateCalendarProposal>[1], payload: unknown, contains: string) => {
    const res = evaluateCalendarProposal(JSON.stringify(payload), spec);
    assert.equal(res.reason, undefined, JSON.stringify(payload));
    assert.ok(res.proposal?.statements[0].includes(contains), res.proposal?.statements[0]);
  };
  ok({ apis: ['differenceInDays'], dateFns, heldOut: [] }, { api: 'differenceInDays', args: ['2024-03-11T12:00:00Z', '2024-03-10T12:00:00Z'], result: 'value', expected: 1 }, 'differenceInDays(');
  ok({ apis: ['add'], dateFns, heldOut: [] }, { api: 'add', args: ['2024-01-31T10:00:00Z', { months: 1 }], result: 'iso', expected: '2024-02-29T10:00:00.000Z' }, 'add(');
  ok({ apis: ['getWeekOfMonth'], dateFns, heldOut: [] }, { api: 'getWeekOfMonth', args: ['2024-01-07T12:00:00Z', { weekStartsOn: 1 }], result: 'value', expected: 1 }, 'getWeekOfMonth(');
  ok({ apis: ['areIntervalsOverlapping'], dateFns, heldOut: [] }, { api: 'areIntervalsOverlapping', args: [{ start: '2024-06-10T00:00:00Z', end: '2024-06-15T00:00:00Z' }, { start: '2024-06-15T00:00:00Z', end: '2024-06-20T00:00:00Z' }, { inclusive: true }], result: 'value', expected: true }, 'areIntervalsOverlapping(');
  ok({ apis: ['max'], dateFns, heldOut: [] }, { api: 'max', args: [['2024-06-10T00:00:00Z', '2024-06-12T00:00:00Z']], result: 'iso', expected: '2024-06-12T00:00:00.000Z' }, 'max([');
  ok({ apis: ['min'], dateFns, heldOut: [] }, { api: 'min', args: [['2024-06-10T00:00:00Z', '2024-06-12T00:00:00Z']], result: 'iso', expected: '2024-06-10T00:00:00.000Z' }, 'min([');
  ok({ apis: ['getISOWeekYear'], dateFns, heldOut: [] }, { api: 'getISOWeekYear', args: ['2024-12-30T12:00:00Z'], result: 'value', expected: 2025 }, 'getISOWeekYear(');
  ok({ apis: ['getWeekYear'], dateFns, heldOut: [] }, { api: 'getWeekYear', args: ['2024-12-29T12:00:00Z', { weekStartsOn: 1, firstWeekContainsDate: 4 }], result: 'value', expected: 2024 }, 'getWeekYear(');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'areIntervalsOverlapping', args: [{ start: '2024-06-10T00:00:00Z', end: '2024-06-15T00:00:00Z' }, { start: '2024-06-15T00:00:00Z', end: '2024-06-20T00:00:00Z' }], result: 'value', expected: 'true' }), { apis: ['areIntervalsOverlapping'], dateFns, heldOut: [] }).reason, 'expected_type_mismatch');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'max', args: [Array(21).fill('2024-06-10T00:00:00Z')], result: 'iso', expected: '2024-06-10T00:00:00.000Z' }), { apis: ['max'], dateFns, heldOut: [] }).reason, 'invalid_args_literal');
  assert.equal(evaluateCalendarProposal(JSON.stringify({ api: 'min', args: [['2024-06-10T00:00:00Z', '2024-06-12T00:00:00Z']], result: 'iso', expected: '2024-06-10T00:00:00.000Z' }), { apis: ['min'], dateFns, heldOut: [`${Date.parse('2024-06-10T00:00:00Z')} ${Date.parse('2024-06-12T00:00:00Z')}`] }).reason, 'held_out_overlap');
});

test('buildDateChallengerPrompt explicitly lists milliseconds projection and sanitized retry feedback', () => {
  const prompt = buildDateChallengerPrompt({
    path: 'pkgs/core/src/milliseconds/test.ts',
    apis: ['milliseconds'],
    localeLookup: false,
    dateFns: { utcDate: false, tzDate: false, tz: false },
    mutation: { path: 'pkgs/core/src/milliseconds/index.ts', line: 44, before: 'if (years)', after: 'if (years > 0)' },
    source: 'export function milliseconds(d) { return 0; }',
    contract: 'Convert duration object to milliseconds.',
    tests: 'test("basic", () => { expect(milliseconds({ seconds: 1 })).toBe(1000); });',
  }, { ruleId: 'sonarjs/cognitive-complexity', line: 44 }, 'disallowed_result');

  assert.match(prompt, /use "value" for milliseconds/);
  assert.match(prompt, /No markdown fences, no commentary, no extra keys, no -0/);
  assert.match(prompt, /Previous attempt rejected \(disallowed_result\):/);
  // Unknown/injected reason must NOT be interpolated into the prompt
  const injected = buildDateChallengerPrompt({
    path: 'pkgs/core/src/milliseconds/test.ts',
    apis: ['milliseconds'],
    localeLookup: false,
    dateFns: { utcDate: false, tzDate: false, tz: false },
    mutation: { path: 'pkgs/core/src/milliseconds/index.ts', line: 44, before: 'if (years)', after: 'if (years > 0)' },
    source: 'export function milliseconds(d) { return 0; }',
    contract: 'Convert duration object to milliseconds.',
    tests: '',
  }, { ruleId: 'sonarjs/cognitive-complexity', line: 44 }, 'raw-secret-sentinel');
  assert.ok(!injected.includes('raw-secret-sentinel'));
});

test('the date prompt asks for a distinguishing input and carries earlier misses', () => {
  const context = { path: 'src/x.ts', apis: ['differenceInDays'], localeLookup: false, dateFns: { helpers: ['differenceInDays'] }, dateFnsTz: false,
    mutation: { before: 'a < b', after: 'a <= b' }, source: 'src', contract: 'contract', tests: 'tests' } as unknown as Parameters<typeof buildDateChallengerPrompt>[0];
  const first = buildDateChallengerPrompt(context, {});
  assert.match(first, /original and changed code return different results/);
  assert.ok(!first.includes('earlier-miss'));
  assert.ok(buildDateChallengerPrompt(context, {}, undefined, ['earlier-miss']).includes('earlier-miss'));
});
