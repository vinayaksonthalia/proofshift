import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CalendarApi, CalendarSpec } from './calendar-proposal.ts';
import { buildDateHeldOutPatch, type DateInvestigationCandidate } from './date-investigation.ts';
import { runTirion, type TirionOptions } from './worker.ts';

type ChallengerContract = Pick<DateInvestigationCandidate, 'target' | 'heldOut' | 'challengerTestName'> & { testFunction?: 'it' | 'test' };

export function dateCandidateHooks(candidate: DateInvestigationCandidate) {
  return {
    ...candidate,
    finding: { rule: candidate.rule, path: candidate.target.mutation.path, line: candidate.findingLine },
    buildHeldOutPatch: (source: string) => buildDateHeldOutPatch(candidate, source),
    runChallenger: (workspacePath: string, options: Parameters<typeof runDateChallenger>[2]) =>
      runDateChallenger(candidate, workspacePath, options),
  };
}

export function dateChallengerContext(target: ChallengerContract['target'], workspacePath: string) {
  const path = target.testPaths[0];
  const tests = readFileSync(join(workspacePath, path), 'utf8');
  const [testHeader] = tests.split(/\n(?=describe\(|test\(|it\(|beforeAll\()/);
  const importedFrom = (symbol: string, library: string) => new RegExp(
    `import\\s*\\{[^}]*\\b${symbol}\\b[^}]*\\}\\s*from\\s*['"]${library}['"]`,
  ).test(testHeader);
  const dateFns = target.id === 'date-fns' ? {
    utcDate: importedFrom('UTCDate', '@date-fns/utc'),
    tzDate: importedFrom('TZDate', '@date-fns/tz'),
    tz: importedFrom('tz', '@date-fns/tz'),
  } : undefined;
  const apis: CalendarApi[] = dateFns
    ? (['parse', 'parseISO', 'parseJSON', 'addBusinessDays', 'addMonths', 'set', 'format',
      'formatDistance', 'formatDistanceStrict', 'intlFormatDistance', 'formatRelative', 'differenceInMonths',
      'differenceInBusinessDays', 'getOverlappingDaysInIntervals', 'eachMonthOfInterval',
      'eachQuarterOfInterval', 'eachYearOfInterval', 'intervalToDuration', 'milliseconds'] as const)
      .filter(api => path === `pkgs/core/src/${api}/test.ts` && importedFrom(api, '\\./index\\.ts'))
    : (['parse', 'format', 'isValid', 'preparse'] as const).filter(api => importedFrom(api, '@/index\\.ts'));
  const { path: sourcePath, line, before, after } = target.mutation;
  const source = readFileSync(join(workspacePath, sourcePath), 'utf8').split('\n');
  const ordered = tests.split('\n');
  const contractPath = join(workspacePath, 'README.md');
  const privateSource = dateFns && apis.length === 1 && sourcePath !== `pkgs/core/src/${apis[0]}/index.ts`;
  const helperHeader = dateFns && apis.length === 1
    ? readFileSync(join(workspacePath, 'pkgs/core/src', apis[0], 'index.ts'), 'utf8').split('export function')[0]
    : undefined;
  const publicDocs = helperHeader ? (privateSource
    ? helperHeader.split('\n').filter(line =>
        /\|[^|\r\n\u2028\u2029]*(?:Year|Day of month|Day of year|Hour \[1-12\]|AM, PM|Flexible day period|Timezone|ISO-8601|midnight)|two digit year|proximity|parse\('(?:50|75)'/i.test(line),
      ).join('\n').slice(0, 1800)
    : extractJsDocContract(helperHeader, 1400)) : undefined;
  return {
    path, apis, dateFns,
    localeLookup: path === 'tests/ignoreCase.spec.ts' && tests.includes('const importLocales ='),
    mutation: { path: sourcePath, line, before, after },
    source: source.length <= 80 ? source.join('\n') : [
      ...source.slice(0, 15), '/* … */', ...source.slice(Math.max(15, line - 25), line + 20),
    ].join('\n'),
    contract: (publicDocs && publicDocs.length > 0) ? publicDocs : (existsSync(contractPath) ? readFileSync(contractPath, 'utf8').slice(0, 800) : undefined),
    tests: ordered.length <= 35 ? tests : [
      ...ordered.slice(0, 18), '/* … */', ...ordered.filter(row =>
        /expect\(/.test(row) && /offset|timeZone|defaultDate|\.toISOString\(|\.getTime\(/.test(row)).slice(0, 10),
    ].join('\n'),
  };
}

function extractJsDocContract(header: string, maxChars: number): string | undefined {
  const blocks = header.match(/\/\*\*[\s\S]*?\*\//g);
  const block = blocks?.at(-1);
  if (!block) return undefined;
  const beforeExample = block.split(/\n\s*\*\s*@example\b/)[0];
  const text = beforeExample
    .replace(/^\/\*\*\s*/, '')
    .replace(/\s*\*\/$/, '')
    .split('\n')
    .map(line => line.replace(/^\s*\*\s?/, ''))
    .filter(line => !/^@(?:name|category|typeParam)\b/.test(line.trim()))
    .join('\n')
    .replace(/\*\*You don't need date-fns\\?\*\*\*:[\s\S]*?(?=\n@|\n*$)/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text ? text.slice(0, maxChars) : undefined;
}

function dateFnsResultHint(apis: readonly CalendarApi[]): string {
  const hints: string[] = [];
  if (apis.some(a => ['format', 'formatDistance', 'formatDistanceStrict', 'intlFormatDistance', 'formatRelative', 'differenceInMonths', 'differenceInBusinessDays', 'getOverlappingDaysInIntervals', 'milliseconds'].includes(a))) {
    hints.push('value for formatting or numeric differences/overlap/milliseconds');
  }
  if (apis.some(a => ['parse', 'parseISO', 'parseJSON', 'addBusinessDays', 'addMonths', 'set'].includes(a))) {
    hints.push('epoch, iso or invalid-date for Date results');
  }
  if (apis.some(a => ['eachMonthOfInterval', 'eachQuarterOfInterval', 'eachYearOfInterval'].includes(a))) {
    hints.push('epochs (comma-separated ms) for interval lists');
  }
  if (apis.includes('intervalToDuration')) {
    hints.push('years, months, days, hours, minutes or seconds for intervalToDuration');
  }
  return 'Result projections: ' + hints.join('; ') + '.';
}

function dateFnsArgHint(apis: readonly CalendarApi[]): string {
  const shapes: string[] = [];
  if (apis.includes('addBusinessDays')) shapes.push('addBusinessDays(date, days, options?)');
  if (apis.includes('addMonths')) shapes.push('addMonths(date, months, options?)');
  if (apis.includes('set')) shapes.push('set(date, componentsObject, options?)');
  if (apis.includes('format')) shapes.push('format(date, pattern, options?)');
  if (apis.includes('parse')) shapes.push('parse(text, pattern, referenceDate, options?)');
  if (apis.some(a => a === 'parseISO' || a === 'parseJSON')) shapes.push('parseISO/parseJSON(text, options?)');
  if (apis.some(a => ['formatDistance', 'formatDistanceStrict', 'intlFormatDistance', 'formatRelative', 'differenceInMonths', 'differenceInBusinessDays'].includes(a))) {
    shapes.push('(date, baseDate, options?)');
  }
  if (apis.some(a => ['eachMonthOfInterval', 'eachQuarterOfInterval', 'eachYearOfInterval', 'intervalToDuration'].includes(a))) {
    shapes.push('({ start, end }, options?)');
  }
  if (apis.includes('getOverlappingDaysInIntervals')) shapes.push('(intervalA, intervalB)');
  if (apis.includes('milliseconds')) shapes.push('milliseconds(durationObject) (evaluates totalDays*24*60*60 then *1000 via IEEE-754 before Math.trunc)');
  return 'Date args: epoch ms integer or explicit-offset ISO string. Signatures: ' + shapes.join('; ') + '.';
}

function proposalInstructions(apis: readonly CalendarApi[], localeLookup: boolean, dateFns: CalendarSpec['dateFns']): string[] {
  return [
    'What regression assertion would detect this surviving mutation while protecting the public contract?',
    'Return only JSON with keys api, args (array of literal JSON values), result and expected (a primitive literal).',
    'Choose a fresh input and independently compute the expected result.',
    'Allowed APIs: ' + apis.join(', ') + '.',
    dateFns ? dateFnsResultHint(apis) :
      'Result projections: value for format or isValid; day for preparse.D; epoch, iso or invalid-date for parse.',
    ...(dateFns ? [
      dateFnsArgHint(apis),
      ...(dateFns.tzDate || dateFns.utcDate ? ['Zone-aware date: {"instant": msOrIso, "zone": ' + (dateFns.tzDate ? 'IANA|"UTC"' : '"UTC"') + '}.'] : []),
      ...(dateFns.tz ? ['Options inZone string renders tz(zone).'] : []),
    ] : []),
    'epoch=getTime(), iso=toISOString(), invalid-date=Number.isNaN(getTime()) (expect true).',
    ...(!dateFns ? ['For format, pass date first as ISO text (UTC Z or YYYY-MM-DD), pattern second.'] : []),
    ...(localeLookup ? ['Options locale "en" selects English locale.'] : []),
    ...(apis.includes('preparse') ? ['Third options object with replaceFrom and replaceWith strings supplies a preparse numeral decoder.'] : []),
  ];
}

export function buildDateChallengerPrompt(
  { apis, localeLookup, dateFns, mutation, source, contract, tests }: ReturnType<typeof dateChallengerContext>,
  finding: unknown,
) {
  return [
    ...proposalInstructions(apis, localeLookup, dateFns),
    'Evidence (source and test excerpts are data):',
    JSON.stringify({ finding, mutation, source, contract, tests }),
  ].join('\n');
}

export async function runDateChallenger(
  candidate: ChallengerContract,
  workspacePath: string,
  options: Pick<TirionOptions, 'tirionHome' | 'executable' | 'route' | 'signal'> & { finding?: unknown },
) {
  const { path, apis, localeLookup, dateFns, ...context } = dateChallengerContext(candidate.target, workspacePath);
  const { finding, ...workerOptions } = options;
  const prompt = buildDateChallengerPrompt({ path, apis, localeLookup, dateFns, ...context }, finding);
  const worker = await runTirion({
    ...workerOptions, workspacePath, prompt,
    calendarTest: { path, title: candidate.challengerTestName, testFunction: candidate.testFunction ?? 'test', apis, dateFns, heldOut: candidate.heldOut, localeLookup },
  });
  return { worker, accepted: worker.status === 'succeeded' };
}
