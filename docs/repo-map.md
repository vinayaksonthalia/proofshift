# Repository map

**For AI agents:** use Node.js 22.18 or later. Run `npm ci`, then `npm test` and `npm run verify:evidence`. The full suite needs Linux or macOS. Never edit files in `runs/evidence/` by hand, never commit anything else under `runs/`, and never add quality-gate suppressions.

## Start with these

1. [`src/workflow.ts`](../src/workflow.ts): the checkpointed Omega workflow
2. [`src/local-investigation.ts`](../src/local-investigation.ts): reproduces a gap, then checks and replays the new test
3. [`src/worker.ts`](../src/worker.ts): runs Tirion with limits and fallback models
4. [`src/sonar.ts`](../src/sonar.ts): checks the SonarQube gate for the exact commit

## Where is…?

| Question | Look in |
| --- | --- |
| The investigator and verifier agents | [`src/agents.ts`](../src/agents.ts) |
| How a bug is planted | [`src/mutation.ts`](../src/mutation.ts), [`src/investigation.ts`](../src/investigation.ts) |
| Overnight campaigns | [`src/campaign.ts`](../src/campaign.ts), [`src/qualifying-6h-campaign.ts`](../src/qualifying-6h-campaign.ts) |
| Crash recovery | [`src/workflow-store.ts`](../src/workflow-store.ts), [`src/plug-test.ts`](../src/plug-test.ts), [`scripts/smoke-checkpoint.mjs`](../scripts/smoke-checkpoint.mjs) |
| Draft pull requests | [`src/github.ts`](../src/github.ts) |
| The morning report | [`src/report.ts`](../src/report.ts) |
| Date library targets | `src/datefns-*.ts`, `src/dayjs-audit.ts`, `src/calendar-*.ts` |
| Proof of the runs | [`runs/evidence/`](../runs/evidence/README.md), [`scripts/verify-evidence.mjs`](../scripts/verify-evidence.mjs) |
| The MCP server and command line | [`mcp/`](../mcp/), [`bin/falsegreen.mjs`](../bin/falsegreen.mjs), [setup guide](setup-mcp.md) |
| The skill and Claude Code plugin | [`skills/falsegreen/SKILL.md`](../skills/falsegreen/SKILL.md), `.claude-plugin/` |
| The Docker demo | [`Dockerfile`](../Dockerfile), [`scripts/try-it.mjs`](../scripts/try-it.mjs) |
| Design and common problems | [Architecture](ARCHITECTURE.md), [Troubleshooting](TROUBLESHOOTING.md) |
