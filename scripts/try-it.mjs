// Replays one real FalseGreen find in Docker: no keys, no model calls, no network.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DROPPED_LINE = "D.negative ||";
const ADDED_TEST = '\nit("guards duration boundary';
// Fixed locations inside the Docker image; see the Dockerfile.
const DAYJS = "/demo/dayjs";
const JEST = "/demo/node_modules/jest/bin/jest.js";
const SOURCE_FILE = `${DAYJS}/src/plugin/duration/index.js`;
const TEST_FILE = `${DAYJS}/test/plugin/duration.test.js`;

export function dropLine(source, line) {
  const lines = source.split("\n");
  if (lines.filter(text => text.trim() === line).length !== 1) throw new Error(`Expected "${line}" exactly once`);
  return lines.filter(text => text.trim() !== line).join("\n");
}

export function splitAddedTest(source) {
  const start = source.indexOf(ADDED_TEST);
  if (start < 0) throw new Error("The added test is missing");
  return source.slice(0, start);
}

export function readCounts({ numPassedTests, numFailedTests, numTotalTests }) {
  if (!numTotalTests) throw new Error("Jest ran no tests");
  return { passed: numPassedTests, failed: numFailedTests };
}

function runTests() {
  const { stdout, stderr } = spawnSync(process.execPath, [JEST, TEST_FILE, "--json", "--coverage=false"], { cwd: DAYJS, encoding: "utf8" });
  try {
    return readCounts(JSON.parse(stdout));
  } catch (error) {
    throw new Error(`Jest did not finish: ${stderr}`, { cause: error });
  }
}

function step(label, { passed, failed }, expectFailure) {
  if ((failed > 0) !== expectFailure) throw new Error(`Unexpected result: ${label}`);
  console.log(`  ${label.padEnd(48)} ${String(passed).padStart(2)} passed, ${failed} failed`);
}

function runScript(name) {
  const { status } = spawnSync(process.execPath, [fileURLToPath(new URL(name, import.meta.url))], { stdio: "inherit" });
  if (status !== 0) throw new Error(`${name} failed`);
}

function main() {
  const original = readFileSync(SOURCE_FILE, "utf8");
  const withAddedTest = readFileSync(TEST_FILE, "utf8");
  const broken = dropLine(original, DROPPED_LINE);

  console.log("\n1. A bug that passing tests missed (Day.js, case duration-151)\n");
  try {
    writeFileSync(TEST_FILE, splitAddedTest(withAddedTest));
    step("Original code, original tests", runTests(), false);
    writeFileSync(SOURCE_FILE, broken);
    step("One line removed: -1 day now prints as 1 day", runTests(), false);
    writeFileSync(TEST_FILE, withAddedTest);
    step("Same bug, plus the test FalseGreen added", runTests(), true);
    writeFileSync(SOURCE_FILE, original);
    step("Original code, plus the test FalseGreen added", runTests(), false);
  } finally {
    writeFileSync(SOURCE_FILE, original);
    writeFileSync(TEST_FILE, withAddedTest);
  }

  console.log("\n2. Pull the plug: a real SIGKILL and resume, with a scripted model\n");
  runScript("smoke-checkpoint.mjs");
  console.log("\n3. The recorded evidence files, checked offline\n");
  runScript("verify-evidence.mjs");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
