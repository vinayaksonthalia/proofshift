import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { MutationTarget } from './mutation.ts';
import { gitExecutable, verificationEnv } from './verification-runtime.ts';

export type DateInvestigationCandidate = {
  id: string;
  rule: 'typescript:S1541' | 'typescript:S3358' | 'typescript:S7767';
  issueKey?: string;
  findingLine: number;
  target: MutationTarget;
  witness: readonly string[];
  heldOut: readonly string[];
  challengerTestName: string;
  maxAttempts: 3;
};

const revision = 'e991f0cc06bd24da41227cd1859edcb8b92f2f42';
const validationPath = 'src/isValid.ts';
const validationTest = 'tests/isValid.spec.ts';

const boundaries = [
  ['millisecond-upper', 68, 'range(pr.S ?? base.S, 0, 999)', 'range(pr.S ?? base.S, 0, 1000)', 'S', 1000, 999, '12:00', '13:00', 'HH:mm'],
  ['millisecond-lower', 68, 'range(pr.S ?? base.S, 0, 999)', 'range(pr.S ?? base.S, -1, 999)', 'S', -1, 0, '12:00', '13:00', 'HH:mm'],
  ['second-lower', 67, 'range(pr.s ?? base.s, 0, 59)', 'range(pr.s ?? base.s, -1, 59)', 's', -1, 0, '12:00', '13:00', 'HH:mm'],
  ['second-upper', 67, 'range(pr.s ?? base.s, 0, 59)', 'range(pr.s ?? base.s, 0, 60)', 's', 60, 59, '12:00', '13:00', 'HH:mm'],
  ['minute-upper', 66, 'range(pr.m ?? base.m, 0, 59)', 'range(pr.m ?? base.m, 0, 60)', 'm', 60, 59, '12', '13', 'HH'],
  ['hour-upper', 48, '[0, 23]', '[0, 24]', 'H', 24, 23, '30', '31', 'mm'],
  ['month-upper', 61, 'range(month, 1, 12)', 'range(month, 1, 13)', 'M', 13, 12, '12:00', '13:00', 'HH:mm'],
  ['year-upper', 60, 'range(year, 1, 9999)', 'range(year, 1, 10000)', 'Y', 10000, 9999, '12:00', '13:00', 'HH:mm'],
] as const;

type CandidateContract = Omit<DateInvestigationCandidate, 'target' | 'challengerTestName' | 'maxAttempts'> & {
  path: string;
  testPath: string;
  line: number;
  before: string;
  after: string;
  sourceSha256: string;
};

function rangeAssertion(input: string, format: string, key: string, value: number, expected: boolean) {
  return 'expect(isValid(' + JSON.stringify(input) + ', ' + JSON.stringify(format) +
    ', { defaultDate: { ' + key + ': ' + value + ' } })).toBe(' + expected + ');';
}

function contractCases(): CandidateContract[] {
  const sourceSha256 = 'eca5750b6cc77eacb32332f02e32ac497b0265947c692d5ff56ba1b7418f722a';
  return [
    ...boundaries.map(([id, line, before, after, key, invalid, edge, input, other, format]): CandidateContract => ({
      id, rule: 'typescript:S1541', findingLine: 46, path: validationPath, testPath: validationTest,
      line, before, after, sourceSha256,
      witness: [rangeAssertion(input, format, key, edge, true), rangeAssertion(input, format, key, invalid, false)],
      heldOut: [rangeAssertion(other, format, key, invalid, false)],
    })),
    ...([
      ['compact-positive-offset', 303, 'AaKXKrRLn2ozlmCDaIxo', 'result.value', '+0545', '+0130', 'Z'],
      ['colon-positive-offset', 310, 'AaKXKrRLn2ozlmCDaIxp', 'value', '+05:45', '+01:30', 'ZZ'],
    ] as const).map(([id, line, issueKey, value, input, other, token]): CandidateContract => ({
      id, rule: 'typescript:S7767', findingLine: line, issueKey,
      path: 'src/parser.ts', testPath: 'tests/parse.spec.ts', line,
      sourceSha256: '7f1c091d34da820d03a5417289838f042855f018a1b8958ea2790bcb7ff6a199',
      before: '(' + value + ' / 100 | 0) * -60',
      after: 'Math.ceil(' + value + ' / 100) * -60',
      witness: ["expect(parse('2024-01-01 09:00 " + input + "', 'YYYY-MM-DD HH:mm " + token +
        "').toISOString()).toBe('2024-01-01T03:15:00.000Z');"],
      heldOut: ["expect(parse('2024-07-01 00:15 " + other + "', 'YYYY-MM-DD HH:mm " + token +
        "').toISOString()).toBe('2024-06-30T22:45:00.000Z');"],
    })),
    {
      id: 'buddhist-year-offset', rule: 'typescript:S3358', findingLine: 17,
      path: validationPath, testPath: validationTest, line: 17, sourceSha256,
      before: "options?.calendar === 'buddhist' ? 543 : 0",
      after: "options?.calendar === 'buddhist' ? 542 : 0",
      witness: ["expect(isValid('0543-01-01', 'YYYY-MM-DD', { calendar: 'buddhist' })).toBe(false);"],
      heldOut: ["expect(isValid('0543-02-28', 'YYYY-MM-DD', { calendar: 'buddhist' })).toBe(false);"],
    },
    {
      id: 'fractional-minute-offset', rule: 'typescript:S1541', findingLine: 26,
      path: 'src/parse.ts', testPath: 'tests/parse.spec.ts', line: 46,
      sourceSha256: '4c3f82855058b9d29a145563d2156afbe27cf10a2370f31efd7ea498a7492317',
      before: 'Math.trunc(pr.m ?? base.m) + (offset ?? 0)', after: '(pr.m ?? base.m) + (offset ?? 0)',
      witness: ["expect(parse('12', 'HH', { defaultDate: { Y: 2024, m: 1.5, Z: -540 } }).toISOString()).toBe('2024-01-01T03:01:00.000Z');"],
      heldOut: ["expect(parse('03', 'HH', { defaultDate: { Y: 2025, m: 2.75, Z: -350 } }).toISOString()).toBe('2024-12-31T21:12:00.000Z');"],
    },
    {
      id: 'english-short-weekday', rule: 'typescript:S3358', findingLine: 33,
      path: 'src/locales/en.ts', testPath: 'tests/ignoreCase.spec.ts', line: 34,
      sourceSha256: 'f4945e8eb129eb22911a7046c768716fad2bfd891be3e968b7d2510281cbee0a',
      before: '? list.ddd\n        : list.dd;', after: '? list.dd\n        : list.dd;',
      witness: ["const locale = (await importLocales()).find(item => item.getLocale() === 'en');",
        "expect(format(new Date(2024, 0, 1), 'ddd', { locale })).toBe('Mon');"],
      heldOut: ["const locale = (await importLocales()).find(item => item.getLocale() === 'en');",
        "expect(format(new Date(2024, 0, 2), 'ddd', { locale })).toBe('Tue');"],
    },
  ];
}

function pinnedSource(repositoryPath: string, path: string) {
  const result = spawnSync(gitExecutable, ['show', revision + ':' + path], {
    cwd: repositoryPath, env: verificationEnv, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0 || result.error) throw new Error('Cannot read pinned date-and-time source');
  return result.stdout;
}

export function planDateInvestigation({repositoryPath, target}: {
  repositoryPath: string; target: MutationTarget;
}): DateInvestigationCandidate[] {
  if (target.id !== 'date-and-time' || target.revision !== revision ||
      target.repository !== 'https://github.com/knowledgecode/date-and-time.git') {
    throw new Error('Unsupported date-and-time investigation target');
  }
  const sources = new Map<string, string>();
  return contractCases().map(({id, rule, findingLine, issueKey, path, testPath, line, before, after,
    sourceSha256, witness, heldOut}) => {
    const source = sources.get(path) ?? pinnedSource(repositoryPath, path);
    sources.set(path, source);
    const offset = source.indexOf(before);
    if (createHash('sha256').update(source).digest('hex') !== sourceSha256 || offset < 0 ||
        path === testPath || source.slice(0, offset).split('\n').length !== line ||
        source.indexOf(before, offset + before.length) !== -1) {
      throw new Error('Date-and-time contract mutation does not match pinned source');
    }
    return {
      id, rule, findingLine, ...(issueKey ? {issueKey} : {}), witness, heldOut, maxAttempts: 3,
      challengerTestName: 'preserves date-and-time contract: ' + id,
      target: {...target, testPaths: [testPath], mutation: {path, line, before, after, sourceSha256}},
    };
  });
}

export function buildDateChallengerPrompt(candidate: DateInvestigationCandidate, testSource: string): string {
  return [
    'Return one git unified diff appending one Vitest test to ' + candidate.target.testPaths[0] + '.',
    'Keep all existing lines and other files unchanged. Use test title ' + JSON.stringify(candidate.challengerTestName) + '.',
    'Use these exact assertions (use an async test when needed):\n' + candidate.witness.join('\n'),
    'Pinned test file contents:\n' + testSource,
  ].join('\n');
}

export function buildDateTestPatch(path: string, challengerTestName: string, statements: readonly string[], testSource: string, testFunction: 'test' | 'it' = 'test') {
  if (!testSource.endsWith('\n')) throw new Error('Date-and-time tests must end with a newline');
  const lines = testSource.slice(0, -1).split('\n');
  if (testSource.includes(challengerTestName)) throw new Error('Duplicate challenger test');
  const asyncKeyword = statements.some(line => line.includes('await ')) ? 'async ' : '';
  const addition = ['', testFunction + '(' + JSON.stringify(challengerTestName) + ', ' + asyncKeyword + '() => {',
    ...statements.map(line => '  ' + line), '});'];
  return {
    challengerTestName,
    challengerPatch: [
      'diff --git a/' + path + ' b/' + path, '--- a/' + path, '+++ b/' + path,
      '@@ -' + lines.length + ',1 +' + lines.length + ',' + (addition.length + 1) + ' @@',
      ' ' + lines.at(-1), ...addition.map(line => '+' + line), '',
    ].join('\n'),
  };
}

export function buildDateHeldOutPatch(candidate: DateInvestigationCandidate, testSource: string) {
  return buildDateTestPatch(candidate.target.testPaths[0], 'independent date-and-time contract: ' + candidate.id,
    candidate.heldOut, testSource);
}
