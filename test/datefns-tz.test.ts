import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { dateFnsTzFiles, tzContractAssertions } from '../src/datefns-tz.ts';
import { selectTzMatrixZones } from '../src/datefns-tz-audit.ts';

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
  assert.ok(assertions.some(s => s.includes('"America/Lima"')));
  assert.ok(assertions.some(s => s.includes('"Europe/Dublin"')));
  assert.ok(assertions.some(s => s.includes('"Australia/Lord_Howe"')));
  assert.ok(assertions.some(s => s.includes('"Pacific/Chatham"')));
  for (const statement of assertions) {
    assert.doesNotThrow(() => new Function(statement), statement);
  }
});

test('selectTzMatrixZones returns distinct configured Node TZ labels for default, quarterly, and full modes', t => {
  const repo = '/tmp/proofshift-datefns.Cxc7f5/checkout';
  if (!existsSync(repo)) {
    t.skip('Pinned local date-fns checkout not present');
    return;
  }
  const def = selectTzMatrixZones(repo, 'default');
  const qtr = selectTzMatrixZones(repo, 'quarterly');
  const full = selectTzMatrixZones(repo, 'full');
  assert.equal(def.length, 11);
  assert.equal(new Set(def).size, def.length);
  assert.equal(qtr.length, 66);
  assert.equal(new Set(qtr).size, qtr.length);
  assert.equal(full.length, 378);
  assert.equal(new Set(full).size, full.length);
  for (const zone of qtr) assert.match(zone, /^[a-zA-Z0-9_+:/-]+$/);
});
