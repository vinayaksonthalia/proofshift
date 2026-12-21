import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gitExecutable, verificationEnv } from './verification-runtime.ts';
import type { MutationTarget } from './mutation.ts';

export type InvestigationCandidate = {
  id: string;
  target: MutationTarget;
  witness: {input: string; expected: number};
  heldOut: {input: string; expected: number};
  challengerTestName: string;
  maxAttempts: 3;
};

type ContractCase = {
  id: string;
  before: string;
  after: string;
  witness: InvestigationCandidate['witness'];
  heldOut: InvestigationCandidate['heldOut'];
};

function readPinnedFile(repositoryPath: string, revision: string, path: string) {
  const result = spawnSync(gitExecutable, ['show', revision + ':' + path], {
    cwd: repositoryPath, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 10_000,
    env: verificationEnv,
  });
  if (result.status !== 0 || result.error) throw new Error('Cannot read pinned ms contract');
  return result.stdout;
}

export function planInvestigation({repositoryPath, target}: {
  repositoryPath: string; target: MutationTarget;
}): InvestigationCandidate[] {
  if (!/^[a-f0-9]{40}$/.test(target.revision) ||
      target.mutation.path !== 'src/index.ts' ||
      target.testPaths.length !== 1 || target.testPaths[0] !== 'src/parse.test.ts') {
    throw new Error('Unsupported investigation target');
  }
  const source = readPinnedFile(repositoryPath, target.revision, target.mutation.path);
  if (createHash('sha256').update(source).digest('hex') !== target.mutation.sourceSha256) {
    throw new Error('Pinned investigation fingerprint mismatch');
  }
  const readme = readPinnedFile(repositoryPath, target.revision, 'README.md');
  const cases = buildContractCases(source, readme);
  const mutations = new Set<string>();
  const candidates = cases.map(item => {
    const {mutation} = target;
    let before = item.before;
    let after = item.after;
    const changed = source.replace(before, after);
    // Keep the exact registered Sonar expression for the primary mutation.
    if (item.id === 'drop-yrs') {
      if (source.replace(mutation.before, mutation.after) !== changed) {
        throw new Error('Primary investigation mutation differs from registered target');
      }
      before = mutation.before;
      after = mutation.after;
    }
    const offset = source.indexOf(before);
    if (!before || offset < 0 || source.indexOf(before, offset + 1) !== -1 ||
        source.slice(0, offset).split('\n').length !== mutation.line ||
        before === after || mutations.has(changed)) {
      throw new Error('Invalid or duplicate investigation mutation');
    }
    mutations.add(changed);
    return {
      id: item.id,
      target: {...target, mutation: {...mutation, before, after}},
      witness: item.witness,
      heldOut: item.heldOut,
      challengerTestName: item.id === 'drop-yrs' ? 'parses the abbreviated plural year unit' :
        'covers ms contract: ' + item.id,
      maxAttempts: 3 as const,
    };
  });
  // Process the registered finding first, then the rest of the documented contract.
  const primary = candidates.find(candidate => candidate.id === 'drop-yrs');
  if (!primary || candidates.length !== 39) throw new Error('Incomplete ms investigation contract');
  return [primary, ...candidates.filter(candidate => candidate !== primary)];
}

export function buildChallengerPrompt(
  candidate: Pick<InvestigationCandidate, 'target'>,
  context: { source: string; contract: string; tests: string; finding: unknown },
): string {
  const { path, line, before, after } = candidate.target.mutation;
  return [
    'What regression assertion would detect this surviving mutation while protecting the public contract?',
    'Choose a fresh duration string for parse and independently calculate the correct numeric result in milliseconds.',
    'Return only a JSON object with the keys input (string) and expected (finite number).',
    'Sonar finding: ' + JSON.stringify(context.finding),
    'Mutation: ' + JSON.stringify({ path, line, before, after }),
    'Public documentation:\n' + context.contract.split('\n').filter(line =>
      /^type (Milliseconds|Seconds|Minutes|Hours|Days|Weeks|Months|Years) |^- If you pass/.test(line)).join('\n'),
    'Original source:\n' + context.source.split('\n').slice(0, 148).join('\n'),
    'Existing test calls:\n' + context.tests.split('\n').filter(line => /expect\(|^import /.test(line)).join('\n'),
  ].join('\n');
}

export function buildHeldOutPatch(candidate: InvestigationCandidate, testSource: string): {
  challengerPatch: string; challengerTestName: string;
} {
  if (!testSource.endsWith('\n')) throw new Error('Cannot append safely to test source');
  const lines = testSource.slice(0, -1).split('\n');
  const path = candidate.target.testPaths[0];
  if (path !== 'src/parse.test.ts') throw new Error('Unsupported held-out test path');
  const challengerTestName = 'independent ms contract: ' + candidate.id;
  if (testSource.includes(challengerTestName)) throw new Error('Duplicate held-out test');
  const assertion = '  expect(parse(' + JSON.stringify(candidate.heldOut.input) + ')).toBe(' +
    candidate.heldOut.expected + ');';
  const addition = ['', 'it(' + JSON.stringify(challengerTestName) + ', () => {', assertion, '});'];
  return {
    challengerTestName,
    challengerPatch: [
      'diff --git a/' + path + ' b/' + path,
      '--- a/' + path,
      '+++ b/' + path,
      '@@ -' + lines.length + ',1 +' + lines.length + ',' + (addition.length + 1) + ' @@',
      ' ' + lines.at(-1),
      ...addition.map(line => '+' + line),
      '',
    ].join('\n'),
  };
}

function buildContractCases(source: string, readme: string): ContractCase[] {
  // Map of unit families to their multipliers
  const multipliers: Readonly<Record<string, number>> = {
    Milliseconds: 1,
    Seconds: 1000,
    Minutes: 60000,
    Hours: 3600000,
    Days: 86400000,
    Weeks: 604800000,
    Months: 2629800000,
    Years: 31557600000,
  };

  // Collect all aliases from the README
  const aliasToMultiplier = new Map<string, number>();
  const seenFamilies = new Set<string>();

  for (const line of readme.split('\n')) {
    if (!line.startsWith('type ') || line.length > 256) continue;
    const equals = line.indexOf('=');
    if (equals < 0) continue;
    const family = line.slice('type '.length, equals).trim();
    if (!Object.hasOwn(multipliers, family)) continue;
    const defs = line.slice(equals + 1);
    if (seenFamilies.has(family)) throw new Error('Duplicate documented unit family');
    seenFamilies.add(family);
    const defsArray = defs.split('|').map(def => /^'([a-z]+)'$/.exec(def.trim())?.[1]);
    for (const alias of defsArray) {
      if (!alias || aliasToMultiplier.has(alias)) throw new Error('Invalid or duplicate documented alias');
      aliasToMultiplier.set(alias, multipliers[family]);
    }
  }

  // Ensure we have exactly 34 unique aliases
  const aliases = [...aliasToMultiplier.keys()];
  const pattern = /\(\?<unit>([^)]+)\)/.exec(source)?.[1];
  if (!pattern) throw new Error('Cannot find the pinned unit regex');
  const tokens = pattern.split('|');
  const expanded = tokens.flatMap(token => /^[a-z]+s\?$/.test(token)
    ? [token.slice(0, -2), token.slice(0, -1)] : [token]);
  if (seenFamilies.size !== Object.keys(multipliers).length || aliases.length !== 34 ||
      expanded.length !== aliases.length || new Set(expanded).size !== expanded.length ||
      expanded.some(alias => !aliasToMultiplier.has(alias))) {
    throw new Error('README aliases differ from the pinned regex');
  }

  const cases: ContractCase[] = [];

  // Remove exactly one documented alias from the original alternation.
  for (const [alias, mult] of aliasToMultiplier) {
    const before = pattern;
    const after = tokens.flatMap(token => {
      if (token === alias) return [];
      if (!token.endsWith('s?')) return token;
      if (token.slice(0, -2) === alias) return token.slice(0, -1);
      if (token.slice(0, -1) === alias) return token.slice(0, -2);
      return token;
    }).join('|');
    const id = `drop-${alias}`;

    const witness = { input: `2${alias}`, expected: 2 * mult };
    const heldOut = { input: `-3 ${alias.toUpperCase()}`, expected: -3 * mult };

    cases.push({ id, before, after, witness, heldOut });
  }

  // Five exact independent cases
  const exactCases: ContractCase[] = [
    {
      id: 'case-sensitivity',
      before: ')?$/i.exec(',
      after: ')?$/.exec(',
      witness: { input: '2MS', expected: 2 },
      heldOut: { input: '-3 Ms', expected: -3 },
    },
    {
      id: 'space-separator',
      before: '+) *(?<unit>',
      after: '+)()(?<unit>',
      witness: { input: '2 ms', expected: 2 },
      heldOut: { input: '-3 MS', expected: -3 },
    },
    {
      id: 'require-unit',
      before: ')?$/i.exec(',
      after: ')$/i.exec(',
      witness: { input: '2', expected: 2 },
      heldOut: { input: '-3', expected: -3 },
    },
    {
      id: 'require-positive',
      before: '(?<value>-?',
      after: '(?<value>',
      witness: { input: '-2ms', expected: -2 },
      heldOut: { input: '-3MS', expected: -3 },
    },
    {
      id: 'require-leading-digit',
      before: '(?<value>-?\\d*',
      after: '(?<value>-?\\d+',
      witness: { input: '.2ms', expected: 0.2 },
      heldOut: { input: '-.3MS', expected: -0.3 },
    },
  ];

  cases.push(...exactCases);
  return cases;
}
