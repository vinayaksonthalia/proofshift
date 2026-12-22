import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { dateFnsTzFiles, tzContractAssertions } from '../src/datefns-tz.ts';

test('datefns-tz adapter targets real @date-fns/tz modules with syntactically valid independent assertions', () => {
  assert.deepEqual(
    dateFnsTzFiles.map(entry => [entry.target, entry.source, entry.test]),
    [
      ['tzOffset', 'pkgs/tz/src/tzOffset/index.ts', 'pkgs/tz/src/tzOffset/tests.ts'],
      ['tzScan', 'pkgs/tz/src/tzScan/index.ts', 'pkgs/tz/src/tzScan/tests.ts'],
      ['dateMini', 'pkgs/tz/src/date/mini.js', 'pkgs/tz/src/date/tests.ts'],
    ],
  );
  for (const target of ['tzOffset', 'tzScan', 'dateMini'] as const) {
    const assertions = tzContractAssertions(target);
    assert.ok(assertions.length >= 15, target);
    assert.equal(new Set(assertions).size, assertions.length, target);
    for (const statement of assertions) {
      assert.doesNotThrow(() => new Function(statement), statement);
    }
  }
});

test('datefns-tz-audit CLI prints usage on --help', () => {
  const out = execFileSync(process.execPath, ['src/datefns-tz-audit.ts', '--help'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.match(out, /--exclude-ledger/);
  assert.match(out, /--screen-only/);
});
