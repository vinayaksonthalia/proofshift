# FalseGreen

**What did your passing tests miss?**

FalseGreen turns SonarQube Cloud findings into test-strengthening jobs. It changes one behavior on a pinned Git revision, checks whether the existing tests catch it, and asks Tirion to write a regression test when they do not. A separate Omega verifier checks the result against a held-out mutation before the workflow considers a scoped refactor or a draft pull request.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift). [SonarQube Cloud project](https://sonarcloud.io/project/overview?id=vinayaksonthalia_proofshift)

## What the agents do

| Role | Runs on | Job |
| --- | --- | --- |
| Investigator | Omega | Reads the finding, the changed behavior, and the test results. Decides whether the gap is worth a new test. |
| Worker | Tirion | Proposes the regression test and, for supported findings, a scoped refactor. |
| Verifier | Omega, in a separate run | Reviews the new test, its replay, and the held-out result. Accepts or defers. |

The agents propose and review. FalseGreen's own code runs the tests: a new test must pass on the original code and fail at the intended assertion on the changed code. Each step is checkpointed, so a stopped run resumes from its last saved step.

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

## Run a queue overnight

A campaign works through an ordered list of candidates, strengthening tests only. It writes timestamped events and one combined morning report to the run directory.

```sh
npm run campaign -- --manifest campaign.json --run runs/overnight --max-attempts 3
```

Run the same command again to resume. The [campaign and troubleshooting guide](docs/TROUBLESHOOTING.md) shows the manifest format and explains common failures. The [architecture](docs/ARCHITECTURE.md) covers verification and recovery. The [demo script](docs/DEMO.md) shows how to present the live and scripted recovery evidence.

## Test date libraries across timezones

The larger campaign targets two date libraries, where a small mistake can show up in only some timezones:

| Library | What is checked |
| --- | --- |
| [date-fns](https://github.com/date-fns/date-fns) | Packs of date helpers and format parsers, including `--calendar`, `--tokens`, `--core-extra`, `--parsers`, and `--core-wave2`. |
| [day.js](https://github.com/iamkun/dayjs) | Eight plugins: calendar, duration, weekOfYear, utc, customParseFormat, minMax, relativeTime, and objectSupport. |

These findings come from Sonar's `eslint-plugin-sonarjs` rules run locally on a pinned revision, not from SonarQube Cloud. Accepted results are recorded as local evidence, with Cloud acceptance pending.

1. **Screen.** FalseGreen changes one behavior at a time, without calling a model. A candidate is kept only if the library's own tests miss the change and two independent checks catch it. The second check is held out from the worker.
2. **Run.** For each kept candidate, the original and changed code run against the library's tests in up to 378 timezones. The investigator, worker, and verifier then do their jobs, and the new test is replayed in the same timezones.

You need local clones at the revisions pinned in [`src/datefns-plan.ts`](src/datefns-plan.ts) and [`src/dayjs-audit.ts`](src/dayjs-audit.ts) with their dependencies installed, and a tools directory containing `eslint`, `@typescript-eslint/parser`, and `eslint-plugin-sonarjs`. Keep the clones, tools, and run directories inside this repository; `runs/` is git-ignored.

```sh
# 1. Screen. Repeat the first command for each date-fns pack.
node src/datefns-audit.ts --repo runs/target/datefns --tools runs/target/tools \
  --pnpm /absolute/path/to/pnpm --core-extra --screen-only --run runs/screen-core-extra
node src/dayjs-audit.ts --repo runs/target/dayjs --tools runs/target/tools \
  --screen-only --run runs/screen-dayjs

# 2. Run every kept candidate in one campaign.
node --env-file=.env src/qualifying-6h-campaign.ts \
  --datefns-repo runs/target/datefns --dayjs-repo runs/target/dayjs \
  --tools runs/target/tools --pnpm /absolute/path/to/pnpm \
  --include-datefns-screen runs/screen-core-extra --dayjs-screen runs/screen-dayjs \
  --run runs/qualifying
```

Add `--list` instead of `--run` to see the candidates first. Run the same command again to resume.

On Linux, the worker sandbox also needs `iproute2` and unprivileged user namespaces, which Docker blocks by default. Set `TMPDIR` to a directory outside `/tmp`, because the sandbox gives each worker a private `/tmp`.

## How it was built

[Tirion](https://github.com/tirioncode/tirion) is the worker FalseGreen runs, and it was used to develop the project. Tirion generated drafts of the campaign scheduler, manifest loader, checkpoint stages, and report code, which were then reviewed and corrected ([receipts](runs/evidence/tirion-campaign-development.json)). Earlier planning and build attempts that were cancelled or failed are [recorded too](runs/evidence/tirion-development.json).

Other AI tools used:

- **OpenAI Codex** helped with setup, implementation, review, and validation.
- **Google Antigravity** and **Gemini** helped with later development and troubleshooting.
- **Claude Code** helped with the handling of model rate limits and outages, Linux support for the worker, extra date checks, their tests, and this README.

FalseGreen also uses Future AGI's [Omega](https://github.com/future-agi/omega) packages for the investigator and verifier, and SonarQube Cloud for findings and quality gates.

## Contributing

Run `npm test` and `npm run verify:checkpoint` before opening a PR. Keep target behavior and authorization explicit in the checked-in configs. Keep `.env`, raw provider sessions, and local `runs/` artifacts private.

[Live run evidence](runs/evidence/) · [Credits and submission draft](docs/SUBMISSION.md) · [ISC License](LICENSE)
