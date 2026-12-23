# Night Shift submission draft

## FalseGreen

**What did your passing tests miss?**

FalseGreen is an overnight test-strengthening team. An Omega investigator starts from a real SonarQube Cloud finding and reproduces a behavior change the existing tests let through. It hands the gap to Tirion to propose a regression test. A separate Omega verifier replays the experiment, checks the failure reason, and preserves the passing test on the original code. The morning report records the finding, mutant, tests, recovery, and the next review decision.

## Evidence available for review

- A live `vercel/ms` millisecond investigation produced an independently verified regression test. Its hard-kill evidence records SIGKILL, a fresh process, an unchanged protected patch, and no repeated completed work. [Sanitized investigation and recovery receipt](../runs/evidence/ms-millisecond.json)
- A tests-only draft was recorded for the millisecond candidate. Its checkpoint gives the exact published SHA. [Draft PR](https://github.com/vinayaksonthalia/ms/pull/1)
- The live `date-and-time` compact positive-offset run passed local refactor verification. The remote receipt records the draft head and missing GitHub checks and Sonar PR tasks at the time of capture. [Sanitized verification receipt](../runs/evidence/date-compact-offset.json), [draft PR](https://github.com/vinayaksonthalia/date-and-time/pull/1)
- The unchanged SonarQube Cloud gate passed on FalseGreen main revision `5606537`. Final submission needs a separate check against its exact main revision. [Pinned main analysis receipt](../runs/evidence/sonar-main.json)
- The offline smoke test is independently reproducible with `npm run verify:checkpoint`.

- The date-library campaign covers date-fns and eight day.js plugins at pinned revisions. It keeps a candidate only when the library's own tests miss the change and two independent checks catch it, then verifies each new test in up to 378 timezones. Its findings come from Sonar's `eslint-plugin-sonarjs` rules run locally, so accepted results are local evidence with Cloud acceptance pending. [How it works](../README.md#test-date-libraries-across-timezones)
- One unattended campaign ran for 6 hours 43 minutes on December 23, 2026 (04:39 to 11:22 UTC) in a single process and completed 20 of its 47 planned cases. The verifier accepted five day.js tests. Of the rest, the library's own tests already caught four, the agents declined six, and Tirion did not solve five, each of which hit the free Groq limit at least once. The accepted tests are local evidence with Cloud acceptance pending. See the [timestamped log](../runs/evidence/qualifying-6h-linux.json).

The tracked receipts are field-allowlisted extracts. Raw runs and provider sessions stay local.

## Credits and implementation record

Vinayak Sonthalia is the repository owner. The project uses Sonar's Tirion and SonarQube Cloud, Future AGI's Omega packages, and the authorized `ms` and `date-and-time` targets. The local campaign also tests the open-source date-fns and day.js libraries; it does not publish to them. Codex Sol agents collaborated on setup, review, validation, and implementation. Tirion was used for substantive development attempts and supervised runtime patch proposals. When routes timed out or rate-limited, Sol also implemented changes directly, including the recovery harness hardening. Google Antigravity and Gemini helped with later development and troubleshooting. Claude Code helped with the handling of model rate limits and outages, Linux support for the worker, extra date checks, their tests, and the README. [Sanitized development receipts](../runs/evidence/tirion-development.json), [Omega cookbook](https://github.com/future-agi/omega/tree/main/examples/cookbook)

## Sponsor feedback draft

Tirion's headless structured output let us check process status and preserve a narrow worker receipt. Free-route limits and timeouts made long requests hard to recover cleanly. A documented, stable retry signal and a transcript-free receipt from interrupted runs would help.

Omega's workflow and journal APIs let us demonstrate a fresh-process resume against a scripted provider and run separate live investigator and verifier executions. A concise guide to carrying durable workflow state, memory, and idempotent external effects across releases would help teams move from cookbook examples to a deployable job.

## Submission items to confirm

- Authorize making the GitHub submission repo public.
- Attach the [SonarQube Cloud project link](https://sonarcloud.io/project/overview?id=vinayaksonthalia_proofshift) with a passing gate on the exact submitted main revision.
- Attach timestamped, sanitized evidence of at least six hours of unattended productive execution during the event.
- Record and attach the video using the [demo script](DEMO.md), then complete the sponsor feedback form.

The official event page lists the submission requirements and the three-minute video limit. [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift)
