import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CampaignRetryableError, runCampaign, type CampaignCandidate } from '../src/campaign.ts';

const candidates: CampaignCandidate[] = ['drop-yrs', 'drop-mins'].map(candidateId => ({ targetId: 'ms', revision: 'a'.repeat(40), candidateId }));
const settings = { candidates, maxRetries: 1, retryDelayMs: 0 };
const done = (candidate: CampaignCandidate, dir: string, outcome = 'tests-improved') => {
  writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify({ ...candidate, schemaVersion: 1, stage: 'done', outcome }));
};
function scope(t: { after: (cleanup: () => void) => unknown }) {
  const directory = mkdtempSync(join(tmpdir(), 'falsegreen-campaign-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('processes an ordered queue once and derives the aggregate from persisted child evidence', async t => {
  const directory = scope(t);
  const completed: string[] = [];
  const runCandidate = async (candidate: CampaignCandidate, dir: string) => {
    completed.push(candidate.candidateId);
    done(candidate, dir, candidate.candidateId === 'drop-yrs' ? 'tests-improved' : 'deferred');
    return { outcome: 'verified-refactor' }; // Unpersisted callback result must never become evidence.
  };
  await runCampaign({ directory, ...settings, runCandidate });
  await runCampaign({ directory, ...settings, runCandidate });
  assert.deepEqual(completed, ['drop-yrs', 'drop-mins']);
  const html = readFileSync(join(directory, 'morning-report.html'), 'utf8');
  assert.match(html, /drop-yrs/);
  assert.match(html, /drop-mins/);
  assert.match(html, /Acceptance unverified/i);
  assert.match(html, /deferred/i);
  assert.doesNotMatch(html, /<td[^>]*>\s*Verified refactor\s*<\/td>/i);
});

test('reconciles a persisted child completed before the campaign update', async t => {
  const directory = scope(t);
  const runCandidate = async (candidate: CampaignCandidate, dir: string) => {
    done(candidate, dir);
    throw new Error('crash after writing child checkpoint');
  };
  await runCampaign({ directory, ...settings, runCandidate });
  await runCampaign({ directory, ...settings, runCandidate: async () => assert.fail('completed child was replayed') });
});

test('bounds explicit transient retries and keeps waiting children resumable', async t => {
  const directory = scope(t);
  const calls = new Map<string, number>();
  let waiting = true;
  const runCandidate = async (candidate: CampaignCandidate, dir: string) => {
    calls.set(candidate.candidateId, (calls.get(candidate.candidateId) ?? 0) + 1);
    if (candidate.candidateId === 'drop-yrs') throw new CampaignRetryableError();
    if (waiting) {
      writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify({ ...candidate, schemaVersion: 1, stage: 'verify' }));
    } else done(candidate, dir, 'deferred');
  };
  await runCampaign({ directory, ...settings, runCandidate });
  assert.deepEqual([...calls], [['drop-yrs', 2], ['drop-mins', 1]]);
  waiting = false;
  await runCampaign({ directory, ...settings, runCandidate });
  assert.deepEqual([...calls], [['drop-yrs', 2], ['drop-mins', 2]]);
});

test('rejects altered campaign identity and pre-abort never starts work', async t => {
  const directory = scope(t);
  const controller = new AbortController();
  controller.abort();
  const runCandidate = async () => assert.fail('aborted work started');
  await runCampaign({ directory, ...settings, runCandidate, signal: controller.signal });
  assert.equal(existsSync(join(directory, 'campaign.json')), true);
  await assert.rejects(runCampaign({ directory, ...settings, candidates: candidates.slice(1), runCandidate }));
  await assert.rejects(runCampaign({ directory, ...settings, candidates: [{ ...candidates[0], candidateId: '../outside' }], runCandidate }));
});
