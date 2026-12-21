import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoverTransitions } from '../src/calendar-timezones.ts';
import { runLocalInvestigation, type LocalInvestigationItem } from '../src/local-investigation.ts';

test('independent Intl transition oracle covers fractional folds, gaps, and full-day dateline skips', () => {
  const lordHowe = discoverTransitions('Australia/Lord_Howe', 2024);
  assert.equal(lordHowe.length, 2);
  assert.deepEqual(lordHowe.map(item => [item.type, item.laterMinutes - item.priorMinutes, item.expected]), [
    ['fold', -30, '2024-04-06T14:45:00.000Z'],
    ['gap', 30, '2024-10-05T15:45:00.000Z'],
  ]);
  const apia = discoverTransitions('Pacific/Apia', 2011).find(item => item.laterMinutes - item.priorMinutes === 1440);
  assert.equal(apia?.input, '2011-12-30T12:00:00.000');
  assert.equal(apia?.expected, '2011-12-30T22:00:00.000Z');
  assert.deepEqual(discoverTransitions('UTC', 2024), []);
  assert.throws(() => discoverTransitions('UTC', 2024.5));
});

test('a blocked unchanged-suite experiment defers without model calls and stays completed', async t => {
  const runDir = mkdtempSync(join(tmpdir(), 'falsegreen-local-investigation-test-'));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const revision = 'a'.repeat(40);
  const targetId = 'calendar';
  const item: LocalInvestigationItem = {
    candidate: { targetId, revision, candidateId: 'missing-regression' },
    target: {
      id: targetId, revision, repository: '', install: [], tests: [], testPaths: ['test.ts'],
      mutation: { path: 'source.ts', line: 12, sourceSha256: 'a'.repeat(64), before: 'x', after: 'y' },
    },
    localFinding: { engine: 'SonarJS ESLint', version: '4.2.3', ruleId: 'sonarjs/cyclomatic-complexity', path: 'source.ts', line: 3 },
    witness: [], heldOut: [],
  };
  let calls = 0;
  const options = {
    item, repositoryPath: runDir, runDir, signal: new AbortController().signal,
    agents: { investigator: { provider: 'groq' as const, model: 'intentionally-invalid' },
      worker: { provider: 'groq' as const, model: 'intentionally-invalid' }, tirionHome: '', executable: '' },
    verify: async () => {
      calls++;
      return { targetId, revision, verdict: 'blocked' as const, phaseResults: {} };
    },
  };
  const first = await runLocalInvestigation(options);
  const second = await runLocalInvestigation(options);
  assert.equal(calls, 1);
  assert.equal(first.outcome, 'deferred');
  assert.equal(second.stage, 'done');
  assert.equal(second.investigator, undefined);
});
