import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDateHeldOutPatch, type DateInvestigationCandidate } from './date-investigation.ts';
import { runTirion, type TirionOptions } from './worker.ts';

type ChallengerContract = Pick<DateInvestigationCandidate, 'target' | 'witness' | 'challengerTestName'> & { testFunction?: 'it' | 'test' };

export function dateCandidateHooks(candidate: DateInvestigationCandidate) {
  return {
    ...candidate,
    finding: { rule: candidate.rule, path: candidate.target.mutation.path, line: candidate.findingLine },
    buildHeldOutPatch: (source: string) => buildDateHeldOutPatch(candidate, source),

    runChallenger: (workspacePath: string, options: Parameters<typeof runDateChallenger>[2]) =>
      runDateChallenger(candidate, workspacePath, options),
  };
}

export async function runDateChallenger(
  candidate: ChallengerContract,
  workspacePath: string,
  options: Pick<TirionOptions, 'tirionHome' | 'executable' | 'route' | 'signal'>,
) {
  const patchPaths = candidate.target.testPaths;
  const file = join(workspacePath, patchPaths[0]);
  const base = readFileSync(file, 'utf8');
  const asyncKeyword = candidate.witness.some(line => line.includes('await ')) ? 'async ' : '';
  const title = candidate.challengerTestName;
  const testBlock = [
    (candidate.testFunction ?? 'test') + '(' + JSON.stringify(title) + ', ' + asyncKeyword + '() => {',
    ...candidate.witness.map(line => '  ' + line),
    '});',
  ];
  const prompt = [
    'Return only the following top-level Vitest block with these exact lines.',
    ...testBlock,
  ].join('\n');
  const worker = await runTirion({ ...options, workspacePath, prompt, testBlock: { path: patchPaths[0], lines: testBlock } });
  if (worker.status !== 'succeeded') return { worker, accepted: false };
  const changed = readFileSync(file, 'utf8');
  if (!changed.startsWith(base)) return { worker, accepted: false };
  const addition = changed.slice(base.length).trim().split('\n').map(line => line.trim());
  const expected = testBlock.map(line => line.trim());
  const singleQuotedTitle = expected[0].replace(JSON.stringify(title), "'" + title + "'");
  if (addition[0] === singleQuotedTitle) addition[0] = expected[0];
  const accepted = addition.length === expected.length && addition.every((line, i) => line === expected[i]);
  return { worker, accepted };
}
