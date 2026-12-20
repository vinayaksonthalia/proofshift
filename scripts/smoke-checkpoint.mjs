import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";

const [, , mode, existingRun] = process.argv;
const runs = fileURLToPath(new URL("../runs/", import.meta.url));
if (!mode) mkdirSync(runs, { recursive: true });
const directory = mode ? existingRun : mkdtempSync(resolve(runs, "checkpoint-"));
const jobId = basename(directory);
const checkpointFile = resolve(directory, "checkpoint.json");
const journalFile = resolve(directory, "events.jsonl");
const record = (event) => {
  const entry = { at: new Date().toISOString(), jobId, event, pid: process.pid };
  appendFileSync(journalFile, JSON.stringify(entry) + "\n");
};
const readCheckpoint = () => JSON.parse(readFileSync(checkpointFile, "utf8"));
const selectedFinding = "boundary: add a full-year duration assertion";

if (mode) {
  const turn = ({ agent, messages }) => {
    record(agent.id);
    const input = messages.findLast((message) => message.role === "user").content;
    if (agent.id === "triage") {
      assert.equal(input, selectedFinding);
      return { content: "Triage picked " + input };
    }
    assert.equal(input, "Triage picked " + selectedFinding);
    return { content: "verified" };
  };
  const model = scriptedModel({ id: "smoke-scripted", turns: [turn, turn] });
  const triage = { id: "triage", name: "Triage", instructions: "Select the finding", model: model.id, tools: [] };
  const verify = { id: "verify", name: "Verify", instructions: "Check the finding handoff", model: model.id, tools: [] };
  const tools = new ToolRegistry();
  tools.register(tool({
    name: "candidate",
    description: "Reproduce an interrupted candidate operation",
    annotations: { idempotent: true },
    inputSchema: { finding: { type: "string" } },
    async execute({ finding }) {
      record("candidate");
      process.send?.("candidate");
      if (mode === "hang") await delay(60_000);
      return { finding };
    }
  }));
  const { workflow } = defineWorkflow({
    id: "checkpoint-probe",
    name: "Checkpoint probe",
    steps: [
      inputStep(),
      agentStep("triage", triage, { input: "{{input.finding}}" }),
      toolStep("candidate", "candidate", { arguments: { finding: "{{nodes.triage.content}}" } }),
      agentStep("verify", verify, { input: "{{nodes.candidate.content.finding}}" }),
      outputStep("final", { inputFrom: "nodes.verify.content" })
    ]
  });
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) }),
    agents: [triage, verify],
    journal: {
      store: new FileOmegaDurableTaskJournalStore(resolve(directory, "tool-journal.json")),
      runId: jobId
    },
    onEvent(event) {
      if (event.kind !== "workflow.checkpointed") return;
      writeFileSync(checkpointFile + ".tmp", JSON.stringify(event.checkpoint));
      renameSync(checkpointFile + ".tmp", checkpointFile);
    }
  });
  if (mode === "hang") await runner.run(workflow, { input: { finding: selectedFinding } });
  else {
    assert.equal(mode, "resume");
    const checkpoint = readCheckpoint();
    assert.deepEqual(checkpoint.nextNodeIds, ["candidate"]);
    const result = await runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint });
    assert.equal(result.status, "succeeded");
    assert.equal(result.output, "verified");
  }
} else {
  const spawn = (phase) => fork(fileURLToPath(import.meta.url), [phase, directory]);
  const stalled = spawn("hang");
  const stalledExit = once(stalled, "exit");
  const timeout = setTimeout(() => stalled.kill("SIGKILL"), 10_000);
  try {
    const [message] = await Promise.race([
      once(stalled, "message"),
      stalledExit.then(() => { throw new Error("Worker exited before starting candidate"); })
    ]);
    assert.equal(message, "candidate");
  } finally {
    clearTimeout(timeout);
    stalled.kill("SIGKILL");
  }
  assert.deepEqual(await stalledExit, [null, "SIGKILL"]);
  const resumed = spawn("resume");
  const resumeTimeout = setTimeout(() => resumed.kill("SIGKILL"), 10_000);
  try {
    assert.deepEqual(await once(resumed, "exit"), [0, null]);
  } finally {
    clearTimeout(resumeTimeout);
  }
  const journal = readFileSync(journalFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(journal.every((entry) => entry.jobId === jobId));
  assert.ok(journal.every((entry) => new Date(entry.at).toISOString() === entry.at));
  assert.deepEqual(journal.map(({ event }) => event), ["triage", "candidate", "candidate", "verify"]);
  assert.deepEqual(journal.map(({ pid }) => pid), [stalled.pid, stalled.pid, resumed.pid, resumed.pid]);
  console.log("Verified SIGKILL, fresh process resume and agent handoff.", directory);
}
