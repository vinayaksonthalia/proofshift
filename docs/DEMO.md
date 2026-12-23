# Demo script

This was the plan for the video. The final cut runs 2:58 and also shows the Docker demo and the MCP server.

Target length **2:45** (the hackathon limit is 3 minutes). The video must show three things: **Tirion building this project**, **the agents at work**, and **the pull-the-plug test**. Keep keys, `.env` and raw sessions off screen.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:15 | The `duration-151-f365171fb5` case in [the macOS timeline](../runs/evidence/qualifying-6h-v2-timeline.json): the change survived Day.js's tests in all `378` time zones. | “Day.js’s duration tests pass in 378 time zones. We dropped a minus sign, and they still passed. FalseGreen finds those blind spots overnight.” |
| 0:15–0:45 | **Tirion building the project.** Tirion open in this repo, making one small real change, then `npm test`. Next, [the development receipts](../runs/evidence/tirion-campaign-development.json): `8` sessions, `7` completed, `1` failed. | “We built FalseGreen with Tirion. It drafted our campaign scheduler, manifest loader, checkpoint stages and report. We reviewed and corrected every draft, and we kept the failed session in the record too.” |
| 0:45–1:15 | **The agents at work.** The morning report, or the timeline file if the report is not available. Follow one case: investigator, Tirion's test, replay, verifier. Then show both runs: Linux `6h 43m` (`20/47` cases) and macOS `6h 07m` (`22/22` cases). | “An Omega investigator picks a gap, Tirion writes the missing test, and a second Omega agent checks it. Two separate runs, each over six hours, with every step timestamped.” |
| 1:15–1:50 | **The pull-the-plug test.** Run `npm run demo:plug-test` (command below), or show the recorded live run in [the plug-test receipt](../runs/evidence/plug-test-rerun-20261223.json): `SIGKILL` on process `76308`, resumed as `77195`, `completedWorkRepeated: false`. | “Now we pull the plug. We kill the process in the middle of a job. A fresh process picks up from the last checkpoint, and finished work is not repeated.” |
| 1:50–2:20 | [`date-and-time` draft PR #1](https://github.com/vinayaksonthalia/date-and-time/pull/1) (a real refactor plus a test, `100%` new-code coverage), then the four [`dayjs` draft PRs](https://github.com/vinayaksonthalia/dayjs/pulls). | “The result is draft pull requests on our own forks. This one fixes a real SonarQube finding with full new-code coverage. All five pass the SonarQube quality gate.” |
| 2:20–2:45 | The [SonarQube Cloud page for `main`](https://sonarcloud.io/project/overview?id=vinayaksonthalia_proofshift), then `npm run verify:evidence`. | “Our own main branch passes too, and one command checks our evidence files offline. FalseGreen never merges anything itself. A person decides in the morning.” |

## Before recording

- Record Tirion live. Do not present an old session, or another AI tool, as a live Tirion session.
- The morning report (`runs/qualifying-6h-v2-report-v2.html`) is not in this repository. It is only on the computer that ran the macOS campaign.
- Say “two separate runs”. They overlapped by about 2h 55m, so never add their hours together.
- Check the SonarQube page on the day, and only say that `main` passes if it does.

## Pull-the-plug command

This is the live version, on a pinned `vercel/ms` clone. Make the clone first with the two `git` commands in [the README](../README.md#investigate-a-real-finding), and keep it inside this repository:

```sh
npm run demo:plug-test -- --repo runs/target/ms --candidate drop-millisecond --run runs/demo-plug
```

If no model is available, `npm run verify:checkpoint` runs the same kind of crash and resume with a scripted model. Say on screen that the model is scripted.
