import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDayjsProposal } from '../src/worker.ts';
import { validateDayjsDir } from '../src/dayjs-audit.ts';

test('evaluateDayjsProposal accepts valid deterministic dayjs assertions and rejects unsafe or overlapping proposals', () => {
  const heldOut = ["expect(dayjs('2024-08-27T00:00:00Z').utc().calendar(dayjs('2024-08-20T12:00:00Z').utc())).toBe('08/27/2024');"];

  const ok = evaluateDayjsProposal(
    JSON.stringify({ assertion: "expect(dayjs('2024-06-22T00:00:00Z').utc().calendar(dayjs('2024-06-15T12:00:00Z').utc())).toBe('06/22/2024');" }),
    heldOut,
  );
  assert.ok(ok.statement?.endsWith(';'));
  assert.equal(ok.policyReason, undefined);

  const okDur = evaluateDayjsProposal(
    '```json\n{"assertion":"expect(dayjs.duration(-1, \'months\').toISOString()).toBe(\'-P1M\')"}\n```',
    heldOut,
  );
  assert.equal(okDur.statement, "expect(dayjs.duration(-1, 'months').toISOString()).toBe('-P1M');");

  const overlap = evaluateDayjsProposal(JSON.stringify({ assertion: heldOut[0] }), heldOut);
  assert.equal(overlap.policyReason, 'held_out_overlap');

  assert.equal(evaluateDayjsProposal('{"assertion":"expect(dayjs(Date.now()).year()).toBe(2026);"}', heldOut).policyReason, 'disallowed_api');
  assert.equal(evaluateDayjsProposal('{"assertion":"expect(eval(1)).toBe(1);"}', heldOut).policyReason, 'disallowed_api');
  assert.equal(evaluateDayjsProposal('{"assertion":"expect(dayjs(\'2024-01-01\').year()).toBe(2024);", "extra": true}', heldOut).policyReason, 'invalid_shape');
  assert.equal(evaluateDayjsProposal('{"assertion":"expect(dayjs(\'2024-01-01\').year()).toBe(2024))"}', heldOut).policyReason, 'disallowed_api');
  assert.equal(evaluateDayjsProposal('not json', heldOut).policyReason, 'invalid_json');
});

test('validateDayjsDir rejects paths outside allowed roots and invalid inputs', () => {
  assert.throws(() => validateDayjsDir('', 'repo'));
  assert.throws(() => validateDayjsDir('/etc', 'repo'));
  assert.throws(() => validateDayjsDir('foo\0bar', 'repo'));
});
