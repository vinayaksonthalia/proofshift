import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addedAssertion, challengerFeedback } from '../src/challenger-feedback.ts';
import type { MutationEvidence, SuiteResult } from '../src/mutation.ts';

const suite = (status: SuiteResult['status']): SuiteResult =>
  ({ name: 'vitest-utc', command: ['vitest'], status, exitCode: status === 'passed' ? 0 : 1, elapsedMs: 1, totalTests: 1, failedTests: status === 'passed' ? 0 : 1 });
const evidence = (challenged: SuiteResult['status'], restored?: SuiteResult['status']): MutationEvidence => ({
  targetId: 'date-fns', revision: 'a'.repeat(40), verdict: 'blocked',
  phaseResults: { challenged: [suite(challenged)], ...(restored && { restored: [suite(restored)] }) },
});
const assertion = "expect(differenceInDays(a, b)).toBe(1);";

test('reads only the added assertion from a proposal patch', () => {
  const patch = ['--- a/x.test.ts', '+++ b/x.test.ts', ' expect(old()).toBe(0);', "+it('t', () => {", `+    ${assertion}`, '+})'].join('\n');
  assert.equal(addedAssertion(patch), assertion);
  assert.equal(addedAssertion('+const x = 1;'), undefined);
});

test('says both versions passed only when the original run was observed passing', () => {
  const [feedback] = challengerFeedback([{ assertion, mutation: evidence('passed', 'passed') }]);
  assert.match(feedback, /passed on both the original and the changed code/);
  assert.ok(feedback.includes(JSON.stringify(assertion)));
  const [dayjs] = challengerFeedback([{ assertion, mutation: evidence('passed') }]);
  assert.match(dayjs, /passed on the changed code/);
  assert.ok(!dayjs.includes('passed on both'));
});

test('recognises an original-code failure, which unfocused restored runs record as an error', () => {
  for (const restored of ['error', 'assertion-failure'] as const) {
    const [feedback] = challengerFeedback([{ assertion, mutation: evidence('passed', restored) }]);
    assert.match(feedback, /failed on the original code but passed on the changed code/);
    assert.match(challengerFeedback([{ assertion, mutation: evidence('assertion-failure', restored) }])[0], /expected value is wrong/);
  }
});

test('does not blame the assertion for a runner error with no failed test', () => {
  const mutation = evidence('passed', 'error');
  mutation.phaseResults.restored![0].failedTests = 0;
  const [feedback] = challengerFeedback([{ assertion, mutation }]);
  assert.ok(!feedback.includes('passed on both') && !feedback.includes('failed on the original'));
});

test('names the environment when the result depends on the timezone', () => {
  const changed = evidence('assertion-failure');
  changed.phaseResults.challenged!.push({ ...suite('passed'), name: 'timezone-America/New_York' });
  const original = evidence('assertion-failure', 'passed');
  original.phaseResults.restored!.push({ ...suite('assertion-failure'), name: 'timezone-America/New_York' });
  for (const mutation of [changed, original]) {
    const [feedback] = challengerFeedback([{ assertion, mutation }]);
    assert.match(feedback, /depends on the environment/);
    assert.ok(feedback.includes('timezone-America/New_York'));
    assert.match(feedback, /explicit UTC offset or zone/);
    assert.ok(!feedback.includes('expected value is wrong'));
  }
});

test('reports every earlier miss, including runs that could not be classified', () => {
  assert.equal(challengerFeedback([
    { assertion, mutation: evidence('passed') }, { mutation: undefined }, { assertion: 'expect(b()).toBe(2);', mutation: evidence('passed') },
  ]).length, 2);
  assert.deepEqual(challengerFeedback([]), []);
  assert.match(challengerFeedback([{ assertion, mutation: evidence('error') }])[0], /did not fail cleanly/);
});
