# Live evidence receipts

These field-allowlisted extracts come from live runs or the SonarQube Cloud API. They contain timestamps, outcome labels, scoped test counts, and public candidate identifiers. Raw session data, transcripts, local paths, memory, and credentials remain outside the repository.

| Receipt | What it records |
| --- | --- |
| [date-and-time SonarCloud PR verification](date-and-time-sonarcloud-verified.json) | Public fork `vinayaksonthalia/date-and-time` baseline (`99.4%` LCOV) and **Draft PR #1** (`bc0ca89`, real `src/parser.ts:303` refactor + test): **`gate: OK` (`6/6`), `100.0%` `new_coverage`, `0` PR `S7767`/total issues, `2,509` tests** (`AaKXKrRLn2ozlmCDaIxo` stays `OPEN` on `master` until merged). |
| [dayjs SonarCloud PR verification](dayjs-sonarcloud-verified.json) | Public fork `vinayaksonthalia/dayjs` baseline (`98.6%` LCOV coverage) and all **4** fork-only draft PRs (`#1`–`#4`) passing SonarQube Cloud Free quality gates (`OK`, `0` new violations, exact head SHAs & `analysisId`s). |
| [Fresh plug-test recovery rerun](plug-test-rerun-20261223.json) | Live `demo:plug-test` rerun on isolated `vercel/ms` clone with local 3-tier failover fix (`gpt-oss-20b` → `gpt-oss-120b` → `qwen/qwen3.8-27b`), `SIGKILL` hard-kill, and fresh-process resume (`verified: true`, zero repeated work). |
| [Qualifying 6h+ campaign](qualifying-6h-v2-sanitized.json) | Single continuous `6.11h` campaign (`6.30h` wall-clock including baseline, `0` macOS sleep events) completing `22/22` candidates at `$0.00` spend with live 3-tier Groq failover and `4` locally accepted `iamkun/dayjs` regression tests (now also Cloud PR gate `OK`). |
| [ms millisecond](ms-millisecond.json) | Original suite and survivor, Tirion's challenger, independent replay, SIGKILL and fresh-process resume, then the separate tests-only draft publication. |
| [date-and-time compact offset](date-compact-offset.json) | Live investigation, verified tests, local reference-versus-candidate checks, and a draft awaiting remote quality evidence at capture. |
| [Sonar main](sonar-main.json) | The passing FalseGreen `main` gate pinned to `252e67a5f2a8dc417d3629b6acccf894e67eb0fc` (`analysisId: 3f5d1456-1cb7-43c9-8e13-837a9382c833`, `0` open issues, `0` hotspots). Recheck after any final commit. |
| [Tirion regression authorship](tirion-regression-authorship.json) | A fresh `ms` survivor, Tirion’s independently selected input and expectation, and native matcher failures reproduced on Node and Edge. |
| [Offset refactor and Omega tool](offset-refactor-agent-tool.json) | A live investigator-selected evidence read and a separate Tirion offset rewrite checked over all 2,400 signed inputs and the frozen Vitest suite. |
| [Tirion development](tirion-development.json) | The recorded planning and build attempts and their actual exit classifications. |
| [Groq Qwen worker](groq-qwen-worker.json) | Direct Tirion adapter validation on pinned `vercel/ms` (`drop-seconds`) using Groq `qwen/qwen3.8-27b` (`json-proposal-v1`), with local cost estimate noted as non-billed and no Omega acceptance or candidate PR claimed. |
| [Tirion campaign development](tirion-campaign-development.json) | Field-allowlisted Tirion generation receipts for campaign scheduling and checkpoint modules; truncated/failed drafts excluded from success and local cost estimates noted as non-billed. |
| [Six-hour campaign](qualifying-6h-linux.json) | The timestamped log of one unattended 6-hour-43-minute run in a Linux container: every completed case, its attempts, timezone results and agent decisions, including the ones that failed. Accepted tests are local evidence with Cloud acceptance pending. |

The millisecond and compact-offset receipts predate the JSON proposal workflow. Their challenger handoffs supplied a predefined assertion. The regression-authorship receipt records a handoff with source, mutation, finding, existing tests and a response schema. Tirion selected the input and expected value, and the held-out replay used a separate input. Raw logs for `qualifying-6h-v2-20261223` and prior runs remain local/gitignored under `runs/`.
