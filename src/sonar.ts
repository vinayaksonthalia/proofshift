export interface BaselineIssue {
  key: string;
  rule: string;
  message: string;
  path: string;
  line?: number;
  severity?: string;
  status: string;
}

export interface QualityGateCondition {
  metricKey: string;
  status: string;
  actualValue?: string;
  comparator?: string;
  errorThreshold?: string;
  warningThreshold?: string;
  periodIndex?: number;
}

export interface QualityGate {
  status: "OK" | "WARN" | "ERROR" | "NONE";
  conditions: QualityGateCondition[];
  ignoredConditions?: boolean;
}

export interface BaselineOptions {
  branch?: string;
  sha: string;
  issueKey?: string;
}

export interface BaselineResult {
  analysisId: string;
  sha: string;
  issues: BaselineIssue[];
  measures: Record<string, string>;
  gate: QualityGate;
}

export interface VerifyGateOptions {
  taskId: string;
  sha: string;
  currentHead: () => Promise<string>;
  branch?: string;
  pullRequest?: string;
}

export interface VerifyGateResult {
  taskId: string;
  analysisId: string;
  sha: string;
  gate: QualityGate;
  branch?: string;
  pullRequest?: string;
}

type Json = Record<string, unknown>;

const HOSTS = ["https://sonarcloud.io", "https://sonarqube.us"] as const;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ISSUES = 10_000;
const METRICS = ["coverage", "new_coverage", "duplicated_lines_density", "new_duplicated_lines_density", "violations", "new_violations"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0 || CONTROL_CHARS.test(value)) {
    return undefined;
  }
  return value;
}

function normalizeSha(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/i.test(value)) {
    throw new Error("Invalid commit SHA");
  }
  return value.toLowerCase();
}

function normalizeHost(hostUrl: string | undefined): string {
  const raw = hostUrl === undefined ? HOSTS[0] : hostUrl;
  if (typeof raw !== "string") throw new Error("Invalid host URL");
  const withSlash = raw.endsWith("/") ? raw.slice(0, -1) : raw;
  if (!(HOSTS as readonly string[]).includes(withSlash)) {
    throw new Error("Invalid host URL");
  }
  return withSlash;
}

function validateProjectKey(value: unknown): string {
  const key = nonEmptyString(value);
  if (key === undefined || key.includes(",") || key.trim() !== key) throw new Error("Invalid project key");
  return key;
}

function validateId(value: unknown, message: string): string {
  const id = nonEmptyString(value);
  if (id === undefined || id.includes(",") || id.trim() !== id) throw new Error(message);
  return id;
}

function validateKeyFilter(value: unknown): string {
  const key = nonEmptyString(value);
  if (key === undefined || key.includes(",") || key.trim() !== key) throw new Error("Invalid issue filter");
  return key;
}

function validateOptionalRef(value: unknown, message: string): string | undefined {
  if (value === undefined) return undefined;
  const ref = nonEmptyString(value);
  if (ref === undefined || ref.includes(",") || ref.trim() !== ref) throw new Error(message);
  return ref;
}

function validatePath(projectKey: string, component: unknown): string {
  if (typeof component !== "string" || component.length === 0) {
    throw new Error("Invalid issue component");
  }
  const prefix = `${projectKey}:`;
  if (component === projectKey) return "";
  if (!component.startsWith(prefix)) throw new Error("Invalid issue component");
  const path = component.slice(prefix.length);
  if (CONTROL_CHARS.test(path) || path.includes("\\") || /^[A-Za-z]:/.test(path) || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("Invalid issue path");
  }
  return path;
}

export class SonarCloud {
  readonly #projectKey: string;
  readonly #hostUrl: string;
  readonly #token?: string;
  readonly #fetchImpl: typeof fetch;

  constructor(opts: {
    projectKey: string;
    token?: string;
    hostUrl?: string;
    fetch?: typeof fetch;
  }) {
    this.#projectKey = validateProjectKey(opts.projectKey);
    this.#hostUrl = normalizeHost(opts.hostUrl);
    const token = opts.token;
    if (token !== undefined && (typeof token !== "string" || CONTROL_CHARS.test(token))) {
      throw new Error("Invalid token");
    }
    this.#token = token || undefined;
    this.#fetchImpl = opts.fetch ?? fetch;
  }

  async readBaseline(opts: BaselineOptions): Promise<BaselineResult> {
    const sha = normalizeSha(opts.sha);
    const branch = validateOptionalRef(opts.branch, "Invalid branch");
    const issueKey = opts.issueKey !== undefined ? validateKeyFilter(opts.issueKey) : undefined;
    const analysisId = await this.#requireLatestAnalysis(branch, sha);
    const issues = await this.#readIssues(branch, issueKey);
    const measures = await this.#readMeasures(branch);
    const gate = await this.#readGate(analysisId);
    await this.#requireLatestAnalysis(branch, sha, analysisId);
    return { analysisId, sha, issues, measures, gate };
  }

  async verifyGate(opts: VerifyGateOptions): Promise<VerifyGateResult> {
    const taskId = validateId(opts.taskId, "Invalid task ID");
    const sha = normalizeSha(opts.sha);
    const branch = validateOptionalRef(opts.branch, "Invalid branch");
    const pullRequest = validateOptionalRef(opts.pullRequest, "Invalid pull request");
    if (branch !== undefined && pullRequest !== undefined) {
      throw new Error("Branch and pull request are mutually exclusive");
    }
    await this.#checkHead(opts.currentHead, sha);
    const task = await this.#readCeTask(taskId);
    if (pullRequest !== undefined) {
      const before = await this.#readPullRequestScope(pullRequest, sha);
      if (task.componentId !== before.uuid) throw new Error("Task pull request mismatch");
      await this.#readCeComponent(before.uuid, task);
      const gate = await this.#readGate(task.analysisId);
      const after = await this.#readPullRequestScope(pullRequest, sha);
      if (after.uuid !== before.uuid || after.analysisDate !== before.analysisDate) {
        throw new Error("Pull request changed during verification");
      }
      await this.#readCeComponent(after.uuid, task);
      await this.#checkHead(opts.currentHead, sha);
      return { taskId, analysisId: task.analysisId, sha, gate, pullRequest };
    }
    await this.#requireLatestAnalysis(branch, sha, task.analysisId);
    const gate = await this.#readGate(task.analysisId);
    await this.#requireLatestAnalysis(branch, sha, task.analysisId);
    await this.#checkHead(opts.currentHead, sha);
    const result: VerifyGateResult = { taskId, analysisId: task.analysisId, sha, gate };
    if (branch !== undefined) result.branch = branch;
    return result;
  }

  async #checkHead(currentHead: () => Promise<string>, sha: string): Promise<void> {
    let head: string;
    try { head = await currentHead(); } catch { throw new Error("Current head read failed"); }
    if (normalizeSha(head) !== sha) throw new Error("Current head does not match expected SHA");
  }

  async #apiGet(path: string, params: URLSearchParams): Promise<Json> {
    const url = `${this.#hostUrl}${path}?${params.toString()}`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.#token !== undefined) headers.Authorization = `Bearer ${this.#token}`;
    let response: Response;
    try {
      response = await this.#fetchImpl(url, {
        method: "GET",
        headers,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Error("Request failed");
    }
    if (!response.ok) throw new Error("Request failed");
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error("Invalid response body");
    }
    if (!isRecord(body)) throw new Error("Invalid response body");
    return body;
  }

  async #requireLatestAnalysis(
    branch: string | undefined,
    sha: string,
    expectedId?: string,
  ): Promise<string> {
    const params = new URLSearchParams({ project: this.#projectKey, ps: "1" });
    if (branch !== undefined) params.set("branch", branch);
    const body = await this.#apiGet("/api/project_analyses/search", params);
    const analyses = body.analyses;
    if (!Array.isArray(analyses) || analyses.length === 0) throw new Error("No analysis found");
    const first = analyses[0];
    if (!isRecord(first)) throw new Error("No analysis found");
    const key = nonEmptyString(first.key);
    if (key === undefined || key.includes(",") || key.trim() !== key) throw new Error("Invalid analysis ID");
    if (normalizeSha(first.revision) !== sha) throw new Error("Analysis SHA mismatch");
    if (expectedId !== undefined && key !== expectedId) {
      throw new Error("Analysis changed during read");
    }
    return key;
  }

  async #readIssues(
    branch: string | undefined,
    issueKey: string | undefined,
  ): Promise<BaselineIssue[]> {
    const issues: BaselineIssue[] = [];
    const seen = new Set<string>();
    let page = 1;
    let total: number | undefined;
    while (true) {
      const params = new URLSearchParams({
        componentKeys: this.#projectKey,
        resolved: "false",
        p: String(page),
        ps: "100",
      });
      if (branch !== undefined) params.set("branch", branch);
      if (issueKey !== undefined) params.set("issues", issueKey);
      const body = await this.#apiGet("/api/issues/search", params);
      const paging = body.paging;
      if (!isRecord(paging)) throw new Error("Invalid issues response");
      const pageIndex = paging.pageIndex;
      const pageSize = paging.pageSize;
      const pagingTotal = paging.total;
      if (
        typeof pageIndex !== "number" || typeof pageSize !== "number" ||
        typeof pagingTotal !== "number" || !Number.isSafeInteger(pagingTotal) || pagingTotal < 0
      ) {
        throw new Error("Invalid issues response");
      }
      if (total === undefined) {
        total = pagingTotal;
        if (total > MAX_ISSUES) throw new Error("Issue count exceeds API limit");
      } else if (pagingTotal !== total) {
        throw new Error("Issues changed during read");
      }
      if (pageIndex !== page || pageSize !== 100) throw new Error("Invalid issues response");
      const rows = body.issues;
      const expectedCount = Math.min(100, total - (page - 1) * 100);
      if (!Array.isArray(rows) || rows.length !== expectedCount) throw new Error("Invalid issues response");
      for (const row of rows) {
        const issue = this.#projectIssue(row);
        if (issueKey !== undefined && issue.key !== issueKey) {
          throw new Error("Unexpected issue in filtered results");
        }
        if (seen.has(issue.key)) throw new Error("Duplicate issue in results");
        seen.add(issue.key);
        issues.push(issue);
      }
      if (issues.length === total) break;
      page += 1;
      if (page * 100 > MAX_ISSUES) throw new Error("Issue count exceeds API limit");
    }
    return issues;
  }

  #projectIssue(row: unknown): BaselineIssue {
    if (!isRecord(row)) throw new Error("Invalid issue row");
    const key = nonEmptyString(row.key);
    const rule = nonEmptyString(row.rule);
    const message = nonEmptyString(row.message);
    if (key === undefined || key.includes(",") || key.trim() !== key || rule === undefined || message === undefined) {
      throw new Error("Invalid issue row");
    }
    if (row.project !== this.#projectKey) throw new Error("Issue project mismatch");
    const path = validatePath(this.#projectKey, row.component);
    const rawStatus = nonEmptyString(row.issueStatus) ?? nonEmptyString(row.status);
    if (rawStatus === undefined || !["OPEN", "CONFIRMED", "REOPENED", "DEFERRED"].includes(rawStatus)) throw new Error("Invalid unresolved issue status");
    const issue: BaselineIssue = { key, rule, message, path, status: rawStatus };
    if (row.line !== undefined) {
      if (typeof row.line !== "number" || !Number.isSafeInteger(row.line) || row.line < 1) throw new Error("Invalid issue line");
      issue.line = row.line;
    }
    if (row.severity !== undefined) {
      const severity = nonEmptyString(row.severity);
      if (severity === undefined) throw new Error("Invalid issue severity");
      issue.severity = severity;
    }
    return issue;
  }

  async #readMeasures(branch: string | undefined): Promise<Record<string, string>> {
    const params = new URLSearchParams({
      component: this.#projectKey,
      metricKeys: METRICS.join(","),
    });
    if (branch !== undefined) params.set("branch", branch);
    const body = await this.#apiGet("/api/measures/component", params);
    const component = body.component;
    if (!isRecord(component)) throw new Error("Invalid measures response");
    const key = nonEmptyString(component.key);
    if (key !== this.#projectKey) throw new Error("Invalid measures component");
    if (branch !== undefined && component.branch !== undefined && component.branch !== branch) {
      throw new Error("Invalid measures component");
    }
    const rawMeasures = component.measures;
    if (!Array.isArray(rawMeasures)) throw new Error("Invalid measures response");
    const measures: Record<string, string> = {};
    for (const row of rawMeasures) {
      if (!isRecord(row)) throw new Error("Invalid measures response");
      const metric = nonEmptyString(row.metric);
      if (metric === undefined || !METRICS.includes(metric) || Object.hasOwn(measures, metric)) throw new Error("Invalid measures response");
      let value: string | undefined;
      if (typeof row.value === "string") value = row.value;
      if (value === undefined && isRecord(row.period) && typeof row.period.value === "string") {
        value = row.period.value;
      }
      if (value === undefined && Array.isArray(row.periods)) {
        for (const period of row.periods) {
          if (isRecord(period) && period.index === 1 && typeof period.value === "string") {
            value = period.value;
            break;
          }
        }
      }
      const actualValue = nonEmptyString(value);
      if (actualValue === undefined) throw new Error("Invalid measures response");
      measures[metric] = actualValue;
    }
    if (Object.keys(measures).length === 0) throw new Error("No measures found");
    return measures;
  }

  async #readGate(analysisId: string): Promise<QualityGate> {
    const params = new URLSearchParams({ analysisId });
    const body = await this.#apiGet("/api/qualitygates/project_status", params);
    const projectStatus = body.projectStatus;
    if (!isRecord(projectStatus)) throw new Error("Invalid quality gate response");
    const status = nonEmptyString(projectStatus.status);
    if (status !== "OK" && status !== "WARN" && status !== "ERROR" && status !== "NONE") throw new Error("Invalid quality gate response");
    const rawConditions = projectStatus.conditions;
    if (!Array.isArray(rawConditions)) throw new Error("Invalid quality gate response");
    const conditions = rawConditions.map((row): QualityGateCondition => {
      if (!isRecord(row)) throw new Error("Invalid quality gate response");
      const metric = nonEmptyString(row.metricKey);
      const conditionStatus = nonEmptyString(row.status);
      if (metric === undefined || conditionStatus === undefined || !["OK", "WARN", "ERROR", "NONE", "NO_VALUE"].includes(conditionStatus)) {
        throw new Error("Invalid quality gate response");
      }
      const condition: QualityGateCondition = { metricKey: metric, status: conditionStatus };
      if (row.actualValue !== undefined) {
        const value = nonEmptyString(row.actualValue);
        if (value === undefined) throw new Error("Invalid quality gate condition");
        condition.actualValue = value;
      }
      for (const name of ["comparator", "errorThreshold", "warningThreshold"] as const) {
        if (row[name] !== undefined) {
          const value = nonEmptyString(row[name]);
          if (value === undefined) throw new Error("Invalid quality gate condition");
          condition[name] = value;
        }
      }
      if (row.periodIndex !== undefined) {
        if (typeof row.periodIndex !== "number" || !Number.isSafeInteger(row.periodIndex) || row.periodIndex < 1) throw new Error("Invalid quality gate condition");
        condition.periodIndex = row.periodIndex;
      }
      return condition;
    });
    if (projectStatus.ignoredConditions !== undefined) {
      if (typeof projectStatus.ignoredConditions !== "boolean") throw new Error("Invalid quality gate response");
      return { status, conditions, ignoredConditions: projectStatus.ignoredConditions };
    }
    return { status, conditions };
  }

  async #readCeTask(taskId: string): Promise<{
    analysisId: string;
    id: string;
    componentId: string;
  }> {
    const body = await this.#apiGet("/api/ce/task", new URLSearchParams({ id: taskId }));
    const task = body.task;
    if (!isRecord(task)) throw new Error("Invalid task response");
    if (nonEmptyString(task.id) !== taskId) throw new Error("Task ID mismatch");
    const componentKey = nonEmptyString(task.componentKey);
    if (componentKey !== this.#projectKey) throw new Error("Task project mismatch");
    if (task.status !== "SUCCESS") throw new Error("Task not successful");
    if (task.type !== "REPORT") throw new Error("Invalid task type");
    const analysisId = validateId(task.analysisId, "Invalid task response");
    const componentId = validateId(task.componentId, "Invalid task response");
    return { id: taskId, analysisId, componentId };
  }

  async #readPullRequestScope(
    pullRequest: string,
    sha: string,
  ): Promise<{ uuid: string; analysisDate: string }> {
    const params = new URLSearchParams({ project: this.#projectKey });
    const body = await this.#apiGet("/api/project_pull_requests/list", params);
    const pullRequests = body.pullRequests;
    if (!Array.isArray(pullRequests)) throw new Error("Invalid pull request response");
    const matches = pullRequests.filter((row) => isRecord(row) && row.key === pullRequest);
    if (matches.length !== 1) throw new Error("Pull request not found");
    const row = matches[0];
    if (!isRecord(row)) throw new Error("Invalid pull request response");
    const commit = row.commit;
    if (!isRecord(commit)) throw new Error("Invalid pull request commit");
    if (normalizeSha(commit.sha) !== sha) throw new Error("Pull request SHA mismatch");
    const uuid = validateId(row.pullRequestUuidV1, "Invalid pull request response");
    const analysisDate = nonEmptyString(row.analysisDate);
    if (analysisDate === undefined || !Number.isFinite(Date.parse(analysisDate))) {
      throw new Error("Invalid pull request response");
    }
    return { uuid, analysisDate };
  }

  async #readCeComponent(
    uuid: string,
    task: { id: string; analysisId: string },
  ): Promise<void> {
    const body = await this.#apiGet("/api/ce/component", new URLSearchParams({ componentId: uuid }));
    const queue = body.queue;
    if (!Array.isArray(queue) || queue.length !== 0) throw new Error("Invalid task queue");
    const current = body.current;
    if (!isRecord(current)) throw new Error("Invalid component task response");
    if (current.id !== task.id) throw new Error("Task ID mismatch");
    if (current.componentId !== undefined && current.componentId !== uuid) throw new Error("Task component mismatch");
    const componentKey = nonEmptyString(current.componentKey);
    if (componentKey !== this.#projectKey) throw new Error("Task project mismatch");
    if (current.type !== "REPORT") throw new Error("Invalid task type");
    if (current.status !== "SUCCESS") throw new Error("Task not successful");
    if (nonEmptyString(current.analysisId) !== task.analysisId) {
      throw new Error("Task analysis mismatch");
    }
  }
}
