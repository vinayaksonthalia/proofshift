import { verifyRefactor, type MutationTarget } from "./mutation.ts";
import type { GuardedRefactorResult } from "./refactor.ts";

export async function verifyDateOffsetRefactor(request: {
  repositoryPath: string;
  target: MutationTarget;
  challengerPatch: string;
  refactorPatch: string;
}): Promise<GuardedRefactorResult> {
  const { mutation } = request.target;
  const variable = mutation.line === 303 ? "result.value" : "value";
  const original = "(" + variable + " / 100 | 0)";
  const replacement = "Math.trunc(" + variable + " / 100)";
  const lines = request.refactorPatch.split("\n");
  const hunkIndex = lines.findIndex(line => line.startsWith("@@ "));
  const header = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(lines[hunkIndex]);
  const deletedIndex = lines.findIndex((line, index) => index > hunkIndex && line.startsWith("-"));
  const deletedLine = Number(header?.[1]) + deletedIndex - hunkIndex - 1;
  const removed = lines.filter(line => line.startsWith("-") && !line.startsWith("--- "));
  const added = lines.filter(line => line.startsWith("+") && !line.startsWith("+++ "));
  if (request.target.id !== "date-and-time" || mutation.path !== "src/parser.ts" ||
      ![303, 310].includes(mutation.line) || deletedLine !== mutation.line || removed.length !== 1 || added.length !== 1 ||
      !removed[0].includes(original) || added[0].slice(1) !== removed[0].slice(1).replace(original, replacement)) {
    return { passed: false, results: [], differential: { passed: false, tested: 0, mismatches: 0 }, reason: "date_scope_rejected" };
  }

  // The pinned token grammar permits hours 00 through 19 and minutes 00 through 59.
  // Exercise every signed input, including signed zero and the no-match zero.
  const truncation = new Int32Array(1);
  let tested = 0;
  let mismatches = 0;
  for (const sign of [-1, 1]) {
    for (let hours = 0; hours < 20; hours++) {
      for (let minutes = 0; minutes < 60; minutes++) {
        const offset = sign * (hours * 100 + minutes);
        truncation[0] = offset / 100;
        const originalValue = truncation[0] * -60 - offset % 100;
        const refactoredValue = Math.trunc(offset / 100) * -60 - offset % 100;
        tested++;
        if (!Object.is(originalValue, refactoredValue)) mismatches++;
      }
    }
  }
  const differential = { passed: mismatches === 0, tested, mismatches };
  if (!differential.passed) return { passed: false, results: [], differential, reason: "date_offset_differential_failed" };
  return { ...await verifyRefactor(request), differential };
}
