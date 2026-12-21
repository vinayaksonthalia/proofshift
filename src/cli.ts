#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { GitHubFork } from "./github.ts";
import { SonarCloud } from "./sonar.ts";
import { runWorkflow } from "./workflow.ts";
import { configureTirionHome, route } from "./cli-config.ts";
import type { MutationTarget } from "./mutation.ts";
import type { WorkflowStage } from "./workflow-store.ts";

const flags = parseArgs({ options: {
  repo: { type: "string" }, run: { type: "string" }, candidate: { type: "string" }, target: { type: "string", default: "ms" },
  "stop-at": { type: "string" }, "max-refactor-attempts": { type: "string" }, "max-attempts": { type: "string" }, "memory": { type: "string" },
  publish: { type: "boolean" }, "sonar-task": { type: "string" },
  help: { type: "boolean", short: "h" }, "pause-for-plug-test": { type: "boolean" },
} }).values;
if (flags.help) {
  console.log("Usage: npm run investigate -- --repo <local pinned clone> --run <private run directory> [--target ms|date-and-time] [--candidate <id>] [--stop-at <stage>] [--publish] [--sonar-task <task ID>]");
} else {
  let home: string | undefined;
  try {
    if (!flags.repo || !flags.run) throw new Error("Pass both --repo and --run");
    const runDir = resolve(flags.run);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const agentRoute = route("AGENT");
    const workerRoute = route("WORKER");
    if (flags.target !== "ms" && flags.target !== "date-and-time") throw new Error("Unsupported target");
    const target = JSON.parse(readFileSync(new URL("../configs/" + flags.target + ".json", import.meta.url), "utf8")) as MutationTarget;
    const projectKey = process.env.TARGET_SONAR_PROJECT_KEY;
    if (!projectKey) throw new Error("Set TARGET_SONAR_PROJECT_KEY");
    const tirionExecutable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
    if (!tirionExecutable) throw new Error("Set FALSEGREEN_TIRION_EXECUTABLE to the absolute Tirion binary");
    const signal = new AbortController();
    process.once("SIGINT", () => signal.abort());
    process.once("SIGTERM", () => signal.abort());
    home = mkdtempSync(join(realpathSync(tmpdir()), "falsegreen-tirion-"));
    configureTirionHome(home, workerRoute);
    let publication;
    if (flags.publish || flags["sonar-task"]) {
      const { GITHUB_FORK_OWNER: owner, GITHUB_FORK_REPO: repo, GITHUB_TOKEN: token,
        GITHUB_CHECK_NAME: checkName, GITHUB_CHECK_APP_SLUG: slug, GITHUB_CHECK_APP_ID: rawId } = process.env;
      if (!owner || !repo || (flags.publish && !token)) throw new Error("Incomplete GitHub fork configuration");
      const id = Number(rawId);
      if (flags["sonar-task"] && (!checkName || !slug || !Number.isSafeInteger(id) || id < 1)) {
        throw new Error("Incomplete GitHub check configuration");
      }
      publication = {
        fork: new GitHubFork({ owner, repo, upstream: target.id === "ms" ? "vercel/ms" : "knowledgecode/date-and-time", token }),
        write: flags.publish === true,
        verification: flags["sonar-task"] && checkName && slug ? { taskId: flags["sonar-task"], checkName, checkApp: { slug, id } } : undefined,
      };
    }
    const state = await runWorkflow({
      repositoryPath: realpathSync(flags.repo), runDir, target, candidateId: flags.candidate ?? (target.id === "date-and-time" ? "compact-positive-offset" : undefined),
      issueKey: process.env.TARGET_SONAR_ISSUE_KEY ||
        (target.id === "ms" ? "AaKVs53yzAHrD9iMT8mX" : "AaKXKrRLn2ozlmCDaIxo"),
      sonarBranch: process.env.TARGET_SONAR_BRANCH || (target.id === "ms" ? "main" : "master"),
      sonar: new SonarCloud({ projectKey, token: process.env.SONAR_TOKEN, hostUrl: process.env.SONAR_HOST_URL }),
      publication, agentRoute, workerRoute, tirionExecutable, tirionHome: home,
      signal: signal.signal, stopAt: flags["stop-at"] as WorkflowStage | undefined,
      maxRefactorAttempts: flags["max-refactor-attempts"] === undefined ? undefined : Number(flags["max-refactor-attempts"]),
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
