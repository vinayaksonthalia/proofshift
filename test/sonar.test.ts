import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SonarCloud } from '../src/sonar.ts';

const project = 'owner_ms';
const sha = '4ff48cec099f0514c3e9bbca18706c9c21122bfb';
const analysisId = 'c89ffccb-b7ef-412b-8c56-2de477c6ade9';
const issueKey = 'AaKVs53yzAHrD9iMT8mX';
const taskId = 'task-1';
const analyses = { analyses: [{ key: analysisId, revision: sha, date: '2026-12-20T23:04:49+0000' }], paging: { pageIndex: 1, pageSize: 1, total: 1 } };
const issue = { key: issueKey, rule: 'typescript:S8786', project, component: `${project}:src/index.ts`, line: 78, severity: 'MAJOR', status: 'OPEN', issueStatus: 'OPEN', message: 'Simplify this regular expression.' };
const issues = { issues: [issue], paging: { pageIndex: 1, pageSize: 100, total: 1 } };
const measures = { component: { key: project, measures: [{ metric: 'coverage', value: '93.4' }, { metric: 'new_coverage', periods: [{ index: 1, value: '86.0' }] }, { metric: 'new_violations', period: { value: '7' } }] } };
const condition = { status: 'ERROR', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '90', actualValue: '86.0', periodIndex: 1 };
const errorGate = { projectStatus: { status: 'ERROR', conditions: [condition], ignoredConditions: false, other: 'not evidence' } };
const okGate = { projectStatus: { status: 'OK', conditions: [] } };
const task = { id: taskId, componentKey: project, componentId: 'component-1', analysisId, status: 'SUCCESS', type: 'REPORT', scannerContext: 'secret' };
const ceTask = { task };
const pr = { key: '42', analysisDate: '2026-12-20T23:04:49+0000', pullRequestUuidV1: 'pr-component', pullRequestId: 'pr-2', commit: { sha } };
const pullRequests = { pullRequests: [pr] };
const ceComponent = { current: { ...task, componentId: pr.pullRequestUuidV1 }, queue: [] };
const branchInputs = { taskId, sha, currentHead: async () => sha, branch: 'main' };
const prInputs = { taskId, sha, currentHead: async () => sha, pullRequest: '42' };

type Call = { path: string; params?: Record<string, string>; body: unknown };
const analysisCall = (body: unknown = analyses, branch?: string): Call => ({ path: '/api/project_analyses/search', params: { project, ps: '1', ...(branch === undefined ? {} : { branch }) }, body });
const issueCall = (body: unknown = issues, extra: Record<string, string> = {}): Call => ({ path: '/api/issues/search', params: { componentKeys: project, resolved: 'false', p: '1', ps: '100', ...extra }, body });
const measureCall = (body: unknown = measures, branch?: string): Call => ({ path: '/api/measures/component', params: { component: project, metricKeys: 'coverage,new_coverage,duplicated_lines_density,new_duplicated_lines_density,violations,new_violations', ...(branch === undefined ? {} : { branch }) }, body });
const gateCall = (body: unknown = errorGate): Call => ({ path: '/api/qualitygates/project_status', params: { analysisId }, body });
const taskCall = (body: unknown = ceTask): Call => ({ path: '/api/ce/task', params: { id: taskId }, body });
const prCall = (body: unknown = pullRequests): Call => ({ path: '/api/project_pull_requests/list', params: { project }, body });
const componentCall = (body: unknown = ceComponent): Call => ({ path: '/api/ce/component', params: { componentId: pr.pullRequestUuidV1 }, body });

function mock(calls: Call[], token?: string) {
  let cursor = 0;
  const fetched: Array<{ url: URL; init?: RequestInit }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    fetched.push({ url, init });
    const next = calls[cursor++];
    if (!next) throw new Error('Unexpected fetch');
    return Response.json(next.body);
  };
  return {
    sonar: new SonarCloud({ projectKey: project, token, fetch: fetchMock }),
    fetched,
    verify() {
      assert.equal(cursor, calls.length);
      for (let index = 0; index < calls.length; index++) {
        const actual = fetched[index];
        const expected = calls[index];
        assert.equal(actual.url.origin, 'https://sonarcloud.io');
        assert.equal(actual.url.pathname, expected.path);
        assert.deepEqual(Object.fromEntries(actual.url.searchParams), expected.params ?? {});
        assert.equal(actual.init?.redirect, 'error');
        assert.equal(actual.init?.cache, 'no-store');
        assert.ok(actual.init?.signal);
        assert.equal(new Headers(actual.init?.headers).get('authorization'), token ? `Bearer ${token}` : null);
      }
    },
  };
}

test('baseline pins exact analysis and normalizes issue and new-code measures', async () => {
  const m = mock([analysisCall(), issueCall(issues, { issues: issueKey }), measureCall(), gateCall(), analysisCall()], 'example-token');
  const result = await m.sonar.readBaseline({ sha, issueKey });
  assert.equal(result.sha, sha);
  assert.equal(result.analysisId, analysisId);
  assert.deepEqual(result.issues, [{ key: issueKey, rule: issue.rule, message: issue.message, path: 'src/index.ts', line: 78, severity: 'MAJOR', status: 'OPEN' }]);
  assert.deepEqual({ ...result.measures }, { coverage: '93.4', new_coverage: '86.0', new_violations: '7' });
  assert.equal(result.gate.status, 'ERROR');
  assert.equal('other' in result.gate, false);
  assert.equal(result.gate.conditions[0]?.metricKey, 'new_coverage');
  m.verify();
});

test('baseline paginates and rejects a concurrent change in latest analysis', async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ ...issue, key: `issue-${i}` }));
  const firstPage = { issues: many, paging: { pageIndex: 1, pageSize: 100, total: 101 } };
  const secondPage = { issues: [issue], paging: { pageIndex: 2, pageSize: 100, total: 101 } };
  const m = mock([analysisCall(), issueCall(firstPage), issueCall(secondPage, { p: '2' }), measureCall(), gateCall(), analysisCall()]);
  assert.equal((await m.sonar.readBaseline({ sha })).issues.length, 101);
  m.verify();
  const shifted = mock([analysisCall(), issueCall(), measureCall(), gateCall(), analysisCall({ ...analyses, analyses: [{ ...analyses.analyses[0], key: 'other-analysis' }] })]);
  await assert.rejects(shifted.sonar.readBaseline({ sha }));
});

test('baseline rejects mismatched issue keys, projects, path traversal and incomplete paging', async () => {
  for (const invalidIssue of [{ ...issue, key: 'wrong' }, { ...issue, project: 'wrong' }, { ...issue, component: `${project}:../outside.js` }]) {
    const m = mock([analysisCall(), issueCall({ ...issues, issues: [invalidIssue] }, { issues: issueKey })]);
    await assert.rejects(m.sonar.readBaseline({ sha, issueKey }));
  }
  const m = mock([analysisCall(), issueCall({ issues: [], paging: { pageIndex: 1, pageSize: 100, total: 1 } })]);
  await assert.rejects(m.sonar.readBaseline({ sha }));
});

test('branch baseline accepts missing coverage and gate NONE with actual evidence', async () => {
  const branch = 'main';
  const m = mock([analysisCall(analyses, branch), issueCall(issues, { branch }), measureCall({ component: { key: project, measures: [{ metric: 'violations', value: '7' }] } }, branch), gateCall({ projectStatus: { status: 'NONE', conditions: [] } }), analysisCall(analyses, branch)]);
  const result = await m.sonar.readBaseline({ sha, branch });
  assert.deepEqual({ ...result.measures }, { violations: '7' });
  assert.equal(result.gate.status, 'NONE');
  m.verify();
});

test('branch verification requires success task, exact latest SHA and same analysis ID', async () => {
  const m = mock([taskCall(), analysisCall(analyses, 'main'), gateCall(), analysisCall(analyses, 'main')]);
  const result = await m.sonar.verifyGate(branchInputs);
  assert.equal(result.taskId, taskId);
  assert.equal(result.analysisId, analysisId);
  assert.equal(result.sha, sha);
  assert.equal(result.gate.status, 'ERROR');
  assert.equal(JSON.stringify(result).includes('secret'), false);
  m.verify();
  for (const badTask of [{ ...task, componentKey: 'wrong' }, { ...task, id: 'wrong' }, { ...task, status: 'FAILED' }, { ...task, analysisId: 'other' }]) {
    const bad = mock([taskCall({ task: badTask }), analysisCall(analyses, 'main')]);
    await assert.rejects(bad.sonar.verifyGate(branchInputs));
  }
  const missing = mock([taskCall(), analysisCall(analyses, 'main'), gateCall({ projectStatus: { conditions: [] } })]);
  await assert.rejects(missing.sonar.verifyGate(branchInputs));
  const unknown = mock([taskCall(), analysisCall(analyses, "main"), gateCall({ projectStatus: { status: "PASS", conditions: [] } })]);
  await assert.rejects(unknown.sonar.verifyGate(branchInputs));
});

test('PR verification binds current component task and commit before and after pinned gate', async () => {
  const originalTask = taskCall({ task: { ...task, componentId: pr.pullRequestUuidV1 } });
  const m = mock([originalTask, prCall(), componentCall(), gateCall(okGate), prCall(), componentCall()]);
  const result = await m.sonar.verifyGate(prInputs);
  assert.equal(result.gate.status, 'OK');
  m.verify();
  const wrongComponent = mock([originalTask, prCall(), componentCall({ ...ceComponent, current: { ...ceComponent.current, id: 'different-task' } })]);
  await assert.rejects(wrongComponent.sonar.verifyGate(prInputs));
  const badRevision = mock([originalTask, prCall({ pullRequests: [{ ...pr, commit: { sha: 'a'.repeat(40) } }] })]);
  await assert.rejects(badRevision.sonar.verifyGate(prInputs));
  const concurrent = mock([originalTask, prCall(), componentCall(), gateCall(okGate), prCall({ pullRequests: [{ ...pr, analysisDate: '2026-12-21T00:00:00+0000' }] }), componentCall()]);
  await assert.rejects(concurrent.sonar.verifyGate(prInputs));
  const lateFailure = mock([originalTask, prCall(), componentCall(), gateCall(okGate), prCall(), componentCall({ ...ceComponent, current: { ...ceComponent.current, status: "FAILED" } })]);
  await assert.rejects(lateFailure.sonar.verifyGate(prInputs));
  lateFailure.verify();
});

test('verification rejects stale GitHub head before API calls and after gate', async () => {
  const m = mock([]);
  await assert.rejects(m.sonar.verifyGate({ ...branchInputs, currentHead: async () => 'a'.repeat(40) }));
  m.verify();
  const stale = mock([taskCall(), analysisCall(analyses, 'main'), gateCall(okGate), analysisCall(analyses, 'main')]);
  let reads = 0;
  await assert.rejects(stale.sonar.verifyGate({ ...branchInputs, currentHead: async () => ++reads === 1 ? sha : 'a'.repeat(40) }));
  assert.ok(reads >= 2);
});

test('Cloud origin and scoped filters reject injection; network errors are sanitized', async () => {
  for (const hostUrl of ['https://sonarcloud.io.evil.test', 'http://sonarcloud.io', 'https://sonarcloud.io/api', 'https://foo@sonarcloud.io', 'https://sonarcloud.io:444', 'https://sonarcloud.io?leak=1']) {
    assert.throws(() => new SonarCloud({ projectKey: project, hostUrl }));
  }
  assert.throws(() => new SonarCloud({ projectKey: 'project,other' }));
  const m = mock([]);
  await assert.rejects(m.sonar.readBaseline({ sha, issueKey: 'one,two' }));
  await assert.rejects(m.sonar.verifyGate({ ...branchInputs, pullRequest: '42' }));
  m.verify();
  const token = 'secret-token';
  const failing = new SonarCloud({ projectKey: project, token, fetch: async () => { throw new Error(`sensitive ${token}`); } });
  await assert.rejects(failing.readBaseline({ sha }), (error: unknown) => !String(error).includes(token));
});
