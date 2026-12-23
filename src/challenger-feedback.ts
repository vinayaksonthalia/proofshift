import type { MutationEvidence, SuiteResult } from './mutation.ts';

const maxAssertionLength = 400;

/** Shared by every worker prompt: a regression test is useful only where the two versions disagree. */
export const distinguishingInputHint =
  'Choose an input for which the original and changed code return different results. Trace both versions before answering: ' +
  'for a changed comparison, that is usually the exact boundary value. Expect what the original code returns, never the changed code.';

/** The worker's own assertion line, taken from its applied patch. */
export function addedAssertion(patch: string): string | undefined {
  const line = patch.split('\n').find(item => item.startsWith('+') && !item.startsWith('+++') && item.includes('expect('));
  return line?.slice(1).trim().slice(0, maxAssertionLength);
}

const passed = (result: SuiteResult) => result.status === 'passed';
/** Runs without a focused test name record a failing assertion as an error with a failed test. */
const failedATest = (result: SuiteResult) => result.status === 'assertion-failure' || (result.status === 'error' && result.failedTests > 0);

function describeMiss({ challenged = [], restored = [] }: MutationEvidence['phaseResults']): string {
  const uneven = [
    challenged.some(failedATest) ? challenged.find(passed) : undefined,
    restored.some(passed) ? restored.find(failedATest) : undefined,
  ].find(result => result !== undefined);
  if (uneven) {
    return `gave a different result in ${uneven.name} than elsewhere, so it depends on the environment. Give every date an explicit UTC offset or zone, and expect what the original code returns.`;
  }
  const missed = challenged.some(passed);
  if (restored.some(failedATest)) {
    return missed
      ? 'failed on the original code but passed on the changed code: its expected value describes the changed code. Keep a distinguishing input and expect the original result.'
      : 'failed on the original code, so its expected value is wrong. Recompute it from the original source.';
  }
  if (missed && restored.length && restored.every(passed)) {
    return 'passed on both the original and the changed code, so it cannot detect the change. Use a different input where the two versions disagree.';
  }
  if (missed) {
    return 'passed on the changed code, so it cannot detect the change. Either the input does not separate the versions, or the expected value describes the changed code. Expect what the original code returns.';
  }
  return 'did not fail cleanly on the changed code while passing on the original code. Use one simple assertion that throws no other error.';
}

/** Describes earlier misses using only the worker's own assertions and their recorded results. */
export function challengerFeedback(attempts: readonly { assertion?: string; mutation?: MutationEvidence }[]): string[] {
  return attempts.flatMap(({ assertion, mutation }) =>
    assertion && mutation ? [`Earlier attempt ${JSON.stringify(assertion)} ${describeMiss(mutation.phaseResults)}`] : []);
}
