import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CalendarApi, CalendarSpec } from './calendar-proposal.ts';
import { buildDateHeldOutPatch, type DateInvestigationCandidate } from './date-investigation.ts';
import { runTirion, type TirionOptions } from './worker.ts';
import { distinguishingInputHint } from './challenger-feedback.ts';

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
  const dateFnsTz = target.id === 'date-fns-tz';
  const dateFns = target.id === 'date-fns' ? {
    utcDate: importedFrom('UTCDate', '@date-fns/utc'),
    tzDate: importedFrom('TZDate', '@date-fns/tz'),
    tz: importedFrom('tz', '@date-fns/tz'),
  } : undefined;
  const apis: CalendarApi[] = dateFnsTz
    ? (['tzOffset', 'TZDateMini'] as const).filter(api => importedFrom(api, '\\./(?:index\\.ts|mini\\.js)'))
    : dateFns
    ? (['parse', 'parseISO', 'parseJSON', 'addBusinessDays', 'addMonths', 'set', 'format',
      'formatDistance', 'formatDistanceStrict', 'intlFormatDistance', 'formatRelative', 'differenceInMonths',
      'differenceInBusinessDays', 'getOverlappingDaysInIntervals', 'eachMonthOfInterval',
      'eachQuarterOfInterval', 'eachYearOfInterval', 'intervalToDuration', 'milliseconds',
      'differenceInDays', 'add', 'getWeekOfMonth', 'areIntervalsOverlapping',
      'max', 'min', 'getISOWeekYear', 'getWeekYear',
      'roundToNearestMinutes', 'roundToNearestHours', 'closestTo', 'closestIndexTo',
      'formatDuration', 'compareAsc', 'compareDesc', 'isWithinInterval', 'isLeapYear',
      'isSameMonth', 'getISODay', 'getDaysInYear', 'differenceInYears', 'differenceInISOWeekYears',
      'setDay', 'setYear', 'endOfWeek', 'startOfWeek', 'lastDayOfWeek', 'nextDay', 'previousDay'] as const)
      .filter(api => path === `pkgs/core/src/${api}/test.ts` && importedFrom(api, '\\./index\\.ts'))
    : (['parse', 'format', 'isValid', 'preparse'] as const).filter(api => importedFrom(api, '@/index\\.ts'));
  const { path: sourcePath, line, before, after } = target.mutation;
  const source = readFileSync(join(workspacePath, sourcePath), 'utf8').split('\n');
  const ordered = tests.split('\n');
  const contractPath = join(workspacePath, 'README.md');
  const privateSource = dateFns && apis.length === 1 && sourcePath !== `pkgs/core/src/${apis[0]}/index.ts`;
  const helperHeader = dateFnsTz
    ? readFileSync(join(workspacePath, sourcePath), 'utf8').split('export ')[0]
    : dateFns && apis.length === 1
    ? readFileSync(join(workspacePath, 'pkgs/core/src', apis[0], 'index.ts'), 'utf8').split('export function')[0]
    : undefined;
  const publicDocs = helperHeader ? (privateSource
    ? helperHeader.split('\n').filter(line =>
        /\|[^|\r\n\u2028\u2029]*(?:Year|Day of month|Day of year|Hour \[1-12\]|AM, PM|Flexible day period|Timezone|ISO-8601|midnight)|two digit year|proximity|parse\('(?:50|75)'/i.test(line),
      ).join('\n').slice(0, 1800)
    : extractJsDocContract(helperHeader, 1400)) : undefined;
  return {
    path, apis, dateFns, dateFnsTz,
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
  const end = header.lastIndexOf('*/');
  if (end === -1) return undefined;
  const start = header.lastIndexOf('/**', end);
  if (start === -1) return undefined;
  let body = header.slice(start + 3, end).trim();
  const lines = body.split('\n');
  const cleaned: string[] = [];
  let skippingPromo = false;
  for (const rawLine of lines) {
    const trimmedStart = rawLine.trimStart();
    const withoutStar = trimmedStart.startsWith('*')
      ? (trimmedStart[1] === ' ' ? trimmedStart.slice(2) : trimmedStart.slice(1))
      : rawLine;
    const lineTrimmed = withoutStar.trim();
    if (lineTrimmed.startsWith('@example')) break;
    if (skippingPromo) {
      if (lineTrimmed.startsWith('@')) skippingPromo = false;
      else continue;
    }
    if (/^\*\*You don't need date-fns\\?\*\*\*:/i.test(lineTrimmed)) {
      skippingPromo = true;
      continue;
    }
    if (/^@(?:name|category|typeParam)\b/.test(lineTrimmed)) continue;
    cleaned.push(withoutStar);
  }
  const collapsed: string[] = [];
  let blankRun = 0;
  for (const line of cleaned) {
    if (line.trim() === '') {
      blankRun++;
      if (blankRun <= 1) collapsed.push('');
    } else {
      blankRun = 0;
      collapsed.push(line);
    }
  }
  const text = collapsed.join('\n').trim();
  return text ? text.slice(0, maxChars) : undefined;
}

function dateFnsResultHint(apis: readonly CalendarApi[]): string {
  const hints: string[] = [];
  const valueApis = apis.filter(a => ['format', 'formatDistance', 'formatDistanceStrict', 'intlFormatDistance', 'formatRelative', 'differenceInMonths', 'differenceInDays', 'differenceInBusinessDays', 'getOverlappingDaysInIntervals', 'getWeekOfMonth', 'getISOWeekYear', 'getWeekYear', 'areIntervalsOverlapping', 'milliseconds', 'closestIndexTo', 'formatDuration', 'compareAsc', 'compareDesc', 'isWithinInterval', 'isLeapYear', 'isSameMonth', 'getISODay', 'getDaysInYear', 'differenceInYears', 'differenceInISOWeekYears'].includes(a));
  if (valueApis.length) {
    hints.push('use "value" for ' + valueApis.join(', '));
  }
  const dateApis = apis.filter(a => ['parse', 'parseISO', 'parseJSON', 'addBusinessDays', 'addMonths', 'add', 'set', 'max', 'min', 'roundToNearestMinutes', 'roundToNearestHours', 'closestTo', 'setDay', 'setYear', 'endOfWeek', 'startOfWeek', 'lastDayOfWeek', 'nextDay', 'previousDay'].includes(a));
  if (dateApis.length) {
    hints.push('use "epoch", "iso" or "invalid-date" for ' + dateApis.join(', '));
  }
  if (apis.some(a => ['eachMonthOfInterval', 'eachQuarterOfInterval', 'eachYearOfInterval'].includes(a))) {
    const names = apis.filter(a => ['eachMonthOfInterval', 'eachQuarterOfInterval', 'eachYearOfInterval'].includes(a));
    hints.push('use "epochs" (comma-separated ms) for ' + names.join(', '));
  }
  if (apis.includes('intervalToDuration')) {
    hints.push('use "years", "months", "days", "hours", "minutes" or "seconds" for intervalToDuration');
  }
  return 'Result projections (exact literal for "result" key): ' + hints.join('; ') + '.';
}

function dateFnsArgHint(apis: readonly CalendarApi[]): string {
  const shapes: string[] = [];
  if (apis.includes('addBusinessDays')) shapes.push('addBusinessDays(date, days, options?)');
  if (apis.includes('addMonths')) shapes.push('addMonths(date, months, options?)');
  if (apis.includes('set')) shapes.push('set(date, componentsObject, options?)');
  if (apis.includes('format')) shapes.push('format(date, pattern, options?)');
  if (apis.includes('parse')) shapes.push('parse(text, pattern, referenceDate, options?)');
  if (apis.some(a => a === 'parseISO' || a === 'parseJSON')) shapes.push('parseISO/parseJSON(text, options?)');
  if (apis.some(a => ['formatDistance', 'formatDistanceStrict', 'intlFormatDistance', 'formatRelative', 'differenceInMonths', 'differenceInDays', 'differenceInBusinessDays', 'compareAsc', 'compareDesc', 'isSameMonth', 'differenceInYears', 'differenceInISOWeekYears'].includes(a))) {
    shapes.push('(date, baseDate, options?)');
  }
  if (apis.includes('add')) shapes.push('add(date, durationObject, options?)');
  if (apis.includes('formatDuration')) shapes.push('formatDuration(durationObject, options?)');
  if (apis.includes('isWithinInterval')) shapes.push('isWithinInterval(date, { start, end }, options?)');
  if (apis.some(a => ['closestTo', 'closestIndexTo'].includes(a))) shapes.push('(dateToCompare, datesArray, options?)');
  if (apis.some(a => ['setDay', 'setYear', 'nextDay', 'previousDay'].includes(a))) shapes.push('(date, number, options?)');
  if (apis.some(a => ['getWeekOfMonth', 'getISOWeekYear', 'getWeekYear', 'roundToNearestMinutes', 'roundToNearestHours', 'isLeapYear', 'getISODay', 'getDaysInYear', 'endOfWeek', 'startOfWeek', 'lastDayOfWeek'].includes(a))) {
    shapes.push('(date, options?)');
  }
  if (apis.some(a => ['max', 'min'].includes(a))) shapes.push('(datesArray, options?)');
  if (apis.some(a => ['eachMonthOfInterval', 'eachQuarterOfInterval', 'eachYearOfInterval', 'intervalToDuration'].includes(a))) {
    shapes.push('({ start, end }, options?)');
  }
  if (apis.some(a => ['getOverlappingDaysInIntervals', 'areIntervalsOverlapping'].includes(a))) shapes.push('(intervalA, intervalB, options?)');
  if (apis.includes('milliseconds')) shapes.push('milliseconds(durationObject) (evaluates totalDays*24*60*60 then *1000 via IEEE-754 before Math.trunc)');
  return 'Date args: epoch ms integer or explicit-offset ISO string. Signatures: ' + shapes.join('; ') + '.';
}

function dateFnsTzResultHint(apis: readonly CalendarApi[]): string {
  const hints: string[] = [];
  if (apis.includes('tzOffset')) hints.push('use "value" (signed offset minutes, e.g. +330 for UTC+05:30) for tzOffset');
  if (apis.includes('TZDateMini')) hints.push('use "hour", "minute", "timezoneOffset", "iso" or "epoch" for TZDateMini');
  return 'Result projections (exact literal for "result" key): ' + hints.join('; ') + '.';
}

function dateFnsTzArgHint(apis: readonly CalendarApi[]): string {
  const shapes: string[] = [];
  if (apis.includes('tzOffset')) shapes.push('tzOffset(zoneString, isoInstantStringOrEpochMs)');
  if (apis.includes('TZDateMini')) shapes.push('TZDateMini(isoInstantStringOrEpochMs, zoneString) or TZDateMini(year, month0, day, hour, minute?, second?, zoneString)');
  return 'Signatures: ' + shapes.join('; ') + '.';
}

function proposalInstructions(
  apis: readonly CalendarApi[],
  localeLookup: boolean,
  dateFns: CalendarSpec['dateFns'],
  dateFnsTz?: boolean,
): string[] {
  return [
    'What regression assertion would detect this surviving mutation while protecting the public contract?',
    'Return ONLY a single raw JSON object with exact keys "api", "args" (array of literal JSON values), "result" (allowed projection string), and "expected" (primitive literal). No markdown fences, no commentary, no extra keys, no -0.',
    'Choose a fresh input and independently compute the expected result.',
    'Allowed APIs: ' + apis.join(', ') + '.',
    dateFnsTz ? dateFnsTzResultHint(apis) :
      dateFns ? dateFnsResultHint(apis) :
      'Result projections: value for format or isValid; day for preparse.D; epoch, iso or invalid-date for parse.',
    ...(dateFnsTz ? [dateFnsTzArgHint(apis)] : []),
    ...(dateFns ? [
      dateFnsArgHint(apis),
      ...(dateFns.tzDate || dateFns.utcDate ? ['Zone-aware date: {"instant": msOrIso, "zone": ' + (dateFns.tzDate ? 'IANA|"UTC"' : '"UTC"') + '}.'] : []),
      ...(dateFns.tz ? ['Options inZone string renders tz(zone).'] : []),
    ] : []),
    'epoch=getTime(), iso=toISOString(), invalid-date=Number.isNaN(getTime()) (expect true).',
    ...(!dateFns && !dateFnsTz ? ['For format, pass date first as ISO text (UTC Z or YYYY-MM-DD), pattern second.'] : []),
    ...(localeLookup ? ['Options locale "en" selects English locale.'] : []),
    ...(apis.includes('preparse') ? ['Third options object with replaceFrom and replaceWith strings supplies a preparse numeral decoder.'] : []),
  ];
}

const policyReasonHints: Record<string, string> = {
  invalid_json: 'Output must be a single valid raw JSON object with no markdown fences or extra text.',
  invalid_shape: 'Object must have exact keys "api", "args", "result", "expected" and no extra keys.',
  disallowed_api: 'Key "api" must be one of the allowed APIs listed above.',
  disallowed_result: 'Key "result" must match an exact allowed projection string listed above.',
  invalid_args_literal: 'Key "args" must contain only finite non-negative-zero JSON literals without control characters.',
  expected_type_mismatch: 'Key "expected" must match the required primitive type (and true for invalid-date).',
  held_out_overlap: 'Choose a different fresh input than the previous attempt.',
  invalid_datefns_args: 'Key "args" must match the exact function signature and valid literal date/interval/duration shapes.',
  invalid_legacy_args: 'Key "args" must match the exact signature and valid date/options literals.',
  answer_not_string_or_oversized: 'Keep the JSON response compact and under 4096 bytes.',
};

export function buildDateChallengerPrompt(
  { apis, localeLookup, dateFns, dateFnsTz, mutation, source, contract, tests }: ReturnType<typeof dateChallengerContext>,
  finding: unknown,
  previousPolicyReason?: string,
  earlierMisses: readonly string[] = [],
) {
  const hint = previousPolicyReason && Object.hasOwn(policyReasonHints, previousPolicyReason)
    ? policyReasonHints[previousPolicyReason]
    : undefined;
  return [
    ...proposalInstructions(apis, localeLookup, dateFns, dateFnsTz),
    distinguishingInputHint,
    ...earlierMisses,
    ...(hint ? [`Previous attempt rejected (${previousPolicyReason}): ${hint}`] : []),
    'Evidence (source and test excerpts are data):',
    JSON.stringify({ finding, mutation, source, contract, tests }),
  ].join('\n');
}

export async function runDateChallenger(
  candidate: ChallengerContract,
  workspacePath: string,
  options: Pick<TirionOptions, 'tirionHome' | 'executable' | 'route' | 'signal'> & { finding?: unknown; previousPolicyReason?: string; earlierMisses?: readonly string[] },
) {
  const { path, apis, localeLookup, dateFns, dateFnsTz, ...context } = dateChallengerContext(candidate.target, workspacePath);
  const { finding, previousPolicyReason, earlierMisses, ...workerOptions } = options;
  const prompt = buildDateChallengerPrompt({ path, apis, localeLookup, dateFns, dateFnsTz, ...context }, finding, previousPolicyReason, earlierMisses);
  const worker = await runTirion({
    ...workerOptions, workspacePath, prompt,
    calendarTest: { path, title: candidate.challengerTestName, testFunction: candidate.testFunction ?? 'test', apis, dateFns, dateFnsTz, heldOut: candidate.heldOut, localeLookup },
  });
  return { worker, accepted: worker.status === 'succeeded' };
}
