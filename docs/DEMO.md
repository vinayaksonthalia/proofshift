# Demo script

Target length **2:45** (≤3-minute hackathon limit). Record real artifacts at the observed revision. Keep credentials and raw sessions off screen.

| Time | Show | Narration |
| --- | --- | --- |
| 0:00–0:20 | Hook on `duration-151-f365171fb5` (`iamkun/dayjs`): existing `30/30` tests pass, yet dropping the negative sign on `dayjs.duration(-1, 'day').toISOString()` escapes undetected. | “Passing tests lie. Day.js’s suite went 30 for 30 green — and still missed a dropped negative sign. FalseGreen finds those blind spots overnight.” |
| 0:20–0:55 | Open `runs/qualifying-6h-v2-report-v2.html`. Highlight the **`6h 07m` (`6.11h` campaign / `6.30h` wall-clock)** continuous active run, **`0` macOS sleep events**, **`22/22`** done, **`$0.00` spent**, the **4 discovery cards** (`378/378` IANA zones), and **`Live failover used`** badges (`duration-150`, `customparseformat-18`). | “This wasn’t idle polling: six hours and seven minutes of continuous active work across 378 official IANA timezones at zero dollars spent — including live failover when Groq’s primary free tier ran out.” |
| 0:55–1:30 | Terminal proofs: run `npm run verify:evidence` (offline receipt tamper/hygiene check) and `npm run verify:checkpoint` (scripted `SIGKILL` recovery), beside `runs/evidence/plug-test-rerun-20261223.json` (`killPid 76308 → SIGKILL → restartPid 77195`, `completedWorkRepeated: false`, `protectedPatchPreserved: true`, live 3-tier failover `gpt-oss-20b → gpt-oss-120b → qwen/qwen3.8-27b`). | “One command verifies every sanitized receipt offline. And when we hard-kill the worker with SIGKILL, a fresh process resumes from the checkpoint without repeating completed work.” |
| 1:30–2:15 | Show public **`vinayaksonthalia/date-and-time` Draft PR #1** (`bc0ca89`, real `src/parser.ts:303` refactor + test: **`OK` `6/6`, `100.0%` `new_coverage`, `99.4%` LCOV, `0` PR `S7767`/total issues, `2,509` tests** — noting `master` issue stays `OPEN` until merged) alongside **`vinayaksonthalia/dayjs` Draft PRs `#1`–`#4`** (**`OK`**, **`98.6%` LCOV**, `0` new violations). | “Date-and-time PR #1 is a real source refactor with 100% new-code coverage and zero S7767 or total issues on the PR — and all four Day.js regression PRs pass SonarQube Cloud with 98.6% imported LCOV coverage.” |
| 2:15–2:45 | Show **`vinayaksonthalia/proofshift` `main` SonarQube Cloud gate** (`0` open issues, `0` hotspots), **`$0.00` total spend**, and our honest scope close (never auto-merges, never weakens gates, discloses prior failed runs & AI tools). | “Zero open issues on main, zero dollars spent, zero weakened gates — just evidence-backed draft PRs ready for a human reviewer in the morning.” |

Use the original live recovery artifacts under `runs/live-millisecond-plug/` or `runs/verify-plug-rerun-20261223/` if available. For a fresh live recording against a pinned `vercel/ms` clone:

```sh
npm run demo:plug-test -- --repo ../falsegreen-ms --candidate drop-millisecond --run runs/demo-plug
```

Use `npm run verify:checkpoint` for a deterministic local recording of the Omega crash and handoff (label its provider scripted), and `npm run verify:evidence` to validate all sanitized receipts offline.
