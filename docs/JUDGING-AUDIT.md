# WeMakeDevs Night Shift — Judging Audit

> **Historical snapshot.** Written against `252e67a`, before PR #6 and PR #7 were combined. Counts, "in progress" notes and open actions below describe that moment and are out of date. [The submission page](SUBMISSION.md) has the current results.

**Audited revision:** `main` `252e67a5f2a8dc417d3629b6acccf894e67eb0fc`  
**Audit date:** Dec 23, 2026 (IST)  
**Cost policy:** `$0.00` spent (free-tier Groq routes + local Ollama `gemma4:12b-mlx`; zero paid inference)

This audit evaluates the actual, verified state of FalseGreen against the official Night Shift judging criteria retained in the project handoff. It avoids speculative scores and separates **proven facts** from **remaining weaknesses / open items**.

---

## 1. Tirion and SonarQube (25 pts)

**What is proven:**
- **Tirion at runtime & development:** Supervised headless Tirion (`v0.5.0.983+a793bae22837`) proposes JSON regression tests and scoped refactors; development receipts are tracked in `runs/evidence/tirion-development.json` and `runs/evidence/tirion-campaign-development.json` (including failed/truncated drafts honestly preserved).
- **SonarQube Cloud `main` gate:** Passing (`OK`) on exact `main` revision `252e67a5f2a8dc417d3629b6acccf894e67eb0fc` (`analysisId: 3f5d1456-1cb7-43c9-8e13-837a9382c833`, `2026-12-23T01:16:18+0000`, `0` open issues, `0` hotspots to review, all 5 gate conditions `OK`). Earlier SonarCloud findings (`tssecurity:S8707`, `typescript:S8786`, `S3923`) were resolved at root cause with zero `NOSONAR` suppressions.
- **Strict candidate-gate enforcement:** `src/sonar.ts` blocks acceptance when PR-specific quality gates are failed, missing, stale, or mismatched to candidate SHA.

**Remaining weaknesses:**
- **4 `iamkun/dayjs` PRs verified on SonarQube Cloud Free:** Public fork `vinayaksonthalia/dayjs` (`vinayaksonthalia_dayjs`, main branch `falsegreen/base-eafca5b` at `eafca5bd`) has baseline `98.6%` LCOV coverage (`analysisId: 798188e0-c017-484e-9ee8-407c0fb1420e`), and **all 4 fork-only draft PRs (`#1`–`#4`)** passed GitHub Actions, SonarCloud CE tasks (`SUCCESS`), exact-SHA PR analysis, `98.6%` LCOV coverage, `0` new violations, and **Quality Gate `OK`** (`runs/evidence/dayjs-sonarcloud-verified.json`). Pure-test-addition scope (`new_lines_to_cover: 0`) is honestly disclosed.
- **PR #6 (`fix/linux-worker-tempdir`) integrated locally:** adds Linux confined `TMPDIR: home`, Groq strict `json_schema` response enforcement (`200 OK` / `validSchema: true` verified live across `openai/gpt-oss-20b`, `openai/gpt-oss-120b`, and `qwen/qwen3.8-27b`), leak-free `src/challenger-feedback.ts`, expanded `differenceInDays` clock-unit probes, and abort-safe `60s` same-route rate-limit waits.
- **Public `date-and-time#1` source refactor verified on SonarQube Cloud Free:** `vinayaksonthalia/date-and-time` (`master` baseline `8ca4e2f`: `99.4%` LCOV, `4` open `typescript:S7767` incl. `AaKXKrRLn2ozlmCDaIxo` at `src/parser.ts:303`). Draft PR `#1` (`bc0ca89`) passed GH Actions + SonarCloud (**`gate: OK` `6/6`**, **`new_coverage: 100.0%`**, `99.4%` overall LCOV, **`0` PR `S7767`/total issues**, `2,509` tests). Master issue `AaKXKrRLn2ozlmCDaIxo` remains `OPEN` until merged and re-scanned on `master` (`runs/evidence/date-and-time-sonarcloud-verified.json`).
- **1-command offline verifier (`npm run verify:evidence`):** **DONE locally** (`scripts/verify-evidence.mjs`, `test/verify-evidence.test.ts` `3/3` pass, updating to **`12/12`** receipts with `date-and-time-sonarcloud-verified.json`).
- **Judge-first `README.md` & PR #6 merge:** **DONE locally** (`npm test` `131/131` pass, zero conflict markers, uncommitted).
- **Remaining pending Cloud PR evidence:** Only the `8` `date-fns` locally accepted wins and `vinayaksonthalia/ms/pull/1` (test-only) still lack PR-specific SonarQube Cloud checks.
- **3rd-tier fallback (`qwen/qwen3.8-27b`):** Hit `1` `worker_failed` in `qualifying-6h-v2-20261223`, then **succeeded and killed the mutation** on live failover attempt 3 during the fresh `demo:plug-test` rerun (`runs/evidence/plug-test-rerun-20261223.json`).

---

## 2. Omega (25 pts)

**What is proven:**
- Uses only published `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` (`1.8.3`).
- Two genuinely separate Omega executions per candidate: **Investigator** (`strengthen` / `relevant_survivor`) and **Independent Verifier** (`accept-tests` / `local_assertion_verified`) using local Ollama `gemma4:12b-mlx` (`25` calls, `36,850` in / `604` out tokens during `qualifying-6h-v2-20261223`).
- Durable checkpoints, atomic writes, process locks, replay verification, and fresh-process `SIGKILL` crash recovery (`runs/live-millisecond-plug/` and reproducible `npm run verify:checkpoint`).

**Remaining weaknesses:**
- `qualifying-6h-v2-20261223` raw checkpoints still carry `outcome: "deferred"` even when `verifier.decision === "accept-tests"` (preserved intentionally without rewriting history). The report presentation fix is **DONE locally** (`src/report.ts`, `test/report.test.ts` `6/6` pass, `runs/qualifying-6h-v2-report-v2.html` `6.1 MB` — cleanly separating `Locally verified (Cloud pending): 4` vs `Unsuccessful / Deferred: 18` with 4 discovery cards & live failover badges; original `morning-report.html` SHA-256 unchanged: `82d7f6dd4e0cda48a28887359a85af7c05eba1901f80e972da9ffb63e0bc268a`).
- **`npm run verify:checkpoint`:** **DONE locally** (fresh `SIGKILL` hard-kill + resume passed in isolated `runs/checkpoint-vg9qo3`, zero repeated steps).
- **Fresh `demo:plug-test` rerun (`runs/verify-plug-rerun-20261223`):** **DONE locally — PASS (exit `0`, `1m39s`)** after fixing a real 3-tier failover ping-pong bug in `src/workflow.ts:137` (`previousWorkers` array, uncommitted; `npm test` `116/116` pass). Verified live failover `gpt-oss-20b` → `gpt-oss-120b` → `qwen/qwen3.8-27b` AND `SIGKILL` recovery (`killPid: 76308` → `restartPid: 77195`, `completedWorkRepeated: false`, `protectedPatchPreserved: true`, `outcome: "tests-improved"`). Receipt: `runs/evidence/plug-test-rerun-20261223.json`.

---

## 3. Sponsor Integration (20 pts)

**What is proven:**
- Real end-to-end integration of all three sponsor pillars: **Tirion** (supervised worker + development drafts), **Omega** (independent Investigator/Verifier + durable workflow journal), and **SonarQube Cloud** (real baseline findings + passing `main` quality gate + strict candidate-gate adapter).
- Live 3-tier zero-cost Groq failover verified during the 6h+ campaign (`17` `provider_unavailable` events seamlessly routed from `openai/gpt-oss-20b` → `openai/gpt-oss-120b`, directly producing accepted wins on `duration-150-8b6316122e` and `customparseformat-18-056ffb297d`).

**Remaining weaknesses:**
- Draft PRs `ms#1` and `date-and-time#1` have `0` GitHub checks and no PR-level Sonar task at capture.
- Sponsor feedback form is drafted (`docs/SUBMISSION.md`) but not yet submitted.

---

## 4. Real-World Trust (20 pts)

**What is proven:**
- **Single continuous 6h+ qualifying run:** `runs/qualifying-6h-v2-20261223` ran **`6.11h` campaign / `6.30h` wall-clock including baseline** (`0` macOS sleep events, `22/22` completed, `$0.00` spent), producing **4** newly verified `iamkun/dayjs` regression tests across `378` official IANA zones (`calendar` `335/378`, `duration`/`utc`/`customParseFormat` `378/378`).
- **Cumulative genuine results:** **14** unique locally accepted `accept-tests` improvements across **4** real open-source repos (`8` `date-fns`, `4` `iamkun/dayjs`, `1` `vercel/ms`, `1` `date-and-time`), with prior failures honestly disclosed (`overnight-aggregate`, `followup-aggregate`, `falsegreen-nightshift-6h-run`, and Jest 22.4.4 stop on `qualifying-6h-20261223`).
- Strict prompt hygiene (no witness/held-out leakage), symlink/path-traversal containment, `0` secrets committed, and raw `runs/` kept gitignored.
- **No fabricated claims:** Local `accept-tests` is explicitly distinguished from SonarQube Cloud acceptance.

**Remaining weaknesses:**
- **Historical PRs `#1`, `#2`, `#3`** on `vinayaksonthalia/proofshift`: **CLOSED as superseded** by `main` (`252e67a`; PRs `#4` and `#5` remain `MERGED`).
- Any separate teammate 6h run artifacts are not yet reconciled into this checkout.
- Repository `vinayaksonthalia/proofshift` is still **`PRIVATE`** (must be made public before submission).

---

## 5. Demo & Submission Readiness (10 pts)

**What is proven:**
- `README.md`, `LICENSE` (ISC), `docs/ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`, `docs/DEMO.md` (2:50 script), `docs/SUBMISSION.md`, `.env.example`, and field-allowlisted `runs/evidence/` receipts are all present and updated locally to `252e67a`.
- Standalone responsive HTML morning reports exist: preserved original (`runs/qualifying-6h-v2-20261223/morning-report.html`, SHA-256 `82d7f6dd4e0cda48a28887359a85af7c05eba1901f80e972da9ffb63e0bc268a`) and enhanced v2 highlight report (`runs/qualifying-6h-v2-report-v2.html`, `6.1 MB`, **DONE locally**; headless browser visual screenshot check in progress by `@workload-prep`).

**Remaining open actions:**
1. Verify `npm run verify:evidence` reports **`12/12`** PASS after `date-and-time-sonarcloud-verified.json` check lands.
2. Reconcile any separate teammate 6h run artifacts.
3. Review, commit, and push local updates (including PR #6 integration, `src/workflow.ts`, `src/report.ts`, tests, docs, sanitized receipts — `0` commits/pushes made yet).
4. Toggle `vinayaksonthalia/proofshift` visibility from **`PRIVATE`** to public.
5. Record and attach the **≤2:45 demo video** (`docs/DEMO.md`).
6. Submit the **feedback form** (Tirion & Omega feedback).
7. Confirm SonarQube Cloud gate on the **exact final submitted `main` SHA**.
