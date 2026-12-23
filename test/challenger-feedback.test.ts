import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addedAssertion, challengerFeedback } from '../src/challenger-feedback.ts';
import type { MutationEvidence, SuiteResult } from '../src/mutation.ts';

const suite = (status: SuiteResult['status']): SuiteResult =>
  ({ name: 'vitest-utc', command: ['vitest'], status, exitCode: status === 'passed' ? 0 : 1, elapsedMs: 1, totalTests: 1, failedTests: 0 });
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

test('tells the worker its assertion passed on both versions', () => {
  const [feedback] = challengerFeedback([{ assertion, mutation: evidence('passed', 'passed') }]);
  assert.match(feedback, /passed on both the original and the changed code/);
  assert.ok(feedback.includes(JSON.stringify(assertion)));
});

test('tells the worker its expected value was wrong on the original code', () => {
  const [feedback] = challengerFeedback([{ assertion, mutation: evidence('assertion-failure', 'assertion-failure') }]);
  assert.match(feedback, /failed on the original code/);
});

test('does not claim an unobserved original result when only the changed code was run', () => {
  const [feedback] = challengerFeedback([{ assertion, mutation: evidence('passed') }]);
  assert.match(feedback, /passed on the changed code/);
  assert.match(feedback, /original code/);
  assert.ok(!feedback.includes('passed on both'));
});

test('tells the worker when its expected value describes the changed code', () => {
  const [feedback] = challengerFeedback([{ assertion, mutation: evidence('passed', 'assertion-failure') }]);
  assert.match(feedback, /failed on the original code but passed on the changed code/);
});

test('names the timezone when an assertion detects the change in only some of them', () => {
  const partial = evidence('assertion-failure', 'passed');
  partial.phaseResults.challenged!.push({ ...suite('passed'), name: 'timezone-America/New_York' });
  const [feedback] = challengerFeedback([{ assertion, mutation: partial }]);
  assert.match(feedback, /only in some timezones/);
  assert.ok(feedback.includes('America/New_York'));
  assert.match(feedback, /explicit UTC offset/);
});

test('reports every earlier miss and skips attempts without a tested assertion', () => {
  assert.equal(challengerFeedback([
    { assertion, mutation: evidence('passed') }, { mutation: undefined }, { assertion: 'expect(b()).toBe(2);', mutation: evidence('passed') },
  ]).length, 2);
  assert.deepEqual(challengerFeedback([]), []);
  assert.deepEqual(challengerFeedback([{ assertion, mutation: evidence('error') }]), []);
});
