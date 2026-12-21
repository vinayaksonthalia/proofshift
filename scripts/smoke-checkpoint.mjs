import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, constants, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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

const [, , mode, ...extra] = process.argv;
const runs = fileURLToPath(new URL("../runs", import.meta.url));
assert.equal(extra.length, 0, "Unexpected arguments");
if (mode === undefined) mkdirSync(runs, { recursive: true, mode: 0o700 });
const root = lstatSync(runs);
assert.ok(root.isDirectory() && (root.mode & 0o022) === 0, "Invalid runs directory");

function workerDirectory() {
  assert.ok((mode === "hang" || mode === "resume") && process.send, "Invalid worker mode");
  const path = process.cwd();
  assert.ok(dirname(path) === runs && /^checkpoint-[a-zA-Z0-9]{6}$/.test(basename(path)), "Invalid checkpoint directory");
  const stat = lstatSync(path);
  assert.ok(stat.isDirectory() && (stat.mode & 0o077) === 0, "Expected a private checkpoint directory");
  return path;
}

const directory = mode === undefined ? mkdtempSync(join(runs, "checkpoint-")) : workerDirectory();
const jobId = basename(directory);
const checkpointFile = join(directory, "checkpoint.json");
const journalFile = join(directory, "events.jsonl");
const toolJournalFile = join(directory, "tool-journal.json");
const readOptions = { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NOFOLLOW };
const appendOptions = {
  mode: 0o600,
  flag: constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW
};
const record = (event) => {
  const entry = { at: new Date().toISOString(), jobId, event, pid: process.pid };
  appendFileSync(journalFile, JSON.stringify(entry) + "\n", appendOptions);
};
const readCheckpoint = () => JSON.parse(readFileSync(checkpointFile, readOptions));
const selectedFinding = "boundary: add a full-year duration assertion";

if (mode) {
  const journal = lstatSync(toolJournalFile, { throwIfNoEntry: false });
  assert.ok(!journal || (journal.isFile() && journal.nlink === 1), "Invalid checkpoint tool journal");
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
      store: new FileOmegaDurableTaskJournalStore(toolJournalFile),
      runId: jobId
    },
    onEvent(event) {
      if (event.kind !== "workflow.checkpointed") return;
      writeFileSync(checkpointFile + ".tmp", JSON.stringify(event.checkpoint), { flag: "wx", mode: 0o600 });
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
  const spawn = (phase) => fork(fileURLToPath(import.meta.url), [phase], { cwd: directory });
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
  const journal = readFileSync(journalFile, readOptions).trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(journal.every((entry) => entry.jobId === jobId));
  assert.ok(journal.every((entry) => new Date(entry.at).toISOString() === entry.at));
  assert.deepEqual(journal.map(({ event }) => event), ["triage", "candidate", "candidate", "verify"]);
  assert.deepEqual(journal.map(({ pid }) => pid), [stalled.pid, stalled.pid, resumed.pid, resumed.pid]);
  console.log("Verified SIGKILL, fresh process resume and agent handoff.", directory);
}
