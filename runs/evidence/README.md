# Live evidence receipts

These field-allowlisted extracts come from a live run or the SonarQube Cloud API. They contain timestamps, outcome labels, scoped test counts, and public candidate identifiers. Raw session data, transcripts, local paths, memory, and credentials remain outside the repository.

| Receipt | What it records |
| --- | --- |
| [ms millisecond](ms-millisecond.json) | Original suite and survivor, Tirion's challenger, independent replay, SIGKILL and fresh-process resume, then the separate tests-only draft publication. |
| [date-and-time compact offset](date-compact-offset.json) | Live investigation, verified tests, local reference-versus-candidate checks, and a draft awaiting remote quality evidence at capture. |
| [Sonar main](sonar-main.json) | The passing FalseGreen main gate pinned to the listed revision. Recheck the latest main separately. |
| [Tirion regression authorship](tirion-regression-authorship.json) | A fresh `ms` survivor, Tirion’s independently selected input and expectation, and native matcher failures reproduced on Node and Edge. |
| [Offset refactor and Omega tool](offset-refactor-agent-tool.json) | A live investigator-selected evidence read and a separate Tirion offset rewrite checked over all 2,400 signed inputs and the frozen Vitest suite. |
| [Tirion development](tirion-development.json) | The recorded planning and build attempts and their actual exit classifications. |
| [Groq Qwen worker](groq-qwen-worker.json) | Direct Tirion adapter validation on pinned `vercel/ms` (`drop-seconds`) using Groq `qwen/qwen3.8-27b` (`json-proposal-v1`), with local cost estimate noted as non-billed and no Omega acceptance or candidate PR claimed. |
| [Tirion campaign development](tirion-campaign-development.json) | Field-allowlisted Tirion generation receipts for campaign scheduling and checkpoint modules; truncated/failed drafts excluded from success and local cost estimates noted as non-billed. |
| [Six-hour campaign](qualifying-6h-linux.json) | The timestamped log of one unattended 6-hour-43-minute run in a Linux container: every completed case, its attempts, timezone results and agent decisions, including the ones that failed. Accepted tests are local evidence with Cloud acceptance pending. |

The millisecond and compact-offset receipts predate the JSON proposal workflow. Their challenger handoffs supplied a predefined assertion. The regression-authorship receipt records a handoff with source, mutation, finding, existing tests and a response schema. Tirion selected the input and expected value, and the held-out replay used a separate input.
