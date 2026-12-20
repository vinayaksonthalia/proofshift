# FalseGreen

FalseGreen is an overnight maintenance project for strengthening tests from Sonar findings and independently verifying refactors made by Tirion.

## Checkpoint smoke test

Use Node.js 22.18 or later on macOS or Linux.

```sh
npm ci
npm run verify:checkpoint
```

The smoke test exercises the published Omega packages with a deterministic scripted provider. It checks a real SIGKILL, checkpoint recovery and a triage-to-verification handoff. Its candidate operation is a local fixture. The smoke test needs no token, external model or Sonar project. Proof logs are written under the ignored `runs/` directory.

Development tools include Tirion with the local Ollama model `gemma4:12b-mlx`, and Codex for project setup and verification.
