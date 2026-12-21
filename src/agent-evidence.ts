import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MutationEvidence, MutationTarget } from './mutation.ts';

function bounded(text: string, limit: number) {
  const bytes = Buffer.from(text, 'utf8');
  return bytes.length <= limit ? text : bytes.subarray(0, limit).toString('utf8') + '\n/* … */';
}

/** Read pinned API documentation and the code immediately around the changed expression. */
export function investigatorSource(target: MutationTarget, workspacePath: string) {
  const whole = readFileSync(join(workspacePath, target.mutation.path), 'utf8');
  const source = whole.split('\n');
  const { line } = target.mutation;
  const near = source.slice(Math.max(0, line - 19), line + 18).join('\n');
  const readme = join(workspacePath, 'README.md');
  const apiDocs = whole.split('/**').slice(1).map(part => part.split('*/', 1)[0])
    .find(part => part.includes('@summary'));
  const documentation = apiDocs?.split('@example', 1)[0].split('\n')
    .map(row => row.trim().replace(/^\* ?/, '').replace(/ {2,}/g, ' '))
    .filter(row => !row.startsWith('@typeParam')).join('\n');
  const readmeText = existsSync(readme) ? readFileSync(readme, 'utf8') : '';
  const publicContract = target.id === 'ms' ? readmeText.split('\n')
    .filter(row => /^type (Milliseconds|Seconds|Minutes|Hours|Days|Weeks|Months|Years) |^- If you pass/.test(row))
    .join('\n') : documentation ?? readmeText;
  return {
    source: bounded(near, 2200),
    contract: bounded(publicContract, 2000),
  };
}

/** Native test identities and detailed zone records remain in the checkpoint. */
export function summarizeMutation(evidence: MutationEvidence | undefined) {
  if (!evidence) return;
  return {
    targetId: evidence.targetId, revision: evidence.revision, verdict: evidence.verdict, reason: evidence.reason,
    phaseResults: Object.fromEntries(Object.entries(evidence.phaseResults).map(([phase, results]) => [phase, {
      suites: results.length,
      passed: results.filter(suite => suite.status === 'passed').length,
      assertionFailures: results.filter(suite => suite.status === 'assertion-failure').length,
      errors: results.filter(suite => suite.status === 'error').length,
      totalTests: results.reduce((sum, suite) => sum + suite.totalTests, 0),
      failedTests: results.reduce((sum, suite) => sum + suite.failedTests, 0),
      skippedTests: results.reduce((sum, suite) => sum + (suite.skippedTests ?? 0), 0),
      focusedFailures: [...new Set(results.flatMap(suite => suite.failedTestNames ?? []))].slice(0, 2).map(name => name.slice(0, 150)),
    }])),
  };
}
