# Live evidence receipts

These field-allowlisted extracts come from a live run or the SonarQube Cloud API. They contain timestamps, outcome labels, scoped test counts, and public candidate identifiers. Raw session data, transcripts, local paths, memory, and credentials remain outside the repository.

| Receipt | What it records |
| --- | --- |
| [ms millisecond](ms-millisecond.json) | Original suite and survivor, Tirion's challenger, independent replay, SIGKILL and fresh-process resume, then the separate tests-only draft publication. |
| [date-and-time compact offset](date-compact-offset.json) | Live investigation, verified tests, local reference-versus-candidate checks, and a draft awaiting remote quality evidence at capture. |
| [Sonar main](sonar-main.json) | The passing FalseGreen main gate pinned to the listed revision. Recheck the latest main separately. |
| [Tirion development](tirion-development.json) | The recorded planning and build attempts and their actual exit classifications. |

The two individual investigation receipts establish their own elapsed times. An unattended six-hour campaign requires its own timestamped log.
