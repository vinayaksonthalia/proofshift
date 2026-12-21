# Demo script

Target length 2:50. Record the real artifacts at the observed revision. Keep credentials and raw sessions off screen.

| Time | Show | Narration |
| --- | --- | --- |
| 0:00–0:18 | Open on the live morning report. Show the Sonar-origin finding and the tests-improved verdict. | “What did your passing tests miss? FalseGreen found a millisecond parsing behavior the green suite never checked.” |
| 0:18–0:42 | Show the pinned checkout and the before and after test results. | “The original suite passed on both the original code and the mutant. Tirion's regression passes on the original code and fails at the intended assertion on the mutant.” |
| 0:42–1:07 | Show a genuine sanitized Tirion development receipt, then the runtime worker receipt. Keep the actual outcome visible in both. | “Tirion was used during project development. The development receipt shows where a route stopped. At runtime, Omega hands scoped proposals to Tirion and accepts them only after the test evidence checks out.” |
| 1:07–1:30 | Show the separate investigator and verifier receipts and the held-out replay. | “The verifier sees a separate replay and checks the protected patch independently.” |
| 1:30–2:05 | Show the live plug-test recording or its evidence beside the scripted smoke command. Highlight the old and new PIDs, SIGKILL, and resumed events. | “We kill the worker after the challenger is checkpointed. A fresh process resumes and completes verification with the same patch, without repeating the completed investigation.” |
| 2:05–2:30 | Show the tests-only draft and the separate refactor result, using the actual quality gate status. | “This draft contains the verified regression. A refactor needs independent local evidence plus Sonar analysis tied to the current draft head.” |
| 2:30–2:50 | Return to the morning report and the action it leaves the reviewer. | “In the morning, the reviewer sees what passed, what remains pending, and the evidence for each decision.” |

Use the original live recovery artifacts under `runs/live-millisecond-plug/` if available. For a new live recording against the configured `ms` target, choose a fresh directory:

```sh
npm run demo:plug-test -- --repo ../falsegreen-ms --candidate drop-millisecond --run runs/demo-plug
```

Use `npm run verify:checkpoint` for a deterministic local recording of the Omega crash and handoff. Label its provider scripted. Show a six-hour campaign or a passing main gate only if the final timestamped receipts establish those results.
