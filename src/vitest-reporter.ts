// Vitest's stock JSON report omits unhandled errors and serialized assertion types.
export function vitestReporterSource(outputPath: string): string {
  return `
import { writeFileSync } from 'node:fs';

function isAssertion(error) {
  return error?.name === 'AssertionError' && error.showDiff === true &&
    Object.hasOwn(error, 'actual') && Object.hasOwn(error, 'expected');
}

export default class VerificationReporter {
  onTestRunEnd(modules, unhandledErrors, reason) {
    let runtimeErrors = unhandledErrors.length;
    const testResults = modules.map(module => {
      const suites = [module, ...module.children.allSuites()];
      runtimeErrors += suites.filter(suite => suite.errors().length > 0).length;
      const assertionResults = [...module.children.allTests()].map(test => {
        const result = test.result();
        return {
          title: test.name,
          fullName: test.fullName,
          status: result.state,
          failureDetails: result.state === 'failed' &&
            result.errors.length === 1 && isAssertion(result.errors[0])
            ? [{ matcherResult: { assertion: true } }] : [],
        };
      });
      const failed = assertionResults.some(test => test.status === 'failed');
      if (module.state() === 'failed' && !failed) runtimeErrors++;
      return { name: module.relativeModuleId, assertionResults };
    });
    const assertions = testResults.flatMap(module => module.assertionResults);
    const count = status => assertions.filter(test => test.status === status).length;
    const numFailedTestSuites = testResults.filter(module =>
      module.assertionResults.some(test => test.status === 'failed')).length;
    writeFileSync(${JSON.stringify(outputPath)}, JSON.stringify({
      success: reason === 'passed', wasInterrupted: reason === 'interrupted',
      numRuntimeErrorTestSuites: runtimeErrors,
      numTotalTestSuites: modules.length,
      numPassedTestSuites: modules.length - numFailedTestSuites,
      numFailedTestSuites, numTotalTests: assertions.length,
      numPassedTests: count('passed'), numFailedTests: count('failed'),
      numPendingTests: count('skipped'), numTodoTests: 0, testResults,
    }), { mode: 0o600 });
  }
}
`;
}
