import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkOffsetExpression } from '../src/offset-expression.ts';

test('allows independent safe expressions that preserve every legal signed offset', () => {
  for (const expression of [
    'Math.trunc(value / 100)',
    'Math.sign(value) * Math.floor(Math.abs(value) / 100)',
    '(value - value % 100) / 100',
  ]) assert.deepEqual(checkOffsetExpression(expression, 'value'), { passed: true, tested: 2400, mismatches: 0 });
  const rounding = checkOffsetExpression('Math.floor(value / 100)', 'value');
  assert.equal(rounding?.passed, false);
  assert.ok(rounding!.mismatches > 0);
});

test('rejects dynamic code, out-of-scope operands, bitwise operators and unsafe embedding', () => {
  for (const expression of [
    'Math["trunc"](value / 100)',
    'Math.trunc(result.value / 100)',
    '(value / 100 | 0)',
    'Math.trunc(value / 100) /* unsafe source edit */',
    '(Math.trunc(value / 100), Math.trunc(value / 100))',
    'Math.trunc(value / 100); Math.trunc(value / 100)',
    'Math.trunc?.(value / 100)',
  ]) assert.equal(checkOffsetExpression(expression, 'value'), undefined);
  assert.equal(checkOffsetExpression('(Math.trunc(value / 100)) + 0', 'value', true), undefined);
  assert.ok(checkOffsetExpression('((value - value % 100) / 100)', 'value', true)?.passed);
});
