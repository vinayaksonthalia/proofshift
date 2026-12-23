import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { checkChange } from "./check-change.mjs";

const home = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const run = promisify(execFile);
const text = value => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

const INSTRUCTIONS = `FalseGreen finds what passing tests miss. Use check_change to test one small, realistic bug at a time.
If the result is "missed", write a focused test in the project, then call check_change again: it must now say "caught".
Do not weaken, skip or delete tests, and leave committing to the user.`;

function readRun(name) {
  const log = JSON.parse(readFileSync(new URL(`../runs/evidence/${name}`, import.meta.url), "utf8"));
  const { environment, startedAt, completedThrough, durationMinutes, plannedCases, completedCases, results, limits } = log;
  return { log: `runs/evidence/${name}`, environment, startedAt, completedThrough, durationMinutes, plannedCases, completedCases, results, limits };
}

export function createServer(root) {
  const server = new McpServer({ name: "falsegreen", version }, { instructions: INSTRUCTIONS });
  server.registerTool("check_change", {
    title: "Would the tests notice this bug?",
    description: "Copies the current npm project to a temporary folder, runs its tests, makes one small change there, and runs them again. Returns missed (tests still pass), caught, tests_already_fail or timed_out. The project's own files are not edited. It runs the project's own test script, so use it only on code you trust.",
    inputSchema: {
      file: z.string().min(1).max(500).describe("Source file to change, relative to the project folder"),
      before: z.string().min(1).max(5000).describe("Exact text to replace; it must appear once in the file"),
      after: z.string().max(5000).describe("Replacement text that acts as the bug"),
      script: z.string().max(100).optional().describe('Script in package.json that runs the tests; "test" by default')
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
  }, async args => text(await checkChange(root, args)));
  server.registerTool("verify_evidence", {
    title: "Check FalseGreen's recorded evidence",
    description: "Checks the evidence files that ship with FalseGreen, offline. This is about FalseGreen's own runs, not the current project.",
    annotations: { readOnlyHint: true, openWorldHint: false }
  }, async () => text((await run(process.execPath, ["scripts/verify-evidence.mjs"], { cwd: home })).stdout));
  server.registerTool("run_summary", {
    title: "Summarise FalseGreen's two long runs",
    description: "Returns the recorded length, cases, results and limits of FalseGreen's two separate six-hour runs. The runs overlapped, so never add their hours together.",
    annotations: { readOnlyHint: true, openWorldHint: false }
  }, async () => text([readRun("qualifying-6h-linux.json"), readRun("qualifying-6h-v2-timeline.json")]));
  return server;
}

export async function startServer() {
  const root = process.env.FALSEGREEN_PROJECT || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  await createServer(root).connect(new StdioServerTransport());
}
