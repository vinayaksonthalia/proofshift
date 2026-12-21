#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { SonarCloud } from "./sonar.ts";
import { runWorkflow } from "./workflow.ts";
import { assertFreeRoute, type TirionRoute } from "./worker.ts";
import type { MutationTarget } from "./mutation.ts";
import type { WorkflowStage } from "./workflow-store.ts";

function route(prefix: "AGENT" | "WORKER"): TirionRoute {
  const provider = process.env[`FALSEGREEN_${prefix}_PROVIDER`] ?? "ollama";
  if (provider !== "ollama" && provider !== "groq" && provider !== "openrouter") throw new Error("Invalid model provider");
  const defaults = { ollama: "gemma4:12b-mlx", groq: "openai/gpt-oss-120b", openrouter: "z-ai/glm-5.3:free" };
  const selected = {
    provider, model: process.env[`FALSEGREEN_${prefix}_MODEL`] || defaults[provider],
    apiKey: provider === "groq" ? process.env.GROQ_API_KEY : provider === "openrouter" ? process.env.OPENROUTER_API_KEY : undefined,
  };
  assertFreeRoute(selected);
  return selected;
}

function configureTirionHome(home: string, worker: TirionRoute) {
  const config = join(home, "config");
  mkdirSync(config, { recursive: true, mode: 0o700 });
  const authorization = worker.provider === "ollama" ? 'source = "none"' :
    'source = "environment"\nname = ' + JSON.stringify(worker.provider === "groq" ? "GROQ_API_KEY" : "OPENROUTER_API_KEY");
  const roles = ["build", "ask", "plan", "freehand", "orchestrate", "utility"];
  writeFileSync(join(config, "user-settings.toml"), [
    `build_base_model_fallback = ${JSON.stringify(worker.model)}`,
    `[provider_profiles.${worker.provider}.authentication.primary]`, authorization,
    "[model_profiles.falsegreen]", `provider_profile = "${worker.provider}"`, `base_model = ${JSON.stringify(worker.model)}`,
    "[roles]", ...roles.map(role => role + ' = "falsegreen"'),
    "[routing]", "enabled = false", "judge_enabled = false",
    "[memory]", "enabled = false", "[tools]", 'tool_descriptions = "compact_catalog"',
    "[index]", "enabled = false", "[subagents]", "enabled = false",
    "[telemetry]", "enabled = false", "[feedback]", "uploads_enabled = false",
    "",
  ].join("\n"), { mode: 0o600 });
  return home;
}

const flags = parseArgs({ options: {
  repo: { type: "string" }, run: { type: "string" }, candidate: { type: "string", default: "drop-yrs" },
  "stop-at": { type: "string" }, "max-attempts": { type: "string" }, "memory": { type: "string" },
  help: { type: "boolean", short: "h" }, "pause-for-plug-test": { type: "boolean" },
} }).values;
if (flags.help) {
  console.log("Usage: npm run demo:plug-test -- --repo <local vercel/ms clone> --run <private run directory> [--candidate drop-yrs] [--stop-at <stage>]");
} else {
  let home: string | undefined;
  try {
    if (!flags.repo || !flags.run) throw new Error("Pass both --repo and --run");
    const runDir = resolve(flags.run);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const agentRoute = route("AGENT");
    const workerRoute = route("WORKER");
    const target = JSON.parse(readFileSync(new URL("../configs/ms.json", import.meta.url), "utf8")) as MutationTarget;
    const projectKey = process.env.TARGET_SONAR_PROJECT_KEY;
    if (!projectKey) throw new Error("Set TARGET_SONAR_PROJECT_KEY");
    const tirionExecutable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
    if (!tirionExecutable) throw new Error("Set FALSEGREEN_TIRION_EXECUTABLE to the absolute Tirion binary");
    const signal = new AbortController();
    process.once("SIGINT", () => signal.abort());
    process.once("SIGTERM", () => signal.abort());
    home = mkdtempSync(join(realpathSync(tmpdir()), "falsegreen-tirion-"));
    configureTirionHome(home, workerRoute);
    const state = await runWorkflow({
      repositoryPath: realpathSync(flags.repo), runDir, target, candidateId: flags.candidate,
      issueKey: process.env.TARGET_SONAR_ISSUE_KEY || "AaKVs53yzAHrD9iMT8mX",
      sonarBranch: process.env.TARGET_SONAR_BRANCH || "main",
      sonar: new SonarCloud({ projectKey, token: process.env.SONAR_TOKEN, hostUrl: process.env.SONAR_HOST_URL }),
      agentRoute, workerRoute, tirionExecutable, tirionHome: home,
      signal: signal.signal, stopAt: flags["stop-at"] as WorkflowStage | undefined,
      maxAttempts: flags["max-attempts"] === undefined ? undefined : Number(flags["max-attempts"]),
      memoryPath: flags.memory ? resolve(flags.memory) : undefined,
    });
    console.log(JSON.stringify({ runId: state.runId, stage: state.stage, outcome: state.outcome, reason: state.reason, runDir }));
    if (flags["pause-for-plug-test"] && process.send && state.stage === "holdout" && state.challenger) {
      rmSync(home, { recursive: true, force: true });
      home = undefined;
      process.send({ event: "challenger_checkpointed", runId: state.runId });
      await delay(180_000, undefined, { signal: signal.signal });
    }
  } catch {
    console.error("FalseGreen run stopped before completion. Verify the configuration and inspect the local checkpoint.");
    process.exitCode = 1;
  } finally {
    if (home) rmSync(home, { recursive: true, force: true });
  }
}
