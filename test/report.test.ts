import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderCampaignReport, renderMorningReport } from '../src/report.ts';

const sha = 'a'.repeat(40);
const finding = { key: 'issue1', rule: 'typescript:S8786', message: 'Simplify the expression.', path: 'src/index.ts', line: 78, severity: 'MAJOR', status: 'OPEN' };
const baseSuite = { name: 'node', status: 'passed', totalTests: 45, failedTests: 0, elapsedMs: 250 };
const challenged = { ...baseSuite, status: 'assertion-failure', totalTests: 46, failedTests: 1, failedTestNames: ['parses the abbreviated plural year unit'] };
const checkpoint = {
  schemaVersion: 1,
  runId: 'local-ms-pinned', targetId: 'ms', revision: sha,
  candidateId: 'drop-yrs', outcome: 'tests-improved', stage: 'complete',
  startedAt: '2026-12-21T10:00:00.000Z', updatedAt: '2026-12-21T10:00:30.000Z',
  baseline: { analysisId: 'analysis-1', sha, issues: [finding], measures: { violations: '7' }, gate: { status: 'NONE', conditions: [] } },
  survivor: { verdict: 'survived', phaseResults: { baseline: [baseSuite], mutant: [baseSuite] } },
  challenger: { mutation: { verdict: 'killed', phaseResults: { challenged: [challenged], restored: [{ ...baseSuite, totalTests: 46 }] } } },
  events: [{ at: '2026-12-21T10:00:02.000Z', event: 'candidate', stage: 'investigation', pid: 5 }],
};
const target = { id: 'drop-yrs', target: { id: 'ms', revision: sha, mutation: { path: 'src/index.ts', line: 78, before: 'years?|yrs?|y', after: 'years?|yr|y' } }, witness: { input: '2yrs', expected: 63115200000 } };

test('renders a standalone, labeled preview with pinned evidence and missing values', () => {
  const html = renderMorningReport({ checkpoint, target, preview: true });
  for (const value of ['<!doctype html', 'What did your passing tests miss?', 'Local preflight preview', 'Tests improved', 'typescript:S8786', 'src/index.ts', '78', 'years?|yrs?|y', 'years?|yr|y', '2yrs', '45', '46', 'parses the abbreviated plural year unit', 'analysis-1', 'NONE', 'Not recorded']) {
    assert.ok(html.toLowerCase().includes(value.toLowerCase()), `Missing ${value}`);
  }
  assert.doesNotMatch(html, /<script\b|<link\b|https?:\/\/[^\s"']+\.css/i);
});

test('escapes old source, review content, and malicious PR URLs', () => {
  const injection = `</style><script>alert('x')</script><a href="javascript:evil" onmouseover="boom()">`;
  const html = renderMorningReport({ checkpoint: {
    ...checkpoint, runId: injection, baseline: { ...checkpoint.baseline, issues: [{ ...finding, message: injection }] },
    candidate: { prUrl: 'https://github.com@evil.test/foo/bar/pull/10', pullRequest: 10 },
    reason: injection,
  }, target: { ...target, target: { ...target.target, mutation: { ...target.target.mutation, before: injection } } } });
  assert.doesNotMatch(html, /<script\b|href="(?:javascript:|https:\/\/github\.com@evil\.test)|<a\s+[^>]*onmouseover=/i);
  assert.match(html, /&lt;script&gt;/);
});

test('links a canonical recorded PR and distinguishes independent recovery', () => {
  const prUrl = 'https://github.com/alice/ms/pull/7';
  const html = renderMorningReport({ checkpoint: { ...checkpoint, candidate: { prUrl, pullRequest: 7, sha }, outcome: 'deferred' }, recovery: {
    kind: 'independent deterministic fixture', verified: true, checkpointId: 'checkpoint-a', killPid: 5, restartPid: 6,
    completedBefore: ['triage'], completedAfter: ['triage', 'verify'],
  } });
  assert.ok(html.includes(`href="${prUrl}"`));
  assert.match(html, /Deferred with evidence/i);
  assert.match(html, /checkpoint-a/);
});

test('handles sparse and malformed input and does not promote an unsupported outcome', () => {
  assert.match(renderMorningReport({ checkpoint: null }), /Not recorded/i);
  const html = renderMorningReport({ checkpoint: { ...checkpoint, outcome: 'verified-refactor', qualityGate: { sha, gate: { status: 'NONE' } } } });
  assert.doesNotMatch(html, /<h[1-3][^>]*>\s*Verified refactor\s*<\//i);
  assert.match(html, /NONE/);
  assert.match(html, /Acceptance unverified/);
  assert.match(renderMorningReport({ checkpoint: { ...checkpoint, survivor: undefined }, preview: true }), /Acceptance unverified/);
});

test('verified refactor headline requires independently accepted, revision-linked PR evidence', () => {
  const verification = {
    ...checkpoint, outcome: 'verified-refactor',
    replay: { verdict: 'killed' }, heldOut: { verdict: 'killed' }, verifier: { decision: 'accept-tests' },
    refactor: { evidence: { passed: true, results: [baseSuite] } }, refactorVerifier: { decision: 'accept-refactor' },
    qualityGate: { sha, pullRequest: '7', taskId: 'task', analysisId: 'analysis', gate: { status: 'OK' } },
    githubVerification: { sha, pullRequest: 7, checkRun: { headSha: sha, status: 'completed', conclusion: 'success' } },
    candidate: { sha, pullRequest: 7, prUrl: 'https://github.com/alice/ms/pull/7' },
  };
  assert.match(renderMorningReport({ checkpoint: verification }), /<p class="verdict">Verified refactor/);
  for (const changed of [
    { qualityGate: { ...verification.qualityGate, pullRequest: '8' } },
    { qualityGate: { ...verification.qualityGate, analysisId: '' } },
    { githubVerification: { ...verification.githubVerification, sha: 'b'.repeat(40) } },
    { refactorVerifier: { decision: 'defer' } },
  ]) {
    assert.match(renderMorningReport({ checkpoint: { ...verification, ...changed } }), /Acceptance unverified/);
  }
});

test('distinguishes local-accepted-pending-Cloud, renders receipt metadata, matrix disclosure, and campaign usage rollup', () => {
  const localAccepted = {
    ...checkpoint,
    outcome: 'deferred',
    reason: 'Independent agent accepted local test evidence; Cloud acceptance is pending.',
    replay: { verdict: 'killed' },
    heldOut: { verdict: 'killed' },
    verifier: { decision: 'accept-tests' },
    timezoneMatrix: {
      configuredNodeZones: 378,
      effectiveBrowserProfiles: 60,
      totalBrowserProfiles: 66,
      unsupportedBrowserProfiles: ['UTC-04:30'],
    },
    challengerAttempts: [{
      attempt: 1,
      worker: {
        status: 'failed',
        reason: 'assertion_policy_rejected',
        policyReason: 'held_out_overlap',
        errorCategory: 'policy',
        effectiveModel: 'openai/gpt-oss-20b',
        sessionId: 'sess-1',
        inputTokens: 1200,
        outputTokens: 80,
        estimatedUsdMicros: 500,
      },
    }],
  };
  const single = renderMorningReport({ checkpoint: localAccepted });
  assert.match(single, /Local tests accepted \(Cloud pending\)/);
  assert.match(single, /policy: held_out_overlap/);
  assert.match(single, /category: policy/);
  assert.match(single, /model: openai\/gpt-oss-20b/);
  assert.match(single, /Configured Node TZ labels: <strong>378<\/strong>/);
  assert.match(single, /Chromium selectable profiles: <strong>60 of 66<\/strong>/);
  assert.match(single, /local notional estimate ≠ billed \$0 free-tier spend/);

  const campaign = renderCampaignReport({
    schemaVersion: 1,
    campaignId: 'camp-1',
    planContext: 'ctx',
    startedAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T01:00:00.000Z',
    entries: [{
      candidate: { targetId: 'date-fns', revision: sha, candidateId: 'cand-1' },
      directory: 'candidate-1',
      status: 'done',
      attempts: 1,
      retries: 0,
      outcome: 'deferred',
    }],
    events: [],
  }, () => localAccepted as any);
  assert.match(campaign, /<dt>Local tests accepted \(Cloud pending\)<\/dt><dd>1<\/dd>/);
  assert.match(campaign, /Input tokens 1200 · Output tokens 80/);
  assert.match(campaign, /local notional estimate ≠ billed \$0 free-tier spend/);
  // Absent matrix metadata must not invent hardcoded counts.
  const plain = renderMorningReport({ checkpoint: { ...checkpoint, outcome: 'deferred' } });
  assert.doesNotMatch(plain, /Configured Node TZ labels/);
  assert.doesNotMatch(plain, /Chromium selectable profiles/);
});
