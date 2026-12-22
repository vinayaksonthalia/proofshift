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

test('tzOffset contract assertions include positive historical LMT offsets with seconds precision', () => {
  const assertions = tzContractAssertions('tzOffset');
  assert.ok(assertions.some(s => s.includes('"Asia/Shanghai"') && s.includes('1900-01-01T00:00:00Z')));
  assert.ok(assertions.some(s => s.includes('"Europe/Paris"') && s.includes('1900-01-01T00:00:00Z')));
  assert.ok(assertions.some(s => s.includes('"Asia/Tokyo"') && s.includes('1880-01-01T00:00:00Z')));
  assert.ok(assertions.some(s => s.includes('"Asia/Manila"') && s.includes('1890-01-01T00:00:00Z')));
});

test('dateMini contract assertions cover DST gaps, overlaps, multi-arg constructors, setters, and LMT', () => {
  const assertions = tzContractAssertions('dateMini');
  assert.ok(assertions.length >= 80, `expected >=80 assertions, got ${assertions.length}`);
  assert.ok(assertions.some(s => s.includes('new TZDateMini(2024, 2, 10, 2, 30, "America/New_York").toISOString()')));
  assert.ok(assertions.some(s => s.includes('setHours(3)')));
  assert.ok(assertions.some(s => s.includes('"Asia/Shanghai"')));
  assert.ok(assertions.some(s => s.includes('"Australia/Lord_Howe"')));
  assert.ok(assertions.some(s => s.includes('"Pacific/Chatham"')));
  for (const statement of assertions) {
    assert.doesNotThrow(() => new Function(statement), statement);
  }
});
