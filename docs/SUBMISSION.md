# Night Shift submission draft

## FalseGreen

**What did your passing tests miss?**

FalseGreen is an overnight test-strengthening team. An Omega investigator starts from a real SonarQube Cloud or local SonarJS finding and reproduces a behavior change the existing tests let through. It hands the gap to Tirion to propose a regression test. A separate Omega verifier replays the experiment, checks the failure reason, and preserves the passing test on the original code. The morning report records the finding, mutant, tests, recovery, and the next review decision.

## Evidence available for review

- **Two separate continuous 6-hour+ unattended runs (never added together; overlapped ~2h 55m from `04:39Z` to `07:34Z`):**
  - **Linux container run (`qualifying-6h-linux.json`, primary 6h+ buffer proof):** **`6h 43m` (`403.6 min`, `+43m` buffer over 6h)** on `2026-12-23` (`04:39:18Z` → `11:22:52Z`), single process, `longestGap: 23.9 min`, **`43` campaign + `133` child = `176` timestamped events**. Completed `20/47` planned cases (snapshot taken while still running): **`5` `day.js` tests accepted locally** (Groq `gpt-oss-20b` verifier, Cloud pending — adding **`3` brand-new unique `day.js` wins**: `calendar-22`, `calendar-20`, `duration-149`), `4` caught by existing tests, `5` investigator declined, `1` verifier declined, `5` unsolved (all hit free Groq quota limit). [Timestamped Linux log](../runs/evidence/qualifying-6h-linux.json)
  - **macOS run (`qualifying-6h-v2-20261223`, primary complete & Cloud-verified run):** **`6h 07m` (`366.6 min` campaign / `377.8 min` = `6.30h` wall-clock incl. baseline)** on `2026-12-23` (`01:27:49Z` → `07:34:23Z`, **`0` macOS sleep events**), completing **`22/22`** candidates (`59` worker attempts across live 3-tier Groq failover `gpt-oss-20b → gpt-oss-120b → qwen/qwen3.8-27b`, **`46` campaign + `230` child = `276` timestamped events**, `$0.00` spent). Cross-vendor local Ollama **`gemma4:12b-mlx`** verifier accepted **`4` `iamkun/dayjs` tests** (`duration-151`, `duration-150`, `utc-89`, `customparseformat-18`) — **all 4 now verified with SonarQube Cloud Free PR quality gate `OK` and `98.6%` imported LCOV coverage** on fork `vinayaksonthalia/dayjs` (`#1`–`#4`). Longest gap (`70.4 min`) was `parse-28-49b8bbc9a9` running `439` baseline + `417` mutant Node/Chromium suites. [Step-by-step Mac timeline](../runs/evidence/qualifying-6h-v2-timeline.json) · [Summary receipt](../runs/evidence/qualifying-6h-v2-sanitized.json) · [dayjs SonarCloud PR receipt](../runs/evidence/dayjs-sonarcloud-verified.json)
- **Cumulative verified improvements (`17` unique `accept-tests` across `4` repos):**
  - `iamkun/dayjs`: **7 unique** — **4** from the macOS run verified **local + Cloud PR gate `OK` (`98.6%` LCOV, pure test additions)** on [PR #1](https://github.com/vinayaksonthalia/dayjs/pull/1), [PR #2](https://github.com/vinayaksonthalia/dayjs/pull/2), [PR #3](https://github.com/vinayaksonthalia/dayjs/pull/3), [PR #4](https://github.com/vinayaksonthalia/dayjs/pull/4); **+3 brand-new** from the Linux run (`calendar-22-beaaaf4614`, `calendar-20-81661b38fc`, `duration-149-c8312588b5`, local accepted, Cloud pending). *(Two wins overlapped: `duration-150`, `customparseformat-18`.)*
  - `date-fns`: **8** (`2` passed canaries + `6` from `falsegreen-nightshift-6h-run`) — local verifier accepted, **Cloud pending**. These come from local runs whose receipts are not in this repo; the other nine have receipts here
  - `vercel/ms`: **1** (`drop-millisecond`) — [sanitized receipt](../runs/evidence/ms-millisecond.json), [draft PR](https://github.com/vinayaksonthalia/ms/pull/1) (0 GitHub checks / no PR Sonar task at capture)
  - `date-and-time`: **1** (`compact-positive-offset`, **real source refactor + regression test**) — [draft PR #1](https://github.com/vinayaksonthalia/date-and-time/pull/1) (`bc0ca89`) now **Cloud PR gate `OK` (`6/6`), `100.0%` `new_coverage` (`99.4%` overall LCOV), `0` PR `S7767`/total issues, `2,509` tests** *(master `AaKXKrRLn2ozlmCDaIxo` remains `OPEN` until merged and re-scanned on `master`)*. [Verified CI receipt](../runs/evidence/date-and-time-sonarcloud-verified.json) · [legacy capture](../runs/evidence/date-compact-offset.json)
- **Hard-kill crash recovery & 3-tier failover:**
  - Original live `SIGKILL` + fresh-process resume on `vercel/ms` (`runs/live-millisecond-plug/`, `verified: true`).
  - Fresh live `demo:plug-test` rerun (`runs/verify-plug-rerun-20261223`, exit `0`, `1m39s`) verifying both the local `src/workflow.ts` 3-tier failover fix (`gpt-oss-20b` → `gpt-oss-120b` → `qwen/qwen3.8-27b` succeeded & killed) and `SIGKILL` recovery (`killPid: 76308` → `restartPid: 77195`, `completedWorkRepeated: false`, `protectedPatchPreserved: true`). [Sanitized rerun receipt](../runs/evidence/plug-test-rerun-20261223.json)
  - Reproducible offline proofs: `npm run verify:evidence` (`14/14` receipts) and `npm run verify:checkpoint`.
- **Date-library campaign & Linux/feedback hardening (PR #6):** The date-library campaign covers `date-fns` and eight `day.js` plugins at pinned revisions, keeping candidates only when library tests miss the change and two independent checks catch it across up to 378 timezones. PR #6 (`fix/linux-worker-tempdir`, `2711728`) adds confined Linux `TMPDIR`, Groq strict `json_schema` output, leak-free worker miss feedback (`src/challenger-feedback.ts`), fixed-offset `differenceInDays` probes, and 60s `rate_limited` waits.
- **Historical PR cleanup:** `vinayaksonthalia/proofshift` PRs `#1`, `#2`, and `#3` are **`CLOSED`** as superseded by `main` (`252e67a`).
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
- **Claude Code** helped with handling model rate limits and outages, Linux support for the worker, extra date checks, worker feedback, their tests, and the date-library README walkthrough. It also built the Docker demo, the MCP server and skill, and the GitHub checks, and helped make the demo video.

[Sanitized development receipts](../runs/evidence/tirion-development.json), [Omega cookbook](https://github.com/future-agi/omega/tree/main/examples/cookbook)

## Sponsor feedback draft

Tirion's headless structured output let us check process status and preserve a narrow worker receipt. Free-route limits and timeouts made long requests hard to recover cleanly. A documented, stable retry signal and a transcript-free receipt from interrupted runs would help.

Omega's workflow and journal APIs let us demonstrate a fresh-process resume against a scripted provider and run separate live investigator and verifier executions. A concise guide to carrying durable workflow state, memory, and idempotent external effects across releases would help teams move from cookbook examples to a deployable job.

## Final checks

- The combined work is merged to `main`, and this repository is public.
- The [SonarQube Cloud project](https://sonarcloud.io/project/overview?id=vinayaksonthalia_proofshift) must show a passing gate on the submitted `main` revision.
- The demo video must be 3 minutes or less. The [demo script](DEMO.md) was the plan for it.

The official event page lists the submission requirements and the three-minute video limit. [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift)
