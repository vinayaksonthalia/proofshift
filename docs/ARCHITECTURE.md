# Architecture

FalseGreen binds each investigation to a checked-in target config, Git revision, mutation, and SonarQube Cloud finding. The `ms` and `date-and-time` configs define the source and test scope; local pinned adapters in `src/datefns-audit.ts`, `src/datefns-tz-audit.ts`, and `src/dayjs-audit.ts` extend screening and up-to-378-zone replay across `date-fns` and `iamkun/dayjs` using local `eslint-plugin-sonarjs` findings.

```mermaid
flowchart TD
    A["Pinned Git revision and Sonar finding"] --> B["Original suite and deterministic mutation in a Git worktree"]
    B --> C["Omega investigator delegates a surviving mutation"]
    C --> D["Supervised Tirion proposes a regression test"]
    D --> E["Original passes and mutant fails at the intended assertion"]
    E --> F["Omega verifier checks a held-out replay and protects the test"]
    F --> G["Tirion proposes a scoped refactor"]
    F --> I["Morning report"]
    G --> H["Frozen tests, differential checks and independent review"]
    H --> J["Optional fork draft and exact SHA quality gate"]
    J --> I
    B -. "Insufficient evidence" .-> I
    H -. "Insufficient evidence" .-> I
    K["Atomic checkpoint and timestamped event log"] -. "Resume same run" .-> E
```

- The investigator receives the Sonar finding and the public mutation witness. The verifier receives replay evidence in a separate Omega execution. The deterministic checks bind a test failure to its registered assertion and preserve the verified patch by digest.
- Tirion runs headless with an allowlisted zero-cost provider route, an ordered multi-tier failover chain (`src/worker.ts`, full `previousWorkers` escalation in `src/workflow.ts` and `src/local-investigation.ts`), a confined temporary settings directory (`TMPDIR` pinned to `tirionHome`), a bounded attempt budget, and constrained tool access. The workflow records structured receipts. The optional `--memory` path stores Omega memory on disk.
- The run directory holds an identity-bound checkpoint, a process lock, and timestamped events. A restarted worker reopens the checkpoint and verifies stored patch digests. The campaign keeps a separate queue checkpoint and reconciles completed child runs into its aggregate report.
- The [MCP server](setup-mcp.md) is separate from this pipeline. Its `check_change` tool runs one change against a project's own tests in a temporary copy, without Omega or Tirion.
- Publication targets a configured fork. A resumed request reconciles its deterministic branch and draft before creating anything. Candidate acceptance requires the expected GitHub check app, current PR head, Sonar task, analyzed SHA, and passing gate to agree.
