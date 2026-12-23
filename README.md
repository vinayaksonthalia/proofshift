# FalseGreen

**What did your passing tests miss?**

*Two separate continuous >6-hour unattended runs (Linux **`6h 43m`** + macOS **`6h 07m`** complete, never summed — overlapped ~2h 55m), both with full step-by-step timestamped logs. **4 real repos, 17 unique passing-test blind spots caught** (9 with receipts in this repo), 4 public SonarCloud-checked Day.js PRs (`98.6%` LCOV) + **`date-and-time#1` source refactor PR (`OK` 6/6, `100.0%` `new_coverage`, `0` PR `S7767` issues)**, live 3-tier failover, `SIGKILL` recovery, `$0.00` spent.*

| Proof | Result | Evidence |
| --- | --- | --- |
| **6h+ run A — Linux container** *(buffer proof)* | **`6h 43m`** (`403.6m`, `+43m` buffer, `23.9m` max gap) · `20/47` completed · **`176` timestamped events** · **`5` `day.js` accepted** (Cloud pending, `3` unique new) | [qualifying-6h-linux.json](runs/evidence/qualifying-6h-linux.json) |
| **6h+ run B — macOS** *(complete + Cloud-verified)* | **`6h 07m`** (`366.6m` / `6.30h` wall incl. baseline, `0` sleep events) · **`22/22` finished** · **`276` timestamped events** · `59` attempts · **`4/4` `day.js` Cloud PR `OK`** · `$0.00` | [timeline](runs/evidence/qualifying-6h-v2-timeline.json) · [summary](runs/evidence/qualifying-6h-v2-sanitized.json) |
| **Public `date-and-time` Draft PR #1 (refactor)** | SonarCloud PR gate **`OK` (`6/6`)** · **`100.0%` `new_coverage`** (`99.4%` LCOV) · **`0` PR `S7767`/total issues** · `2,509` tests *(master `AaKXKrRLn2ozlmCDaIxo` stays `OPEN` until merged)* | [date-and-time#1](https://github.com/vinayaksonthalia/date-and-time/pull/1) · [receipt](runs/evidence/date-and-time-sonarcloud-verified.json) |
| **Public Day.js Draft PRs (`#1`–`#4`)** | All **4/4** SonarCloud PR gate **`OK`** · **`98.6%` LCOV** · `0` new violations (pure test additions) | [PR #1](https://github.com/vinayaksonthalia/dayjs/pull/1) · [PR #2](https://github.com/vinayaksonthalia/dayjs/pull/2) · [PR #3](https://github.com/vinayaksonthalia/dayjs/pull/3) · [PR #4](https://github.com/vinayaksonthalia/dayjs/pull/4) · [receipt](runs/evidence/dayjs-sonarcloud-verified.json) |
| **Other target PRs & wins (`17` unique total)** | `7` `dayjs` (`4` Cloud `OK` + `3` Linux local) · `8` `date-fns` (local accepted, Cloud pending, receipts not included here) · `1` `vercel/ms` · `1` `date-and-time` | [ms#1](https://github.com/vinayaksonthalia/ms/pull/1) ([receipt](runs/evidence/ms-millisecond.json)) · [legacy date-compact-offset](runs/evidence/date-compact-offset.json) |
| **Crash recovery + 3-tier failover** | Live `SIGKILL` resume (`completedWorkRepeated: false`) + `gpt-oss-20b → gpt-oss-120b → qwen3.8-27b` | [plug-test-rerun-20261223.json](runs/evidence/plug-test-rerun-20261223.json) · `npm run verify:evidence` |
| **SonarQube Cloud `main` gate** | `OK` on `252e67a` · `0` open issues · `0` hotspots (that revision only; later commits need a new check) | [sonar-main.json](runs/evidence/sonar-main.json) · [SonarCloud](https://sonarcloud.io/project/overview?id=vinayaksonthalia_proofshift) |

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift).

### Read these 4 files
1. [`src/workflow.ts`](src/workflow.ts) — Durable Omega workflow, checkpointed stages, and 3-tier worker failover escalation.
2. [`src/local-investigation.ts`](src/local-investigation.ts) — Survivor reproduction, challenger/held-out/replay gates, and independent agent verification.
3. [`src/sonar.ts`](src/sonar.ts) — Pinned-SHA SonarQube Cloud baseline/PR quality gate verification.
4. [`src/report.ts`](src/report.ts) — Offline evidence-backed HTML morning report (separates local acceptance from Cloud PR gate `OK`).

### `SIGKILL` crash-recovery timeline (`runs/evidence/plug-test-rerun-20261223.json`)
```text
killPid 76308  →  live 3-tier failover (gpt-oss-20b → gpt-oss-120b → qwen/qwen3.8-27b: killed)
               →  SIGKILL (hard kill mid-run)
restartPid 77195  →  run_resumed → held_out_replay_verified → verifier_accepted_tests
                  →  verified: true · completedWorkRepeated: false · protectedPatchPreserved: true · exit 0
```

### What FalseGreen does NOT do
- **Never auto-merges** or opens upstream PRs — only fork-only draft PRs for human review.
- **Never weakens quality gates** or uses `NOSONAR` suppressions; raw checkpoints stay immutable (`outcome: "deferred"` locally).
- **Separates test-only vs refactor PRs** — the 4 `dayjs` PRs are pure test additions (`new_lines_to_cover: 0`), so SonarCloud proves exact-SHA analysis, `98.6%` imported LCOV, and `0` new issues rather than closing a complexity issue.
- **Discloses quirks & earlier failed runs honestly** — `qwen/qwen3.8-27b` hit `1` `worker_failed` in the 6h run, `qualifying-6h-20261223` stopped early at `38.1 min` (Jest 22.4.4 bug fixed in `252e67a`), and earlier `datefns-*` runs had `0` `accept-tests` under rate limits. All AI authoring tools are credited below.

## How it works

```mermaid
flowchart LR
    A["SonarQube or<br/>SonarJS finding"] --> B["Change one line.<br/>Old tests still pass"]
    B --> C["Omega investigator:<br/>worth a new test?"]
    C --> D["Tirion writes<br/>the missing test"]
    D --> E["FalseGreen runs it:<br/>fails on the change,<br/>passes on the original"]
    E --> F["Omega verifier:<br/>accept or defer"]
    F -- "accepted or deferred" --> G["Morning report"]
    F -. "accepted, optional" .-> P["Draft PR on our fork,<br/>SonarQube gate"]
    P -.-> G
    G --> H(["A person decides"])
```

Every step is saved, so a killed run continues from the last saved step. If the evidence is not good enough at any step, the case is deferred and the report says why. The [architecture page](docs/ARCHITECTURE.md) has the full version.

## What the agents do

| Role | Runs on | Job |
| --- | --- | --- |
| Investigator | Omega | Reads the finding, the changed behavior, and the test results. Decides whether the gap is worth a new test. |
| Worker | Tirion | Proposes the regression test and, for supported findings, a scoped refactor. |
| Verifier | Omega, in a separate run | Reviews the new test, its replay, and the held-out result. Accepts or defers. |

The agents propose and review. FalseGreen's own code runs the tests: a new test must pass on the original code and fail at the intended assertion on the changed code. Each step is checkpointed, so a stopped run resumes from its last saved step.

In the morning you get [a report](docs/morning-report.md) that lists what was accepted, what was not, and why.

## Try it with Docker

You need only Git and Docker. No keys, no accounts, and no model calls:

```sh
git clone https://github.com/vinayaksonthalia/proofshift.git
cd proofshift
docker compose run --rm try-it
```

The first run builds the image, which takes a minute or two. The demo then runs in seconds, with networking turned off:

1. **A real missed bug.** It removes one line from Day.js. All `30` of its duration tests still pass. Then it adds the test from [our draft PR](https://github.com/vinayaksonthalia/dayjs/pull/1), which fails on the bug and passes on the original code.
2. **Pull the plug.** It kills a run with a real `SIGKILL` and resumes it in a fresh process. The model is scripted.
3. **The evidence.** It checks all `14` files in `runs/evidence/` offline.

This replays a recorded find. To run the agents on a new case, see [Investigate a real finding](#investigate-a-real-finding).

## Use it on your own project

Let your AI assistant check your npm project for bugs its tests would miss. No extra API key is needed. In Claude Code:

```text
/plugin marketplace add vinayaksonthalia/proofshift
/plugin install falsegreen@falsegreen
```

Then ask: *"Use FalseGreen to find a bug my tests would miss."* Your assistant picks a small change, and FalseGreen runs your tests with it on a temporary copy. If they still pass, you have found a blind spot.

Codex, Cursor, OpenCode and other MCP hosts can use the same server: see [the setup guide](docs/setup-mcp.md). This checks one change at a time with your own assistant. It does not run the overnight Omega and Tirion campaign described below.

## Try it locally

Use Node.js 22.18 or later and Git on macOS or Linux.

```sh
npm ci
npm test
npm run verify:evidence
npm run verify:checkpoint
```

On Linux, the full test suite also needs the [worker sandbox setup](#test-date-libraries-across-timezones). Our GitHub checks leave out the two test files that need it.

`verify:evidence` validates all **`14/14`** sanitized receipts under `runs/evidence/` offline (no credentials needed). `verify:checkpoint` runs Omega with a scripted model, sends a real `SIGKILL`, and resumes in a fresh process.

## Investigate a real finding

Install [Tirion](https://github.com/tirioncode/tirion), pnpm for the `ms` target, and a supported model. For the default local route, start Ollama and make `gemma4:12b-mlx` available. Copy `.env.example` to `.env` and set the absolute Tirion executable path and SonarQube Cloud credentials for your authorized target project. The target project must have analyzed the configured revision and expose the matching issue on the configured branch.

The bundled target configs pin [vercel/ms](configs/ms.json) and [date-and-time](configs/date-and-time.json), alongside local pinned adapters for `date-fns` (`src/datefns-audit.ts`, `src/datefns-tz-audit.ts`) and `iamkun/dayjs` (`src/dayjs-audit.ts`). For the `ms` millisecond case:

```sh
git clone https://github.com/vercel/ms.git runs/target/ms
git -C runs/target/ms checkout --detach 4ff48cec099f0514c3e9bbca18706c9c21122bfb
npm run investigate -- --repo runs/target/ms --target ms \
  --candidate drop-millisecond --run runs/ms-millisecond
node scripts/render-report.mjs runs/ms-millisecond
```

Keep the clone inside this repository: FalseGreen refuses to run Git in folders outside it. `runs/` is git-ignored. Use the same target, candidate, and run directory to resume. Open `runs/ms-millisecond/morning-report.html` after rendering. The report links each outcome to the recorded finding, mutation, test runs, and available review evidence.

| Outcome | Meaning |
| --- | --- |
| Tests improved | The added test passes on the original code and exposes the mutation. The protected test also passed independent replay. |
| Verified refactor | The scoped candidate passed local verification, and its draft PR head and SonarQube Cloud result match the exact candidate revision. |
| Locally verified + Cloud PR OK | The independent Omega verifier returned `accept-tests` locally and the corresponding fork draft PR passed SonarQube Cloud (`gate: OK`). |
| Locally verified (Cloud pending) | The independent Omega verifier returned `accept-tests` on local replay, held-out, and timezone-matrix checks; SonarQube Cloud PR verification is still pending. |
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

These findings come from Sonar's `eslint-plugin-sonarjs` rules run locally on a pinned revision, not from SonarQube Cloud. Accepted results are recorded as local evidence, with Cloud acceptance tracked per fork draft PR.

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
- **Google Antigravity** and **Gemini** helped with later development, SonarCloud CI verification, report polish, and troubleshooting.
- **Claude Code** helped with the handling of model rate limits and outages, Linux support for the worker, extra date checks, worker feedback, their tests, and the date-library walkthrough. It also built the Docker demo, the MCP server and skill, and the GitHub checks, and helped make the demo video.

FalseGreen also uses Future AGI's [Omega](https://github.com/future-agi/omega) packages for the investigator and verifier, and SonarQube Cloud for findings and quality gates.

## Contributing

Run `npm test`, `npm run verify:evidence`, and `npm run verify:checkpoint` before opening a PR. Keep target behavior and authorization explicit in the checked-in configs. Keep `.env`, raw provider sessions, and local `runs/` artifacts private.

[Live run evidence](runs/evidence/) · [Credits and submission draft](docs/SUBMISSION.md) · [ISC License](LICENSE)
