# FalseGreen

**What did your passing tests miss?**

FalseGreen turns SonarQube Cloud findings into test-strengthening jobs. It changes one behavior on a pinned Git revision, checks whether the existing tests catch it, and asks Tirion to write a regression test when they do not. A separate Omega verifier checks the result against a held-out mutation before the workflow considers a scoped refactor or a draft pull request.

## Try it locally

Use Node.js 22.18 or later and Git on macOS or Linux.

```sh
npm ci
npm test
npm run verify:checkpoint
```

The checkpoint smoke test runs Omega with a scripted model, sends a real SIGKILL, and resumes in a fresh process. It needs no credentials. The event log under `runs/checkpoint-*` records the completed triage step, the retried operation, and verification in the restarted process.

## Investigate a real finding

Install [Tirion](https://github.com/tirioncode/tirion), pnpm for the `ms` target, and a supported model. For the default local route, start Ollama and make `gemma4:12b-mlx` available. Copy `.env.example` to `.env` and set the absolute Tirion executable path and SonarQube Cloud credentials for your authorized target project. The target project must have analyzed the configured revision and expose the matching issue on the configured branch.

The bundled target configs pin [vercel/ms](configs/ms.json) and [date-and-time](configs/date-and-time.json). For the `ms` millisecond case:

```sh
git clone https://github.com/vercel/ms.git ../falsegreen-ms
git -C ../falsegreen-ms checkout --detach 4ff48cec099f0514c3e9bbca18706c9c21122bfb
npm run investigate -- --repo ../falsegreen-ms --target ms \
  --candidate drop-millisecond --run runs/ms-millisecond
node scripts/render-report.mjs runs/ms-millisecond
```

Use the same target, candidate, and run directory to resume. Open `runs/ms-millisecond/morning-report.html` after rendering. The report links each outcome to the recorded finding, mutation, test runs, and available review evidence.

| Outcome | Meaning |
| --- | --- |
| Tests improved | The added test passes on the original code and exposes the mutation. The protected test also passed independent replay. |
| Verified refactor | The scoped candidate passed local verification, and its draft PR head and SonarQube Cloud result match the exact candidate revision. |
| Deferred | The recorded evidence was insufficient to accept the change. |

GitHub draft publication requires explicit `--publish` and a configured fork of the selected target. An accepted refactor also requires the matching Sonar compute task ID via `--sonar-task` and the configured GitHub check app. FalseGreen opens drafts for review.

For ordered tests-only runs, see the [campaign and troubleshooting guide](docs/TROUBLESHOOTING.md). The [architecture](docs/ARCHITECTURE.md) covers verification and recovery. The [demo script](docs/DEMO.md) shows how to present the live and scripted recovery evidence.

## Contributing

Run `npm test` and `npm run verify:checkpoint` before opening a PR. Keep target behavior and authorization explicit in the checked-in configs. Keep `.env`, raw provider sessions, and local `runs/` artifacts private.

[Live run evidence](runs/evidence/) · [Credits and submission draft](docs/SUBMISSION.md) · [ISC License](LICENSE)
