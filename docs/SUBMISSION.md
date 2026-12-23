# Night Shift submission draft

## FalseGreen

**What did your passing tests miss?**

FalseGreen is an overnight test-strengthening team. An Omega investigator starts from a real SonarQube Cloud or local SonarJS finding and reproduces a behavior change the existing tests let through. It hands the gap to Tirion to propose a regression test. A separate Omega verifier replays the experiment, checks the failure reason, and preserves the passing test on the original code. The morning report records the finding, mutant, tests, recovery, and the next review decision.

## Evidence available for review

- **Single continuous 6-hour+ qualifying run (`qualifying-6h-v2-20261223`):** Ran **`6.11h` campaign / `6.30h` wall-clock including baseline** (`2026-12-23T01:27:49.680Z` → `07:34:23.835Z`, **`0` macOS sleep events**), completing **`22/22`** candidates at **`$0.00` spent** with live 3-tier Groq failover (`openai/gpt-oss-20b` → `openai/gpt-oss-120b` → `qwen/qwen3.8-27b`). Produced **4** newly verified `iamkun/dayjs` improvements (`duration-151-f365171fb5`, `duration-150-8b6316122e`, `utc-89-26d3671884`, `customparseformat-18-056ffb297d`), **all 4 now verified with SonarQube Cloud Free PR quality gate `OK` and `98.6%` imported LCOV coverage** on fork `vinayaksonthalia/dayjs` (`#1`–`#4`). Official IANA zone baselines passed `335/378` (`calendar`), `378/378` (`duration`), `378/378` (`utc`), and `378/378` (`customParseFormat`). [Sanitized 6-hour receipt](../runs/evidence/qualifying-6h-v2-sanitized.json), [dayjs SonarCloud PR receipt](../runs/evidence/dayjs-sonarcloud-verified.json)
- **Second 6-hour+ run, on Linux (`qualifying-6h-linux`):** A separate unattended campaign ran for `6h 43m` (`2026-12-23T04:39:18.714Z` → `11:22:52.582Z`) in a single process and completed `20` of its `47` planned cases. The verifier accepted five `dayjs` tests. Of the rest, the library's own tests already caught four, the agents declined six, and Tirion did not solve five, each of which hit the free Groq limit at least once. Two of the five accepted tests (`duration-150`, `customparseformat-18`) repeat cases from the first run, so only three are new. All five have no Cloud PR from this run. [Timestamped log](../runs/evidence/qualifying-6h-linux.json)
- **Cumulative verified improvements (`17` unique `accept-tests` across `4` repos):**
  - `iamkun/dayjs`: **4** (from `qualifying-6h-v2-20261223`) — local verifier accepted **and Cloud PR gate `OK` (`98.6%` LCOV coverage, pure test additions)** on [PR #1](https://github.com/vinayaksonthalia/dayjs/pull/1), [PR #2](https://github.com/vinayaksonthalia/dayjs/pull/2), [PR #3](https://github.com/vinayaksonthalia/dayjs/pull/3), [PR #4](https://github.com/vinayaksonthalia/dayjs/pull/4)
  - `iamkun/dayjs`: **3** more (`calendar-22-beaaaf4614`, `calendar-20-81661b38fc`, `duration-149-c8312588b5` from `qualifying-6h-linux`) — local verifier accepted, **Cloud pending**
  - `date-fns`: **8** (`2` passed canaries + `6` from `falsegreen-nightshift-6h-run`) — local verifier accepted, **Cloud pending**. These come from local runs whose receipts are not in this repo; the other nine have receipts here
  - `vercel/ms`: **1** (`drop-millisecond`) — [sanitized receipt](../runs/evidence/ms-millisecond.json), [draft PR](https://github.com/vinayaksonthalia/ms/pull/1) (0 GitHub checks / no PR Sonar task at capture)
  - `date-and-time`: **1** (`compact-positive-offset`, **real source refactor + regression test**) — [draft PR #1](https://github.com/vinayaksonthalia/date-and-time/pull/1) (`bc0ca89`) now **Cloud PR gate `OK` (`6/6`), `100.0%` `new_coverage` (`99.4%` overall LCOV), `0` PR `S7767`/total issues, `2,509` tests** *(master `AaKXKrRLn2ozlmCDaIxo` remains `OPEN` until merged and re-scanned on `master`)*. [Verified CI receipt](../runs/evidence/date-and-time-sonarcloud-verified.json) · [legacy capture](../runs/evidence/date-compact-offset.json)
- **Hard-kill crash recovery & 3-tier failover:**
  - Original live `SIGKILL` + fresh-process resume on `vercel/ms` (`runs/live-millisecond-plug/`, `verified: true`).
  - Fresh live `demo:plug-test` rerun (`runs/verify-plug-rerun-20261223`, exit `0`, `1m39s`) verifying both the local `src/workflow.ts` 3-tier failover fix (`gpt-oss-20b` → `gpt-oss-120b` → `qwen/qwen3.8-27b` succeeded & killed) and `SIGKILL` recovery (`killPid: 76308` → `restartPid: 77195`, `completedWorkRepeated: false`, `protectedPatchPreserved: true`). [Sanitized rerun receipt](../runs/evidence/plug-test-rerun-20261223.json)
  - Reproducible offline proofs: `npm run verify:evidence` (`13/13` receipts) and `npm run verify:checkpoint`.
- **Date-library campaign & Linux/feedback hardening (PR #6):** The date-library campaign covers `date-fns` and eight `day.js` plugins at pinned revisions, keeping candidates only when library tests miss the change and two independent checks catch it across up to 378 timezones. PR #6 (`fix/linux-worker-tempdir`, `2711728`) adds confined Linux `TMPDIR`, Groq strict `json_schema` output, leak-free worker miss feedback (`src/challenger-feedback.ts`), fixed-offset `differenceInDays` probes, and 60s `rate_limited` waits.
- **Historical PR cleanup:** Private `vinayaksonthalia/proofshift` PRs `#1`, `#2`, and `#3` are **`CLOSED`** as superseded by `main` (`252e67a`).
- **SonarQube Cloud `main` gate:** Passing (`OK`) on `main` revision **`252e67a5f2a8dc417d3629b6acccf894e67eb0fc`** (`analysisId: 3f5d1456-1cb7-43c9-8e13-837a9382c833`, `2026-12-23T01:16:18+0000`, `0` open issues, `0` hotspots, all 5 gate conditions `OK`). Later commits need a new check. [Pinned main analysis receipt](../runs/evidence/sonar-main.json)

### Prior run disclosures (kept separate, never concatenated)

- `datefns-overnight-aggregate`: `189.7 min` (`3h 10m`), `68/68` done, `0` `accept-tests` (`53` rate limits).
- `datefns-followup-aggregate`: `278.1 min` (`4h 38m`), `73/73` done, `0` `accept-tests` (`195` `worker_failed`, `18` `assertion_policy_rejected`, `3` blocked).
- `falsegreen-nightshift-6h-run`: `167.0 min` (`2h 47m`), `20/20` done, `6` `accept-tests`.
- `qualifying-6h-20261223`: stopped early at `38.1 min` (`2/24` done, `0` `accept-tests`) due to Jest 22.4.4 `failureDetails` compatibility bug; fixed in `252e67a` before launching `qualifying-6h-v2-20261223` (`109` excluded candidate IDs tracked in local exhaustion ledger).

The tracked receipts are field-allowlisted extracts. Raw `runs/` logs and provider sessions stay local/gitignored.

## Credits and implementation record

Vinayak Sonthalia is the repository owner. The project uses Sonar's Tirion and SonarQube Cloud, Future AGI's Omega packages (`@future-agi/omega-core`, `@future-agi/omega-memory`, `@future-agi/omega-sdk`), and the authorized `ms` and `date-and-time` targets. The local campaign also tests open-source `date-fns` and `day.js`; it does not open upstream PRs (the 4 verified Day.js draft PRs are on fork `vinayaksonthalia/dayjs`).

AI tools used:
- **Tirion** was used for substantive development attempts and supervised runtime patch proposals.
- **OpenAI Codex** (Sol agents) collaborated on setup, review, validation, implementation, and recovery harness hardening.
- **Google Antigravity** and **Gemini** helped with later development, SonarCloud CI verification, report polish, and troubleshooting.
- **Claude Code** helped with handling model rate limits and outages, Linux support for the worker, extra date checks, worker feedback, their tests, and the date-library README walkthrough.

[Sanitized development receipts](../runs/evidence/tirion-development.json), [Omega cookbook](https://github.com/future-agi/omega/tree/main/examples/cookbook)

## Sponsor feedback draft

Tirion's headless structured output let us check process status and preserve a narrow worker receipt. Free-route limits and timeouts made long requests hard to recover cleanly. A documented, stable retry signal and a transcript-free receipt from interrupted runs would help.

Omega's workflow and journal APIs let us demonstrate a fresh-process resume against a scripted provider and run separate live investigator and verifier executions. A concise guide to carrying durable workflow state, memory, and idempotent external effects across releases would help teams move from cookbook examples to a deployable job.

## Submission items to confirm

- Merge the combined PR #6 and PR #7 work to `main` and make the repo public.
- Re-check the [SonarQube Cloud project link](https://sonarcloud.io/project/overview?id=vinayaksonthalia_proofshift) on the exact submitted `main` revision.
- Record and attach the video using the [demo script](DEMO.md) (≤3 min), then complete the sponsor feedback form.

The official event page lists the submission requirements and the three-minute video limit. [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift)
