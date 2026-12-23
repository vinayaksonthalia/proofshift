#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HELP = `FalseGreen: what did your passing tests miss?

  falsegreen mcp      Start the MCP server for Claude Code, Cursor, Codex and other hosts
  falsegreen verify   Check FalseGreen's recorded evidence files offline
`;

const [, , command] = process.argv;
if (command === "mcp") {
  const { startServer } = await import("../mcp/server.mjs");
  await startServer();
} else if (command === "verify") {
  const home = fileURLToPath(new URL("..", import.meta.url));
  process.exitCode = spawnSync(process.execPath, ["scripts/verify-evidence.mjs"], { cwd: home, stdio: "inherit" }).status ?? 1;
} else {
  console.log(HELP);
  if (command && command !== "help" && command !== "--help") process.exitCode = 1;
}
