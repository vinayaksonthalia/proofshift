import { spawnSync } from "node:child_process";
import { createHash } from 'node:crypto';
import type { SonarCloud, VerifyGateResult } from './sonar.ts';

const API = 'https://api.github.com';
const TIMEOUT_MS = 15000;
const ACCEPT = 'application/vnd.github+json';
const API_VERSION = '2022-11-28';

type FetchLike = typeof fetch;

export interface GitHubForkInit {
  owner: string;
  repo: string;
  upstream: string;
  token?: string;
  fetch?: typeof fetch;
}

export interface CandidateFile { path: string; content: string; }

export interface PublishCandidateInput {
  baseSha: string;
  key: string;
  files: CandidateFile[];
  title: string;
  body: string;
  write: boolean;
}

export interface PublishCandidateResult {
  branch: string; sha: string; pullRequest: number; prUrl: string; reused: boolean;
}

export interface CheckAppRef { slug: string; id: number; }

export interface VerifyCandidateInput {
  candidate: { branch: string; sha: string; pullRequest: number; prUrl: string; reused: boolean };
  sonar: SonarCloud;
  taskId: string;
  checkName: string;
  checkApp: CheckAppRef;
}

export interface CheckRunEvidence {
  id: number; name: string; status: string; conclusion: string;
  headSha: string; app: { slug: string; id: number };
}

export interface VerifyCandidateResult {
  sha: string;
  pullRequest: number;
  checkRun: CheckRunEvidence;
  sonar: VerifyGateResult;
}

export class GitHubForkError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; this.name = 'GitHubForkError'; }
}

function fail(code: string): never { throw new GitHubForkError(code); }

const DATE_UPSTREAM = 'knowledgecode/date-and-time';
const DATE_FORK = 'vinayaksonthalia/date-and-time';
const DATE_REVISION = 'e991f0cc06bd24da41227cd1859edcb8b92f2f42';
const DATE_FILES = ['src/parser.ts', 'tests/parse.spec.ts'];
const HEX40 = /^[0-9a-f]{40}$/;

function sanitize(e: unknown): never {
  void e;
  throw new GitHubForkError('github_failed');
}

function safeRelPath(p: string): boolean {
  if (!p || p.includes('\0') || /[\u0000-\u001f\u007f]/.test(p)) return false;
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return false;
  const segs = p.split('/');
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git') return false;
    if (s.endsWith('.lock') && s.startsWith('.')) return false;
    if (s.includes('\\')) return false;
  }
  return true;
}

function encodeBranch(branch: string): string {
  if (typeof branch !== 'string' || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(branch) || branch.includes('..')) fail('invalid_ref');
  const segs = branch.split('/');
  if (segs.some(s => s.startsWith('.') || s.endsWith('.') || s.endsWith('.lock'))) fail('invalid_ref');
  return segs.map(encodeURIComponent).join('/');
}

function gitBlobSha(content: string): string {
  const result = spawnSync('/usr/bin/git', ['hash-object', '--no-filters', '--stdin'], {
    cwd: '/', input: content, encoding: 'utf8', timeout: 5000, maxBuffer: 1024,
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
  const sha = result.stdout?.trim();
  if (result.status !== 0 || result.error || typeof sha !== 'string' || !HEX40.test(sha)) fail('blob_hash_failed');
  return sha;
}

interface Leaf { path: string; mode: string; type: string; sha: string; }

export class GitHubFork {
  private readonly owner: string;
  private readonly repo: string;
  private readonly upstream: string;
  readonly #token?: string;
  private readonly doFetch: FetchLike;

  constructor(init: GitHubForkInit) {
    this.owner = init.owner; this.repo = init.repo; this.upstream = init.upstream;
    this.#token = init.token; this.doFetch = init.fetch ?? fetch;
    const validName = (name: string) => typeof name === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name) && !name.includes('..');
    if (!validName(this.owner) || !validName(this.repo) || typeof this.upstream !== 'string' || this.upstream.split('/').length !== 2 || !this.upstream.split('/').every(validName) || this.upstream.toLowerCase() === `${this.owner}/${this.repo}`.toLowerCase()) fail('invalid_config');
    if (this.#token !== undefined && (typeof this.#token !== 'string' || /[\x00-\x1f\x7f]/.test(this.#token))) fail('invalid_token');
  }

  get destination(): string {
    return `${this.owner}/${this.repo}`.toLowerCase();
  }

  private get baseBranch(): string {
    return this.upstream.toLowerCase() === DATE_UPSTREAM ? 'master' : 'main';
  }

  private async api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: boolean; status: number; json: T | null }> {
    const url = API + path;
    try {
      const headers: Record<string, string> = { Accept: ACCEPT, 'X-GitHub-Api-Version': API_VERSION, 'Cache-Control': 'no-store' };
      if (this.#token) headers.Authorization = `Bearer ${this.#token}`;
      if (init.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await this.doFetch(url, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.redirected || (res.url && new URL(res.url).origin !== API)) fail('redirect_rejected');
      let json: T | null = null;
      const text = await res.text();
      if (text) { try { json = JSON.parse(text) as T; } catch { json = null; } }
      return { ok: res.ok, status: res.status, json };
    } catch (e) { sanitize(e); }
  }

  private repoPath(suffix: string): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`;
  }

  private async verifyForkRepo(): Promise<{ defaultBranch: string; fork: boolean; parent: string }> {
    const r = await this.api<any>(this.repoPath(''));
    if (!r.ok || !r.json) fail('repo_unreadable');
    const j = r.json;
    if (typeof j.full_name !== 'string' || j.full_name.toLowerCase() !== `${this.owner}/${this.repo}`.toLowerCase()) fail('repo_mismatch');
    if (typeof j.owner?.login !== 'string' || j.owner.login.toLowerCase() !== this.owner.toLowerCase()) fail('owner_mismatch');
    if (j.archived !== false || j.disabled !== false) fail('repo_unavailable');
    if (j.default_branch !== this.baseBranch) fail('default_branch_not_main');
    if (j.fork !== true || typeof j.parent?.full_name !== 'string') fail('not_a_fork');
    if (j.parent.full_name.toLowerCase() !== this.upstream.toLowerCase()) fail('upstream_mismatch');
    if (j.parent.full_name.toLowerCase() === j.full_name.toLowerCase()) fail('self_fork');
    return { defaultBranch: j.default_branch, fork: true, parent: j.parent.full_name };
  }

  async readHead(branch = this.baseBranch): Promise<string> {
    try {
      await this.verifyForkRepo();
      const r = await this.api<any>(this.repoPath(`/git/ref/heads/${encodeBranch(branch)}`));
      if (!r.ok || !r.json) fail('ref_unreadable');
      const j = r.json;
      if (j.ref !== `refs/heads/${branch}`) fail('ref_mismatch');
      if (j.object?.type !== 'commit') fail('ref_not_commit');
      const sha = j.object.sha;
      if (typeof sha !== 'string' || !HEX40.test(sha)) fail('ref_invalid_sha');
      return sha;
    } catch (e) { if (e instanceof GitHubForkError) throw e; sanitize(e); }
  }

  private async verifyTokenOwner(): Promise<void> {
    const u = await this.api<any>('/user');
    if (!u.ok || !u.json) fail('auth_failed');
    if (typeof u.json.login !== 'string' || u.json.login.toLowerCase() !== this.owner.toLowerCase()) fail('auth_owner_mismatch');
    await this.verifyForkRepo();
  }

  private async readTree(treeSha: string): Promise<Map<string, Leaf>> {
    const r = await this.api<any>(this.repoPath(`/git/trees/${treeSha}?recursive=1`));
    if (!r.ok || !r.json) fail('tree_unreadable');
    const j = r.json;
    if (j.truncated !== false) fail('tree_truncated');
    if (j.sha !== treeSha) fail('tree_invalid');
    if (!Array.isArray(j.tree)) fail('tree_invalid');
    const m = new Map<string, Leaf>();
    for (const e of j.tree) {
      if (!e || typeof e.path !== 'string' || !safeRelPath(e.path)) fail('tree_entry_invalid');
      if (typeof e.sha !== 'string' || !HEX40.test(e.sha)) fail('tree_entry_invalid');
      if (e.type === 'tree' && e.mode === '040000') continue;
      if (!(e.type === 'blob' && ['100644', '100755', '120000'].includes(e.mode)) && !(e.type === 'commit' && e.mode === '160000')) fail('tree_entry_invalid');
      if (m.has(e.path)) fail('tree_duplicate');
      m.set(e.path, { path: e.path, mode: e.mode, type: e.type, sha: e.sha });
    }
    return m;
  }

  private async readCommit(sha: string): Promise<{ sha: string; tree: string; parents: string[] }> {
    const r = await this.api<any>(this.repoPath(`/git/commits/${sha}`));
    if (!r.ok || !r.json) fail('commit_unreadable');
    const j = r.json;
    if (j.sha !== sha || !HEX40.test(sha)) fail('commit_mismatch');
    if (typeof j.tree?.sha !== 'string' || !HEX40.test(j.tree.sha)) fail('commit_tree_invalid');
    if (!Array.isArray(j.parents) || !j.parents.every((p: any) => typeof p?.sha === 'string' && HEX40.test(p.sha))) fail('commit_parents_invalid');
    return { sha, tree: j.tree.sha, parents: j.parents.map((p: any) => p.sha as string) };
  }

  private async readBase(): Promise<string> {
    return this.readHead();
  }

  private async listPRs(branch: string): Promise<any[]> {
    const q = `state=all&head=${encodeURIComponent(this.owner + ':' + branch)}&base=${this.baseBranch}&per_page=100`;
    const r = await this.api<any[]>(this.repoPath(`/pulls?${q}`));
    if (!r.ok || !Array.isArray(r.json) || r.json.length >= 100) fail('pr_list_unreadable');
    return r.json;
  }

  private async readPR(n: number): Promise<any> {
    const r = await this.api<any>(this.repoPath(`/pulls/${n}`));
    if (!r.ok || !r.json) fail('pr_unreadable');
    return r.json;
  }

  private validatePR(j: any, branch: string, candidateSha: string, baseSha: string): number {
    if (j.draft !== true || j.state !== 'open' || j.merged === true) fail('pr_not_open_draft');
    if (j.head?.ref !== branch || j.head?.sha !== candidateSha) fail('pr_head_mismatch');
    if (j.base?.ref !== this.baseBranch || j.base?.sha !== baseSha) fail('pr_base_mismatch');
    const fork = `${this.owner}/${this.repo}`.toLowerCase();
    for (const data of [j.head, j.base]) {
      if (typeof data.repo?.full_name !== 'string' || data.repo.full_name.toLowerCase() !== fork) fail('pr_repo_mismatch');
    }
    const n = j.number;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) fail('pr_number_invalid');
    return n;
  }

  private verifyTree(actual: Map<string, Leaf>, base: Map<string, Leaf>, expected: Map<string, string>): void {
    if (actual.size !== base.size) fail('tree_verify_failed');
    for (const [path, before] of base) {
      const after = actual.get(path);
      if (!after || after.sha !== (expected.get(path) ?? before.sha) || after.mode !== before.mode || after.type !== before.type) fail('tree_verify_failed');
    }
  }

  private async readRef(branch: string): Promise<string | null> {
    const r = await this.api<any>(this.repoPath(`/git/ref/heads/${encodeBranch(branch)}`));
    if (r.status === 404) return null;
    if (!r.ok || !r.json || r.json.ref !== `refs/heads/${branch}` || r.json.object?.type !== 'commit' || typeof r.json.object?.sha !== 'string' || !HEX40.test(r.json.object.sha)) fail('ref_unreadable');
    return r.json.object.sha;
  }

  async publishCandidate(input: PublishCandidateInput): Promise<PublishCandidateResult> {
    try {
      if (input.write !== true) fail('write_required');
      if (!this.#token) fail('token_required');
      if (typeof input.key !== 'string' || input.key.trim().length === 0) fail('key_invalid');
      if (typeof input.title !== 'string' || input.title.trim().length === 0 || typeof input.body !== 'string') fail('title_invalid');
      if (typeof input.baseSha !== 'string' || !HEX40.test(input.baseSha)) fail('basesha_invalid');
      if (!Array.isArray(input.files) || input.files.length === 0) fail('files_invalid');
      const ms = this.upstream.toLowerCase() === 'vercel/ms';
      const date = this.upstream.toLowerCase() === DATE_UPSTREAM && this.destination === DATE_FORK &&
        input.baseSha === DATE_REVISION && input.files.length === DATE_FILES.length;
      if (!ms && !date) fail('publication_target_not_authorized');
      const allowedPaths = ms ? ['src/index.ts', 'src/parse.test.ts'] : DATE_FILES;
      const paths = new Set<string>();
      const expected = new Map<string, string>();
      for (const f of input.files) {
        if (!f || typeof f.path !== 'string' || !safeRelPath(f.path)) fail('filepath_invalid');
        if (!allowedPaths.includes(f.path)) fail('filepath_not_authorized');
        if (typeof f.content !== 'string') fail('filecontent_invalid');
        if (paths.has(f.path)) fail('filepath_duplicate');
        paths.add(f.path);
        expected.set(f.path, gitBlobSha(f.content));
      }

      await this.verifyTokenOwner();
      if ((await this.readBase()) !== input.baseSha) fail('main_moved');

      // Base commit and tree
      const baseCommit = await this.readCommit(input.baseSha);
      const baseTree = await this.readTree(baseCommit.tree);

      // Candidate paths must exist as ordinary blobs
      for (const p of paths) {
        const leaf = baseTree.get(p);
        if (!leaf) fail('path_missing_in_base');
        if (leaf.mode !== '100644' && leaf.mode !== '100755') fail('base_mode_invalid');
      }

      // Effective changes
      let changes = 0;
      for (const [p, exp] of expected) {
        const leaf = baseTree.get(p)!;
        if (leaf.sha !== exp) changes++;
      }
      if (changes === 0) fail('no_effective_changes');

      // Deterministic branch
      const orderedFiles = input.files.map(({ content, path }) => ({ content, path }))
        .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      // Fixed property order preserves candidate identifiers across machines and retries.
      const key = JSON.stringify({ baseSha: input.baseSha, files: orderedFiles, key: input.key });
      const branch = 'falsegreen/candidate-' + createHash('sha256').update(key).digest('hex');
      const refPath = `refs/heads/${branch}`;

      // Recheck the base before any mutation
      if ((await this.readBase()) !== input.baseSha) fail('main_moved');

      // Existing branch?
      let candidateSha = await this.readRef(branch);
      let reused = candidateSha !== null;

      if (candidateSha === null) {
        // Existing PR without ref -> reject
        const prs0 = await this.listPRs(branch);
        if (prs0.length > 0) fail('pr_without_branch');

        // Create tree
        const ct = await this.api<any>(this.repoPath('/git/trees'), {
          method: 'POST',
          body: { base_tree: baseCommit.tree, tree: input.files.map(f => ({ path: f.path, mode: baseTree.get(f.path)!.mode, type: 'blob', content: f.content })) },
        });
        if (!ct.ok || !ct.json || typeof ct.json.sha !== 'string' || !HEX40.test(ct.json.sha)) fail('tree_create_failed');
        const newTreeSha = ct.json.sha;

        // Verify the created tree before referencing it.
        this.verifyTree(await this.readTree(newTreeSha), baseTree, expected);

        // Re-read the base before commit
        if ((await this.readBase()) !== input.baseSha) fail('main_moved');

        // Create commit
        const cc = await this.api<any>(this.repoPath('/git/commits'), {
          method: 'POST',
          body: { message: input.title, tree: newTreeSha, parents: [input.baseSha] },
        });
        if (!cc.ok || !cc.json || typeof cc.json.sha !== 'string' || !HEX40.test(cc.json.sha)) fail('commit_create_failed');
        const createdSha: string = cc.json.sha;
        candidateSha = createdSha;

        const vc = await this.readCommit(createdSha);
        if (vc.tree !== newTreeSha || vc.parents.length !== 1 || vc.parents[0] !== input.baseSha) fail('commit_verify_failed');

        // Re-read the base before ref write
        if ((await this.readBase()) !== input.baseSha) fail('main_moved');

        // Reconcile ambiguous create responses through the ref; never force an update.
        let createSucceeded = false;
        try {
          const cr = await this.api(this.repoPath('/git/refs'), { method: 'POST', body: { ref: refPath, sha: candidateSha } });
          createSucceeded = cr.ok;
        } catch { /* verify the actual ref below */ }
        const actual = await this.readRef(branch);
        if (!actual) fail('branch_create_failed');
        if (!createSucceeded || actual !== candidateSha) reused = true;
        candidateSha = actual;
      }

      // The same content and exact parent are required for both new and reused branches.
      const candidateCommit = await this.readCommit(candidateSha);
      if (candidateCommit.parents.length !== 1 || candidateCommit.parents[0] !== input.baseSha) fail('branch_parent_mismatch');
      this.verifyTree(await this.readTree(candidateCommit.tree), baseTree, expected);

      // Recheck the base and branch
      if ((await this.readBase()) !== input.baseSha) fail('main_moved');
      if (await this.readRef(branch) !== candidateSha) fail('branch_verify_failed');

      // Reconcile an existing PR (including a concurrent create) before returning.
      let prs = await this.listPRs(branch);
      if (prs.length === 0) {
        if (await this.readBase() !== input.baseSha || await this.readRef(branch) !== candidateSha) fail('head_moved');
        try {
          await this.api(this.repoPath('/pulls'), { method: 'POST', body: { title: input.title, body: input.body, head: branch, base: this.baseBranch, draft: true } });
        } catch { /* verify through the fresh list below */ }
        prs = await this.listPRs(branch);
      } else reused = true;
      if (prs.length !== 1) fail('pr_not_unique');
      const prNumber = this.validatePR(prs[0], branch, candidateSha, input.baseSha);
      if (this.validatePR(await this.readPR(prNumber), branch, candidateSha, input.baseSha) !== prNumber) fail('pr_mismatch');
      if (await this.readBase() !== input.baseSha || await this.readRef(branch) !== candidateSha) fail('head_moved');

      return {
        branch, sha: candidateSha, pullRequest: prNumber,
        prUrl: `https://github.com/${this.owner}/${this.repo}/pull/${prNumber}`,
        reused,
      };
    } catch (e) { if (e instanceof GitHubForkError) throw e; sanitize(e); }
  }

  async verifyCandidate(input: VerifyCandidateInput): Promise<VerifyCandidateResult> {
    const c = input.candidate;
    if (!c || typeof c.branch !== 'string' || !/^falsegreen\/candidate-[0-9a-f]{64}$/.test(c.branch) || typeof c.sha !== 'string' || !HEX40.test(c.sha) || !Number.isSafeInteger(c.pullRequest) || c.pullRequest < 1) fail('candidate_invalid');
    if (!input.sonar || typeof input.taskId !== 'string' || input.taskId.trim() === '') fail('sonar_invalid');
    if (typeof input.checkName !== 'string' || input.checkName.trim() === '' || typeof input.checkApp?.slug !== 'string' || !/^[a-z0-9-]+$/.test(input.checkApp.slug) || !Number.isSafeInteger(input.checkApp.id) || input.checkApp.id < 1) fail('check_invalid');
    if (c.prUrl !== `https://github.com/${this.owner}/${this.repo}/pull/${c.pullRequest}`) fail('pr_url_mismatch');

    await this.verifyForkRepo();
    const baseSha = await this.readBase();
    const commit = await this.readCommit(c.sha);
    if (commit.parents.length !== 1 || commit.parents[0] !== baseSha) fail('candidate_parent_mismatch');

    const currentHead = async (): Promise<string> => {
      if (await this.readBase() !== baseSha) fail('main_moved');
      const pr = await this.readPR(c.pullRequest);
      if (this.validatePR(pr, c.branch, c.sha, baseSha) !== c.pullRequest) fail('pr_mismatch');
      const sha = await this.readRef(c.branch);
      if (sha !== c.sha) fail('head_moved');
      return sha;
    };
    await currentHead();
    const initialCheck = await this.readSuccessfulCheck(input);
    let sonar: VerifyGateResult;
    try {
      sonar = await input.sonar.verifyGate({ taskId: input.taskId, sha: c.sha, pullRequest: String(c.pullRequest), currentHead });
    } catch { fail('sonar_verification_failed'); }
    if (sonar.gate?.status !== 'OK' || sonar.sha !== c.sha || sonar.pullRequest !== String(c.pullRequest) || sonar.taskId !== input.taskId || typeof sonar.analysisId !== 'string' || sonar.analysisId.length === 0) fail('sonar_gate_failed');
    await currentHead();
    const check = await this.readSuccessfulCheck(input);
    if (check.id !== initialCheck.id) fail('check_run_stale');
    await currentHead();
    return { sha: c.sha, pullRequest: c.pullRequest, checkRun: check, sonar };
  }

  private async readSuccessfulCheck(input: VerifyCandidateInput): Promise<CheckRunEvidence> {
    const { candidate: c, checkName, checkApp } = input;
    const params = new URLSearchParams({ check_name: checkName, filter: 'latest', per_page: '100' });
    const r = await this.api<any>(this.repoPath(`/commits/${c.sha}/check-runs?${params}`));
    if (!r.ok || !r.json) fail('check_runs_unreadable');
    const { total_count, check_runs } = r.json;
    if (!Array.isArray(check_runs) || total_count !== check_runs.length || total_count > 100) fail('check_runs_invalid');
    const matched = check_runs.filter((run: any) => run?.name === checkName && run?.app?.id === checkApp.id && run?.app?.slug === checkApp.slug);
    if (matched.length !== 1) fail('check_run_ambiguous');
    const run = matched[0];
    if (!Number.isSafeInteger(run.id) || run.id < 1 || run.status !== 'completed' || run.conclusion !== 'success' || run.head_sha !== c.sha) fail('check_run_failed');
    if (run.pull_requests !== undefined && (!Array.isArray(run.pull_requests) || (run.pull_requests.length > 0 && !run.pull_requests.some((pr: any) => pr?.number === c.pullRequest)))) fail('check_pr_mismatch');
    return { id: run.id, name: checkName, status: run.status, conclusion: run.conclusion, headSha: c.sha, app: { slug: checkApp.slug, id: checkApp.id } };
  }
}
