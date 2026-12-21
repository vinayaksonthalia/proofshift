import { checkOffsetExpression, offsetSpan } from "./offset-expression.ts";
import { verifyRefactor, type MutationTarget } from "./mutation.ts";
import type { GuardedRefactorResult } from "./refactor.ts";

export async function verifyDateOffsetRefactor(request: {
  repositoryPath: string;
  target: MutationTarget;
  challengerPatch: string;
  refactorPatch: string;
}): Promise<GuardedRefactorResult> {
  const { mutation } = request.target;
  const lines = request.refactorPatch.split("\n");
  const hunkIndex = lines.findIndex(line => line.startsWith("@@ "));
  const header = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(lines[hunkIndex]);
  const deletedIndex = lines.findIndex((line, index) => index > hunkIndex && line.startsWith("-"));
  const deletedLine = Number(header?.[1]) + deletedIndex - hunkIndex - 1;
  const hunk = lines.slice(hunkIndex + 1);
  const removed = hunk.filter(line => line.startsWith("-"));
  const added = hunk.filter(line => line.startsWith("+"));
  const span = removed.length === 1 && offsetSpan(removed[0].slice(1));
  const replacement = added.length === 1 ? added[0].slice(1) : "";
  if (request.target.id !== "date-and-time" || mutation.path !== "src/parser.ts" ||
      ![303, 310].includes(mutation.line) || deletedLine !== mutation.line || !span ||
      hunk.some(line => line.startsWith("@@ ") || line.startsWith("diff --git ")) ||
      !replacement.startsWith(span.prefix) || !replacement.endsWith(span.suffix)) {
    return { passed: false, results: [], differential: { passed: false, tested: 0, mismatches: 0 }, reason: "date_scope_rejected" };
  }
  const expression = replacement.slice(span.prefix.length, span.suffix ? -span.suffix.length : undefined);
  const differential = checkOffsetExpression(expression, span.operand, true);
  if (!differential?.passed) return {
    passed: false, results: [], differential: differential ?? { passed: false, tested: 0, mismatches: 0 },
    reason: "date_offset_differential_failed",
  };
  return { ...await verifyRefactor(request), differential };
}
