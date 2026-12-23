# Candidate-Specific SonarQube Cloud Verification Plan

> **Status update (Dec 23, 2026):** All **4 `iamkun/dayjs` fork-only draft PRs (`#1`–`#4`)** on `vinayaksonthalia/dayjs` (`vinayaksonthalia_dayjs`, main branch `falsegreen/base-eafca5b`) have now been **analyzed and verified by SonarQube Cloud Free** with `98.6%` imported Jest LCOV coverage, `0` new violations, `SUCCESS` CE tasks, exact head SHA binding, and **Quality Gate `OK`**! See [`runs/evidence/dayjs-sonarcloud-verified.json`](../runs/evidence/dayjs-sonarcloud-verified.json). **Everything below this note is a historical snapshot written before those PRs were opened.** Its "pending", "awaiting approval" and unchecked items were true then and are out of date now.

Status: **Local verification controls proven; external fork/PR/SonarCloud actions awaiting explicit user approval.**  
Base repository state: `vinayaksonthalia/proofshift` (`main` at `252e67a`).  
Zero external GitHub forks, branches, PRs, or SonarCloud projects were created or modified while preparing this document.

---

## 1. What Is Already Proven Locally

### A. Four Qualifying `iamkun/dayjs` Test-Strengthening Improvements (`runs/qualifying-6h-v2-20261223`)

All four candidates are pinned to `iamkun/dayjs` revision `eafca5bdac745f320844a546011db445d2458af8`, triggered real `SonarJS ESLint 4.2.3` `sonarjs/cognitive-complexity` findings, passed independent local mutation/holdout/replay verification, and received `verifier.decision = "accept-tests"` (`local_assertion_verified`). **All four remain `Cloud acceptance: pending`** (`outcome: "deferred"`).

| Candidate ID | SonarJS Finding | Changed File (Test-Only) | Patch SHA-256 | Patch Size | Worker Route | Local Verdicts |
| --- | --- | --- | --- | ---: | --- | --- |
| `duration-151-f365171fb5` | `src/plugin/duration/index.js:61` | `test/plugin/duration.test.js` | `24acaa6d1617841c99db4f34d736805182c7fd858845e54d3c3a57204c250d7b` | 406 B | `openai/gpt-oss-20b` (att 1) | `survived` → `killed` → `killed` → `killed` → `accept-tests` |
| `duration-150-8b6316122e` | `src/plugin/duration/index.js:61` | `test/plugin/duration.test.js` | `ab4d2f98b696da94a75d6a5ec59b5b5df4f7ba55612d9b54c4895a02c0ca29ae` | 411 B | `gpt-oss-20b` 429 → `gpt-oss-120b` (att 2–3) | `survived` → `killed` → `killed` → `killed` → `accept-tests` |
| `utc-89-26d3671884` | `src/plugin/utc/index.js:72` | `test/plugin/utc.test.js` | `3402fa2a4af46fb3a11bc83080c0250bf875be83857287f673f9b4d37a765254` | 432 B | `openai/gpt-oss-20b` (att 1) | `survived` → `killed` → `killed` → `killed` → `accept-tests` |
| `customparseformat-18-056ffb297d` | `src/plugin/customParseFormat/index.js:46` | `test/plugin/customParseFormat.test.js` | `564ab36f567e908d6e41072fe15cddb346c8bffcbbf1529b0e5273fd08732f08` | 694 B | `gpt-oss-20b` 429 → `gpt-oss-120b` (att 3) | `survived` → `killed` → `killed` → `killed` → `accept-tests` |

**Important finding:** All 4 patches are **pure test additions** under `test/plugin/*.test.js` (`onlyTestFiles: true`). They do **not** modify production code under `src/plugin/`.

### B. Existing Fork Draft PR Status (Read-Only Reference)

Previously opened fork-only draft PRs (`vinayaksonthalia/ms#1` and `vinayaksonthalia/date-and-time#1`) do **not** currently have PR-specific SonarCloud analysis evidence (`githubCheckCount: 0`, `sonarPullRequestListed: false`, `sonarTaskCount: 0` in prior receipts). Their existence does **not** prove PR-level SonarCloud verification for `dayjs` either.

### C. Local Verification Gate Controls (`src/sonar.ts` & `test/sonar.test.ts`)

`node --test test/sonar.test.ts` passed **8/8 tests (0 failed, 96.3 ms)**:

1. `baseline pins exact analysis and normalizes issue and new-code measures`
2. `baseline paginates and rejects a concurrent change in latest analysis`
3. `baseline rejects mismatched issue keys, projects, path traversal and incomplete paging`
4. `branch baseline accepts missing coverage and gate NONE with actual evidence`
5. `branch verification requires success task, exact latest SHA and same analysis ID`
6. `PR verification binds current component task and commit before and after pinned gate`
7. `verification rejects stale GitHub head before API calls and after gate`
8. `Cloud origin and scoped filters reject injection; network errors are sanitized`

Additional read-only offline probe executed against `SonarCloud` in `src/sonar.ts` (using mocked `fetch`, zero network calls):

| Case | Observed Behavior |
| --- | --- |
| **Failed** quality gate (`status: "ERROR"`, `new_coverage: 0.0 < 80`) | Returned `{ gateStatus: "ERROR", analysisId, sha }` so callers refuse acceptance (`gate.status !== "OK"`). |
| **Missing** quality gate `status` field | Rejected: `Invalid quality gate response` |
| **Missing** PR in SonarCloud (`/api/project_pull_requests/list` empty) | Rejected: `Pull request not found` |
| **Stale / mismatched** PR commit SHA | Rejected: `Pull request SHA mismatch` |
| **Concurrent** PR analysis change mid-verification | Rejected: `Pull request changed during verification` |
| **Missing** coverage measure on baseline | Returned `{ gate: "NONE", measures: { violations: "0" } }` honestly without fabricating coverage. |

---

## 2. How SonarCloud Verifies Test-Only PRs vs Refactor PRs

- **Test-only PRs** (all 4 `dayjs` patches): SonarCloud can verify that the PR head SHA was analyzed (`analysisId`), no new bugs/vulnerabilities/code smells were introduced, and the configured quality gate returned `OK`. However, **adding a test alone cannot close a SonarCloud `sonarjs/cognitive-complexity` issue or prove coverage improvement** unless the repository actually uploads LCOV/coverage reports and configures a coverage-based quality gate condition on new code.
- **Refactor PRs** (source edits under `src/`): SonarCloud verifies both the passing quality gate (`OK`) bound to the exact PR head SHA **and** that the targeted issue is resolved without introducing new issues or regressions, alongside preserved behavioral tests.
- ProofShift's verifier strictly distinguishes **local test acceptance (`verifier.decision === "accept-tests"`, Cloud pending)** from **SonarQube Cloud PR acceptance (`verified-refactor` / `tests-improved` backed by `SonarCloud.verifyGate()`)**.

---

## 3. Exact External Execution Plan (Awaiting User Approval — None Executed)

Once explicitly approved by the user:

1. **Fork target repo:** Fork `iamkun/dayjs` to `vinayaksonthalia/dayjs` (keep fork pinned to base `eafca5bdac745f320844a546011db445d2458af8`). Do **not** open PRs against upstream `iamkun/dayjs`.
2. **Bind free SonarCloud project:** Create/import `vinayaksonthalia_dayjs` on SonarCloud Free Tier, configure coverage upload (Jest `--coverage` → `coverage/lcov.info`) only if coverage-delta verification is desired, and verify automatic PR analysis or GitHub Actions scan is enabled on the fork.
3. **Publish draft PRs (fork-only):** Using `GitHubFork` (`src/github.ts`), create one branch and one **draft PR** per verified patch (4 draft PRs total, or 1 combined draft PR if preferred):
   - Verify each patch touches **only** its expected `test/plugin/*.test.js` file and matches the recorded SHA-256 above.
   - Verify `baseSha === "eafca5bdac745f320844a546011db445d2458af8"` and `headSha` matches the pushed commit.
4. **Verify PR-specific SonarCloud analysis:** After SonarCloud finishes each PR CE task, run `SonarCloud.verifyGate({ taskId, sha: headSha, currentHead, pullRequest: String(prNumber) })` and require:
   - `task.status === "SUCCESS"` and `task.type === "REPORT"`
   - Exact `componentId` / `analysisId` / `headSha` match before **and** after reading the gate
   - `gate.status === "OK"` (reject `ERROR`, `WARN`, `NONE`, or missing status)
5. **Persist sanitized receipts:** Record `{ repository, pullRequest, headSha, taskId, analysisId, gateStatus, conditions, githubCheckRunId }` in `runs/evidence/` — never commit raw tokens, logs, or prompts.

---

## 4. Approval & Blocker Checklist

- [ ] User approves forking `iamkun/dayjs` → `vinayaksonthalia/dayjs`
- [ ] User approves creating/binding free SonarCloud project `vinayaksonthalia_dayjs`
- [ ] User confirms `GITHUB_TOKEN` scope (currently `false` in `.env` — only required if publishing PRs via `src/github.ts`)
- [ ] User approves opening fork-only draft PRs for the 4 verified `test/plugin/*.test.js` patches
- [ ] Confirm whether coverage upload (`lcov.info`) is configured on the fork, otherwise document honestly that SonarCloud checks quality gate/issues on the test-only PR without claiming automated issue closure or coverage delta
