import type { MutationEvidence } from './mutation.ts';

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

/** Describes earlier misses using only the worker's own assertions and their recorded results. */
export function challengerFeedback(attempts: readonly { assertion?: string; mutation?: MutationEvidence }[]): string[] {
  return attempts.flatMap(({ assertion, mutation }) => {
    if (!assertion || !mutation) return [];
    const { challenged = [], restored = [] } = mutation.phaseResults;
    const quoted = JSON.stringify(assertion);
    const missed = challenged.some(result => result.status === 'passed');
    const failedOriginal = restored.some(result => result.status === 'assertion-failure');
    const missedIn = challenged.find(result => result.status === 'passed')?.name.replace(/^timezone-/, '');
    if (missed && challenged.some(result => result.status === 'assertion-failure')) {
      return [`Earlier attempt ${quoted} detects the change only in some timezones; it missed it in ${missedIn}. Make it independent of the local timezone: give every date an explicit UTC offset such as a trailing Z.`];
    }
    if (missed && failedOriginal) {
      return [`Earlier attempt ${quoted} failed on the original code but passed on the changed code: its expected value describes the changed code. Keep a distinguishing input and expect the original result.`];
    }
    if (missed && restored.length) {
      return [`Earlier attempt ${quoted} passed on both the original and the changed code, so it cannot detect the change. Use a different input where the two versions disagree.`];
    }
    if (missed) {
      return [`Earlier attempt ${quoted} passed on the changed code, so it cannot detect the change. Either the input does not separate the versions, or the expected value describes the changed code. The expected value must be what the original code returns.`];
    }
    if (failedOriginal) {
      return [`Earlier attempt ${quoted} failed on the original code, so its expected value is wrong. Recompute it from the original source.`];
    }
    return [];
  });
}
