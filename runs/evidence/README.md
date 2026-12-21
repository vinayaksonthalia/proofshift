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

The millisecond and compact-offset receipts predate the JSON proposal workflow. Their challenger handoffs supplied a predefined assertion. The regression-authorship receipt records a handoff with source, mutation, finding, existing tests and a response schema. Tirion selected the input and expected value, and the held-out replay used a separate input. An unattended six-hour campaign requires its own timestamped log.
