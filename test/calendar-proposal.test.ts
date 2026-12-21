import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarProposal } from '../src/calendar-proposal.ts';
import { buildDateChallengerPrompt } from '../src/workflow-date.ts';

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
