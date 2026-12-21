import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDateHeldOutPatch, type DateInvestigationCandidate } from './date-investigation.ts';
import { runTirion, type TirionOptions } from './worker.ts';

export function dateCandidateHooks(candidate: DateInvestigationCandidate) {
  return {
    ...candidate,
    finding: { rule: candidate.rule, path: candidate.target.mutation.path, line: candidate.findingLine },
    buildHeldOutPatch: (source: string) => buildDateHeldOutPatch(candidate, source),

    async runChallenger(
      workspacePath: string,
      options: Pick<TirionOptions, 'tirionHome' | 'executable' | 'route' | 'signal'>,
    ) {
      const patchPaths = candidate.target.testPaths;
      const file = join(workspacePath, patchPaths[0]);
      const base = readFileSync(file, 'utf8');
      const lines = base.trimEnd().split('\n');
      const asyncKeyword = candidate.witness.some(line => line.includes('await ')) ? 'async ' : '';
      const title = candidate.challengerTestName;
      const testBlock = [
        'test(' + JSON.stringify(title) + ', ' + asyncKeyword + '() => {',
        ...candidate.witness.map(line => '  ' + line),
        '});',
      ];
      const prompt = [
        'Return one git unified diff appending this exact Vitest block to ' + patchPaths[0] + '.',
        'Use the existing final line as hunk context at line ' + lines.length + '.',
        'Keep all existing lines and other files unchanged.',
        'Existing final line: ' + lines.at(-1),
        ...testBlock,
      ].join('\n');
      const worker = await runTirion({ ...options, workspacePath, patchPaths, prompt });
      if (worker.status !== 'succeeded') return { worker, accepted: false };
      const changed = readFileSync(file, 'utf8');
      if (!changed.startsWith(base)) return { worker, accepted: false };
      const addition = changed.slice(base.length).trim().split('\n').map(line => line.trim());
      const expected = testBlock.map(line => line.trim());
      const singleQuotedTitle = expected[0].replace(JSON.stringify(title), "'" + title + "'");
      if (addition[0] === singleQuotedTitle) addition[0] = expected[0];
      const accepted = addition.length === expected.length && addition.every((line, i) => line === expected[i]);
      return { worker, accepted };
    },
  };
}
