import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { GitHubFork } from '../src/github.ts';
import type { SonarCloud, VerifyGateOptions } from '../src/sonar.ts';

const owner = 'alice';
const repo = 'ms';
const forkName = `${owner}/${repo}`;
const upstream = 'vercel/ms';
const baseSha = 'a'.repeat(40);
const candidateSha = 'b'.repeat(40);
const baseTree = 'c'.repeat(40);
const candidateTree = 'd'.repeat(40);
const unchangedSha = 'e'.repeat(40);
const path = 'src/index.ts';
const content = 'export const value = 2;\n';
const blobSha = (value: string) => createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
const files = [{ path, content }];
const input = { baseSha, key: 'run-1', files, title: 'Verified refactor', body: 'Verification complete', write: true };
const checkName = 'SonarQube Cloud';
const checkApp = { id: 123, slug: 'sonarcloud' };
const project = { full_name: forkName, owner: { login: owner }, fork: true, parent: { full_name: upstream }, default_branch: 'main', archived: false, disabled: false };
const baseLeaves = [
  { path: 'src', mode: '040000', type: 'tree', sha: 'f'.repeat(40) },
  { path, mode: '100644', type: 'blob', sha: blobSha('export const value = 1;\n') },
  { path: 'package.json', mode: '100644', type: 'blob', sha: unchangedSha },
];
const candidateLeaves = baseLeaves.map(leaf => leaf.path === path ? { ...leaf, sha: blobSha(content) } : leaf);

type Request = { url: URL; path: string; method: string; body: Record<string, unknown> | undefined };
interface MockOptions {
  date?: boolean;
  project?: unknown;
  login?: string;
  mainSha?: string;
  candidateLeaves?: unknown[];
  branchExists?: boolean;
  failCreateRef?: boolean;
  failCreatePr?: boolean;
  existingPr?: boolean;
  checkApp?: { id: number; slug: string };
  checkConclusion?: string;
  staleCheck?: boolean;
  wrongPrHead?: boolean;
  wrongPrBaseRepo?: boolean;
  latePrHead?: boolean;
  duplicatePr?: boolean;
  networkCreatePr?: boolean;
}

function setup(options: MockOptions = {}) {
  const date = options.date === true;
  const repoOwner = date ? 'vinayaksonthalia' : owner;
  const repoName = date ? 'date-and-time' : repo;
  const parent = date ? 'knowledgecode/date-and-time' : upstream;
  const destination = repoOwner + '/' + repoName;
  const baseBranch = date ? 'master' : 'main';
  const revision = date ? 'e991f0cc06bd24da41227cd1859edcb8b92f2f42' : baseSha;
  const fixtureFiles = date ? [
    { path: 'src/parser.ts', content },
    { path: 'tests/parse.spec.ts', content: 'test("offset", () => {});\n' },
  ] : files;
  const originalLeaves = date ? [...baseLeaves.filter(leaf => leaf.path !== path),
    ...fixtureFiles.map(file => ({ path: file.path, mode: '100644', type: 'blob', sha: unchangedSha }))] : baseLeaves;
  const publishedLeaves = date ? originalLeaves.map(leaf => {
    const file = fixtureFiles.find(file => file.path === leaf.path);
    return file ? { ...leaf, sha: blobSha(file.content) } : leaf;
  }) : candidateLeaves;
  const forkProject = date ? {
    ...project, full_name: destination, owner: { login: repoOwner }, parent: { full_name: parent }, default_branch: baseBranch,
  } : project;
  let branch = '';
  let createdRef = options.branchExists ?? false;
  let createdPr = options.existingPr ?? false;
  let checkReads = 0;
  let prReads = 0;
  const calls: Request[] = [];
  function pull() {
    return {
      number: 17, state: 'open', draft: true, merged: false,
      head: { ref: branch, sha: (options.wrongPrHead && createdPr) || (options.latePrHead && prReads > 2) ? '9'.repeat(40) : candidateSha, repo: { full_name: destination } },
      base: { ref: baseBranch, sha: revision, repo: { full_name: options.wrongPrBaseRepo ? parent : destination } },
      html_url: `https://github.com/${destination}/pull/17`,
    };
  }
  function checks() {
    return { total_count: 1, check_runs: [{ id: options.staleCheck && ++checkReads > 1 ? 22 : 21, name: checkName, head_sha: candidateSha, status: 'completed', conclusion: options.checkConclusion ?? 'success', app: options.checkApp ?? checkApp, pull_requests: [{ number: 17 }] }] };
  }
  const mockedFetch: typeof fetch = async (url, init) => {
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://api.github.com');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sample');
    const method = init?.method ?? 'GET';
    const body = init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body));
    const request = { url: target, path: decodeURIComponent(target.pathname), method, body };
    calls.push(request);
    const req = request.path;
    const prefix = `/repos/${destination}`;
    if (method === 'GET' && req === '/user') return Response.json({ login: options.login ?? repoOwner });
    if (method === 'GET' && req === prefix) return Response.json(options.project ?? forkProject);
    if (method === 'GET' && req === `${prefix}/git/ref/heads/${baseBranch}`) return Response.json({ ref: `refs/heads/${baseBranch}`, object: { type: 'commit', sha: options.mainSha ?? revision } });
    if (method === 'GET' && req.startsWith(`${prefix}/git/ref/heads/falsegreen/`)) {
      branch = req.slice(`${prefix}/git/ref/heads/`.length);
      return createdRef ? Response.json({ ref: `refs/heads/${branch}`, object: { type: 'commit', sha: candidateSha } }) : new Response('{}', { status: 404 });
    }
    if (method === 'GET' && req === `${prefix}/git/commits/${revision}`) return Response.json({ sha: revision, tree: { sha: baseTree }, parents: [] });
    if (method === 'GET' && req === `${prefix}/git/commits/${candidateSha}`) return Response.json({ sha: candidateSha, tree: { sha: candidateTree }, parents: [{ sha: revision }] });
    if (method === 'GET' && req === `${prefix}/git/trees/${baseTree}`) return Response.json({ sha: baseTree, truncated: false, tree: originalLeaves });
    if (method === 'GET' && req === `${prefix}/git/trees/${candidateTree}`) return Response.json({ sha: candidateTree, truncated: false, tree: options.candidateLeaves ?? publishedLeaves });
    if (method === 'GET' && req === `${prefix}/pulls`) return Response.json(createdPr ? (options.duplicatePr ? [pull(), { ...pull(), number: 18 }] : [pull()]) : []);
    if (method === 'GET' && req === `${prefix}/pulls/17`) { prReads++; return Response.json(pull()); }
    if (method === 'GET' && req === `${prefix}/commits/${candidateSha}/check-runs`) return Response.json(checks());
    if (method === 'POST' && req === `${prefix}/git/trees`) {
      assert.equal(body?.base_tree, baseTree);
      assert.deepEqual(body?.tree, fixtureFiles.map(file => ({ ...file, mode: '100644', type: 'blob' })));
      return Response.json({ sha: candidateTree }, { status: 201 });
    }
    if (method === 'POST' && req === `${prefix}/git/commits`) {
      assert.equal(body?.tree, candidateTree);
      assert.deepEqual(body?.parents, [revision]);
      return Response.json({ sha: candidateSha, tree: { sha: candidateTree }, parents: [{ sha: revision }] }, { status: 201 });
    }
    if (method === 'POST' && req === `${prefix}/git/refs`) {
      assert.equal(body?.ref, `refs/heads/${branch}`);
      assert.equal(body?.sha, candidateSha);
      createdRef = true;
      return options.failCreateRef ? new Response('{}', { status: 422 }) : Response.json({ ref: `refs/heads/${branch}`, object: { type: 'commit', sha: candidateSha } }, { status: 201 });
    }
    if (method === 'POST' && req === `${prefix}/pulls`) {
      assert.equal(body?.base, baseBranch);
      assert.equal(body?.head, branch);
      assert.equal(body?.draft, true);
      createdPr = true;
      if (options.networkCreatePr) throw new Error('lost response');
      return options.failCreatePr ? new Response('{}', { status: 422 }) : Response.json(pull(), { status: 201 });
    }
    throw new Error('Unexpected request');
  };
  const client = new GitHubFork({ owner: repoOwner, repo: repoName, upstream: parent, token: 'sample', fetch: mockedFetch });
  return { client, calls, input: { ...input, baseSha: revision, files: fixtureFiles }, writes: () => calls.filter(call => call.method !== 'GET') };
}

test('readHead binds a fork and exact main ref without mutating', async () => {
  const m = setup();
  assert.equal(await m.client.readHead(), baseSha);
  assert.equal(m.writes().length, 0);
  const wrong = setup({ project: { ...project, fork: false } });
  await assert.rejects(wrong.client.readHead());
  assert.equal(wrong.writes().length, 0);
});

test('publishing requires explicit opt-in, exact owner and current fork main', async () => {
  const off = setup();
  await assert.rejects(off.client.publishCandidate({ ...input, write: false }));
  assert.equal(off.writes().length, 0);
  for (const options of [{ login: 'mallory' }, { mainSha: 'f'.repeat(40) }, { project: { ...project, parent: { full_name: 'other/ms' } } }]) {
    const m = setup(options);
    await assert.rejects(m.client.publishCandidate(input));
    assert.equal(m.writes().length, 0);
  }
  const pathTraversal = setup();
  await assert.rejects(pathTraversal.client.publishCandidate({ ...input, files: [{ path: '../outside', content }] }));
  assert.equal(pathTraversal.writes().length, 0);
  const unauthorized = setup();
  await assert.rejects(unauthorized.client.publishCandidate({ ...input, files: [{ path: 'package.json', content }] }));
  assert.equal(unauthorized.writes().length, 0);
});

test('publishes only a deterministic fork candidate and own draft PR, reuses exact existing evidence', async () => {
  const m = setup();
  const first = await m.client.publishCandidate(input);
  assert.equal(first.sha, candidateSha);
  assert.equal(first.pullRequest, 17);
  const stableKey = JSON.stringify({ baseSha, files: [{ content, path }], key: input.key });
  assert.equal(first.branch, 'falsegreen/candidate-' + createHash('sha256').update(stableKey).digest('hex'));
  assert.equal(first.prUrl, `https://github.com/${forkName}/pull/17`);
  assert.equal(first.reused, false);
  assert.equal(m.writes().length, 4);
  const second = await m.client.publishCandidate(input);
  assert.equal(second.branch, first.branch);
  assert.equal(second.sha, first.sha);
  assert.equal(second.reused, true);
  assert.equal(m.writes().length, 4);
});

test('reconciles ambiguous branch and PR creates; rejects unexpected changed tree', async () => {
  const ambiguous = setup({ failCreateRef: true, failCreatePr: true });
  assert.equal((await ambiguous.client.publishCandidate(input)).pullRequest, 17);
  assert.equal(ambiguous.writes().length, 4);
  const lostResponse = setup({ networkCreatePr: true });
  assert.equal((await lostResponse.client.publishCandidate(input)).pullRequest, 17);
  assert.equal(lostResponse.writes().length, 4);
  const wrongLeaves = candidateLeaves.map(leaf => leaf.path === 'package.json' ? { ...leaf, sha: '7'.repeat(40) } : leaf);
  const wrong = setup({ candidateLeaves: wrongLeaves });
  await assert.rejects(wrong.client.publishCandidate(input));
  assert.equal(wrong.writes().filter(call => call.path.endsWith('/git/refs') || call.path.endsWith('/pulls')).length, 0);
});

function gate(status: 'OK' | 'ERROR' = 'OK', called?: () => void) {
  return { verifyGate: async (options: VerifyGateOptions) => {
    called?.();
    assert.equal(options.pullRequest, '17');
    assert.equal(options.sha, candidateSha);
    assert.equal(await options.currentHead(), candidateSha);
    assert.equal(await options.currentHead(), candidateSha);
    return { taskId: options.taskId, analysisId: 'analysis', sha: options.sha, pullRequest: options.pullRequest, gate: { status, conditions: [] } };
  } } as unknown as SonarCloud;
}

test('candidate verification requires exact current PR head, trusted check and passing Sonar gate', async () => {
  const m = setup();
  const candidate = await m.client.publishCandidate(input);
  const writes = m.writes().length;
  const result = await m.client.verifyCandidate({ candidate, sonar: gate(), taskId: 'task-1', checkName, checkApp });
  assert.equal(result.sha, candidateSha);
  assert.equal(result.pullRequest, 17);
  assert.equal(result.checkRun.id, 21);
  assert.equal(result.checkRun.headSha, candidateSha);
  assert.equal(result.sonar.gate.status, 'OK');
  assert.equal(m.writes().length, writes);
  await assert.rejects(m.client.verifyCandidate({ candidate, sonar: gate('ERROR'), taskId: 'task-1', checkName, checkApp }));
});

test('candidate verification rejects wrong publisher, failed check, and changed check result', async () => {
  for (const opts of [{ checkApp: { id: 2, slug: checkApp.slug } }, { checkConclusion: 'failure' }, { staleCheck: true }]) {
    const m = setup(opts);
    const candidate = await m.client.publishCandidate(input);
    await assert.rejects(m.client.verifyCandidate({ candidate, sonar: gate(), taskId: 'task-1', checkName, checkApp }));
  }
});

test('rejects duplicate or upstream-targeted PRs and a late PR revision change', async () => {
  for (const options of [{ wrongPrBaseRepo: true }, { duplicatePr: true }, { wrongPrHead: true }]) {
    const m = setup({ ...options, branchExists: true, existingPr: true });
    await assert.rejects(m.client.publishCandidate(input));
    assert.equal(m.writes().length, 0);
  }
  const m = setup({ latePrHead: true });
  const candidate = await m.client.publishCandidate(input);
  await assert.rejects(m.client.verifyCandidate({ candidate, sonar: gate(), taskId: 'task-1', checkName, checkApp }));
});

test('transport errors and credentials are sanitized', async () => {
  const token = 'super-secret';
  const failing = new GitHubFork({ owner, repo, upstream, token, fetch: async () => { throw new Error(`private ${token}`); } });
  await assert.rejects(failing.readHead(), (error: unknown) => !String(error).includes(token));
  assert.equal(JSON.stringify(failing).includes(token), false);
  assert.throws(() => new GitHubFork({ owner: 'alice/../evil', repo, upstream }));
});

test('publishes both pinned date files only into the authorized fork master', async () => {
  const date = setup({ date: true });
  const rejected = [
    { ...date.input, baseSha },
    { ...date.input, files: date.input.files.slice(0, 1) },
    { ...date.input, files: [date.input.files[0], { path: 'README.md', content }] },
  ];
  for (const candidate of rejected) await assert.rejects(date.client.publishCandidate(candidate));
  assert.equal(date.calls.length, 0);
  const result = await date.client.publishCandidate(date.input);
  assert.equal(result.prUrl, 'https://github.com/vinayaksonthalia/date-and-time/pull/17');
  assert.equal(date.writes().length, 4);
  assert.ok(date.writes().every(call => call.path.startsWith('/repos/vinayaksonthalia/date-and-time/')));
  const upstreamBase = setup({ date: true, wrongPrBaseRepo: true, existingPr: true, branchExists: true });
  await assert.rejects(upstreamBase.client.publishCandidate(upstreamBase.input), { code: 'pr_repo_mismatch' });
  assert.equal(upstreamBase.writes().length, 0);
  const anotherFork = new GitHubFork({
    owner: 'alice', repo: 'date-and-time', upstream: 'knowledgecode/date-and-time', token: 'sample',
    fetch: async () => assert.fail('An unapproved date fork may not issue API requests'),
  });
  await assert.rejects(anotherFork.publishCandidate(date.input), { code: 'publication_target_not_authorized' });
});
