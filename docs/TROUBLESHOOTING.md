# Running and troubleshooting FalseGreen

## Run an ordered campaign

Save a local manifest such as `campaign.json`. Each target needs a matching Sonar project and issue. The repository path is relative to the manifest, and the clone must be inside this repository.

```json
{
  "targets": [
    {
      "id": "ms",
      "repositoryPath": "runs/target/ms",
      "projectKey": "your-ms-sonar-project",
      "sonarBranch": "main",
      "candidates": [
        { "id": "drop-millisecond", "issueKey": "your-sonar-issue-key" }
      ]
    }
  ]
}
```

```sh
npm run campaign -- --manifest campaign.json --run runs/overnight --max-attempts 3
```

Run the same command to resume. Use a new directory when the manifest, pinned revision, or route changes. The campaign writes `campaign.json`, `events.jsonl`, and an aggregate `morning-report.html` in the run directory. It processes the supplied tests-only queue, so its duration depends on the jobs completed. Use elapsed execution and timestamped events to substantiate any claimed overnight run.

## Diagnose a run

| Symptom | Check |
| --- | --- |
| Baseline missing or stale | Confirm the Sonar token can read the target project and the latest branch analysis matches the config's Git SHA. Verify the issue belongs to that project and revision. |
| Tests fail before mutation | Check the pinned clone, Node runtime, target package manager, and dependency access. Run the registered commands in the target config to reproduce. |
| Tirion is unavailable or rate limited | Verify the absolute executable path and installed Ollama model or selected free API route. Use the worker receipt and retry within the configured budget. |
| Candidate paused with `provider_rate_limited` or `provider_unavailable` | The investigator or verifier could not reach its model, so the case keeps its stage. A campaign waits a minute and retries twice, then tries each later case once until the provider answers again. Run the same command again once the quota refills. |
| Resume refuses the checkpoint | Reuse the original run identity and wait for any active process to exit. Read the timestamped events and retain the protected patch. Use a fresh run directory for a different job. |
| Plug test refuses the run path | Choose a fresh name or direct child of the package's `runs/` directory. The smoke and plug harnesses require a real run root and private job directories. |
| Candidate waits at the quality gate | Use the Sonar task for the exact current draft head. Check that the configured GitHub check app and check name match the trusted integration. |
| Report shows missing evidence | Check the run's checkpoint stage and logs. Re-render after recording additional evidence. |

For a single investigation, run `node scripts/render-report.mjs RUN_DIRECTORY` after resuming. Use `--preview` only when presenting a labeled report preview. Keep access tokens and raw local session records out of shared logs.
