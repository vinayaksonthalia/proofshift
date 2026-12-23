import assert from "node:assert/strict";
import { test } from "node:test";
import { dropLine, readCounts, splitAddedTest } from "../scripts/try-it.mjs";

test("dropLine removes the one matching line and nothing else", () => {
  assert.equal(dropLine("a ||\n  D ||\nb\n", "D ||"), "a ||\nb\n");
});

test("dropLine refuses a line that is missing or not unique", () => {
  assert.throws(() => dropLine("a\n", "D ||"), /exactly once/);
  assert.throws(() => dropLine("D ||\nD ||\n", "D ||"), /exactly once/);
});

test("splitAddedTest separates the original tests from the added one", () => {
  const source = "old tests\n\nit(\"guards duration boundary x\", () => {})\n";
  assert.equal(splitAddedTest(source), "old tests\n");
  assert.throws(() => splitAddedTest("old tests\n"), /added test/);
});

test("readCounts reads Jest's passed and failed totals", () => {
  assert.deepEqual(readCounts({ numPassedTests: 30, numFailedTests: 1, numTotalTests: 31 }), { passed: 30, failed: 1 });
  assert.throws(() => readCounts({ numPassedTests: 0, numFailedTests: 0, numTotalTests: 0 }), /no tests/);
});
