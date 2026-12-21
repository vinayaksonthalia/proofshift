import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InvestigationCandidate } from './investigation.ts';
import { verifyRefactor, type MutationTarget, type SuiteResult } from './mutation.ts';
import { gitExecutable, verificationDirectory, verificationEnv } from './verification-runtime.ts';

export type DifferentialResult = {
  passed: boolean;
  tested: number;
  mismatches: number;
};
export type GuardedRefactorResult = {
  passed: boolean;
  results: SuiteResult[];
  differential: DifferentialResult;
  reason?: string;
};

type RefactorRequest = {
  repositoryPath: string;
  target: MutationTarget;
  challengerPatch: string;
  refactorPatch: string;
};

function git(cwd: string, args: string[], input?: string): string {
  const result = spawnSync(gitExecutable, ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, input, encoding: 'utf8', env: verificationEnv, timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error) throw new Error('Cannot validate refactor patch');
  return result.stdout;
}

export function buildRefactorPrompt(candidate: InvestigationCandidate, source: string): string {
  const {path, line} = candidate.target.mutation;
  const context = source.split('\n').slice(line - 2, line + 2).join('\n');
  return [
    'Return one valid git unified diff for ' + path + ' with a single hunk around line ' + line + '.',
    'Address Sonar typescript:S8786 by rewriting the numeric part so digit repetitions cannot overlap.',
    'Use disjoint alternatives for digit-leading numbers and leading decimals. Preserve optional minus, ' +
      'reject trailing decimal points, and keep the named capture groups, unit grammar, anchors and flag exactly.',
    'Replace only the regex line. Use surrounding lines as unified diff context, preserving indentation.',
    'Source context starting at line ' + (line - 1) + ':\n' + context,
  ].join('\n');
}

function applyToPinnedSource(request: RefactorRequest, source: string): string {
  const path = request.target.mutation.path;
  const patch = request.refactorPatch;
  if (path !== 'src/index.ts' || !patch || Buffer.byteLength(patch) > 60_000 ||
      /^(?:old mode|new mode|new file mode|deleted file mode|rename from|rename to|copy from|copy to|GIT binary patch|Binary files)(?: |$)/m.test(patch)) {
    throw new Error('Refactor must modify the pinned source file only');
  }
  const root = verificationDirectory('refactor-check', realpathSync(request.repositoryPath));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, path), source);
    const entries = git(root, ['apply', '--numstat', '-z'], patch);
    if (!/^1\t1\tsrc\/index\.ts\0$/.test(entries)) {
      throw new Error('Refactor must replace exactly one source line');
    }
    git(root, ['apply', '--check'], patch);
    git(root, ['apply'], patch);
    return readFileSync(join(root, path), 'utf8');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

function extractRegex(line: string): string {
  const match = /^\s*\/([A-Za-z0-9^$\\.*+?()[\]|:<>{}, -]+)\/i\.exec\($/.exec(line);
  if (!match || !match[1].startsWith('^') || !match[1].endsWith('$') ||
      !match[1].includes('(?<value>') || !match[1].includes('(?<unit>')) {
    throw new Error('Refactor must preserve the anchored named-group regex literal');
  }
  return match[1];
}

function checkRegexOnly(source: string, modified: string, line: number): {before: string; after: string} {
  const originalLines = source.split('\n');
  const candidateLines = modified.split('\n');
  if (originalLines.length !== candidateLines.length ||
      originalLines.some((value, index) => index !== line - 1 && value !== candidateLines[index]) ||
      originalLines[line - 1] === candidateLines[line - 1]) {
    throw new Error('Refactor changes protected source outside the finding');
  }
  return {before: extractRegex(originalLines[line - 1]), after: extractRegex(candidateLines[line - 1])};
}

function compareRegex(before: string, after: string, inputs: string[]): DifferentialResult {
  // Execute bounded differential checks in a child, so pathological patterns cannot hang the verifier.
  const script = `
    const {before,after,inputs} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    const baseline = new RegExp(before,'i');
    const candidate = new RegExp(after,'i');
    function outcome(regex, input) {
      const match = regex.exec(input);
      return match ? [match[0], match.index, match.groups?.value, match.groups?.unit] : null;
    }
    let mismatches = 0;
    for (const input of inputs) {
      if (JSON.stringify(outcome(baseline,input)) !== JSON.stringify(outcome(candidate,input))) mismatches++;
    }
    process.stdout.write(JSON.stringify({tested:inputs.length,mismatches}));
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    input: JSON.stringify({before, after, inputs}), encoding: 'utf8', env: verificationEnv,
    timeout: 10_000, maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0 || result.error) return {passed: false, tested: 0, mismatches: 0};
  try {
    const {tested, mismatches} = JSON.parse(result.stdout);
    if (tested !== inputs.length || !Number.isSafeInteger(mismatches) ||
        mismatches < 0 || mismatches > tested) return {passed: false, tested: 0, mismatches: 0};
    return {passed: tested > 0 && mismatches === 0, tested, mismatches};
  } catch {
    return {passed: false, tested: 0, mismatches: 0};
  }
}

export async function verifyGuardedRefactor(request: RefactorRequest): Promise<GuardedRefactorResult> {
  let differential: DifferentialResult = {passed: false, tested: 0, mismatches: 0};
  try {
    const {repositoryPath, target} = request;
    if (!/^[a-f0-9]{40}$/.test(target.revision) || target.mutation.path !== 'src/index.ts' ||
        target.mutation.line !== 78) throw new Error('Unsupported refactor target');
    const source = git(repositoryPath, ['show', target.revision + ':' + target.mutation.path]);
    if (createHash('sha256').update(source).digest('hex') !== target.mutation.sourceSha256) {
      throw new Error('Refactor source fingerprint mismatch');
    }
    const modified = applyToPinnedSource(request, source);
    const {before, after} = checkRegexOnly(source, modified, target.mutation.line);
    differential = compareRegex(before, after, buildDifferentialInputs(source));
    if (!differential.passed) {
      return {passed: false, results: [], differential, reason: 'Independent regex differential check failed'};
    }
    const result = await verifyRefactor(request);
    return {...result, differential, ...(!result.passed ? {reason: 'Frozen Jest refactor verification failed'} : {})};
  } catch {
    return {passed: false, results: [], differential, reason: 'Refactor scope or pinned source validation failed'};
  }
}

function buildDifferentialInputs(source: string): string[] {
  const families = ['Years', 'Months', 'Weeks', 'Days', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'];
  const allAliases = families.flatMap(family => {
    const declaration = new RegExp('^type ' + family + ' = (.+);$', 'm').exec(source)?.[1];
    if (!declaration) throw new Error('Missing pinned unit declaration');
    return declaration.split(' | ').map(value => {
      const alias = /^'([a-z]+)'$/.exec(value)?.[1];
      if (!alias) throw new Error('Invalid pinned unit declaration');
      return alias;
    });
  });
  if (allAliases.length !== 34 || new Set(allAliases).size !== 34) {
    throw new Error('Pinned unit declarations must contain 34 distinct aliases');
  }

  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const mixedCase = (s: string) => s.split('').map((c, i) => i % 2 ? c.toUpperCase() : c.toLowerCase()).join('');
  const numbers = ['0', '-0', '2', '-3', '01', '1.25', '.5', '-.5', '+1'];

  const separators = ["", " ", "   "]; // none, single, multiple spaces
  const nearMisses = (alias: string) => {
    const junk = ["x", "z", "!", "#"];
    const results: string[] = [];

    // prefix / suffix junk
    junk.forEach(j => {
      results.push(j + alias);
      results.push(alias + j);
    });

    // extra plural 's'
    results.push(alias + 's');

    // simple misspelling (swap last two chars)
    if (alias.length > 2) {
      const miss = alias.slice(0, -2) + alias.charAt(alias.length - 1) + alias.charAt(alias.length - 2);
      results.push(miss);
    }

    // truncation (remove last char)
    results.push(alias.slice(0, -1));

    // tab / newline separator
    results.push(`\t${alias}`);
    results.push(`\n${alias}`, `${alias}\n`, `${alias}\r`, `${alias}\t`);

    // trailing punctuation
    results.push(`${alias}.`);
    results.push(`${alias},`);

    // leading space
    results.push(` ${alias}`);

    // surrounding quotes
    results.push(`"${alias}"`);
    results.push(`'${alias}'`);

    return results;
  };

  // Unicode digit (full‑width) and non‑breaking space
  const unicodeDigit = (d: string) => String.fromCharCode(d.charCodeAt(0) + 0xFF10 - 0x30);
  const nbSpace = "\u00A0";

  const probeSet = new Set<string>();

  // Core alias expansions
  for (const alias of allAliases) {
    const variants = [alias.toLowerCase(), alias.toUpperCase(), capitalize(alias), mixedCase(alias)];
    for (const base of variants) {
      for (const sep of separators) {
        for (const num of numbers) probeSet.add(num + sep + base);
      }
    }

    // Near‑misses (with a simple numeric prefix to increase coverage)
    for (const miss of nearMisses(alias)) {
      for (const num of ['1', '-3']) probeSet.add(num + ' ' + miss);
      probeSet.add(miss);
    }

    probeSet.add(' 1' + alias);
    probeSet.add('1' + alias + ' ');

    // Unicode digit + alias
    probeSet.add(`${unicodeDigit('0')}${alias}`);
    // NBSP separator
    probeSet.add(`1${nbSpace}${alias}`);
  }

  // Unitless numbers, malformed numbers and length boundary inputs.
  for (const value of [...numbers, '', ' ', '.', '-.', '-', '+', '1.', '1.2.3',
    '1e3', 'Infinity', 'NaN', ' 1', '1 ', '1\n', '1\t', '１', '٢', '1\u00a0ms']) {
    probeSet.add(value);
  }
  for (const length of [98, 99, 100, 101, 115]) {
    probeSet.add('1'.repeat(length));
    probeSet.add('1'.repeat(length - 2) + 'ms');
    probeSet.add('1'.repeat(length - 2) + 'mx');
    probeSet.add('.' + '1'.repeat(length - 2) + 'x');
  }
  if (probeSet.size > 7000 || [...probeSet].some(value => value.length > 120)) {
    throw new Error('Differential probe budget exceeded');
  }
  return [...probeSet].sort();
}

