// Only these calls and result projections can appear in a generated test.
const results = {
  parse: ['epoch', 'iso', 'invalid-date'],
  parseISO: ['epoch', 'iso', 'invalid-date'],
  parseJSON: ['epoch', 'iso', 'invalid-date'],
  addBusinessDays: ['epoch', 'iso', 'invalid-date'],
  addMonths: ['epoch', 'iso', 'invalid-date'],
  set: ['epoch', 'iso', 'invalid-date'],
  differenceInBusinessDays: ['value'],
  getOverlappingDaysInIntervals: ['value'],
  eachMonthOfInterval: ['epochs'],
  eachQuarterOfInterval: ['epochs'],
  eachYearOfInterval: ['epochs'],
  intervalToDuration: ['years', 'months', 'days', 'hours', 'minutes', 'seconds'],
  formatDistance: ['value'],
  formatDistanceStrict: ['value'],
  formatRelative: ['value'],
  differenceInMonths: ['value'],
  intlFormatDistance: ['value'],
  format: ['value'],
  isValid: ['value'],
  preparse: ['day'],
} as const;

export type CalendarApi = keyof typeof results;
export type CalendarSpec = {
  apis: readonly CalendarApi[];
  heldOut: readonly string[];
  localeLookup?: boolean;
  dateFns?: { utcDate: boolean; tzDate: boolean; tz: boolean };
};

function literal(value: unknown, depth = 0): boolean {
  if (depth > 4) return false;
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value === 'string') return value.length <= 300 && !/[\u0000-\u001f\u2028\u2029]/.test(value);
  if (typeof value === 'boolean' || value === null) return true;
  return typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, child]) =>
      !['__proto__', 'prototype', 'constructor'].includes(key) && literal(child, depth + 1));
}

function dateFnsInstant(value: unknown, support: NonNullable<CalendarSpec['dateFns']>) {
  const fields = typeof value === 'object' && value !== null ? value as Record<string, unknown> : { instant: value };
  const { instant, zone, ...other } = fields;
  const time = typeof instant === 'number' ? instant :
    typeof instant === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(instant) ? Date.parse(instant) : Number.NaN;
  if (Object.keys(other).length || !Number.isSafeInteger(time) || Math.abs(time) > 8.64e15) return;
  if (zone === undefined) return { time, expression: `new Date(${time})` };
  if (typeof zone !== 'string' || !/^[a-zA-Z0-9_+:/-]{1,80}$/.test(zone)) return;
  if (zone === 'UTC' && support.utcDate) return { time, expression: `new UTCDate(${time})` };
  if (support.tzDate) return { time, expression: `new TZDate(${time}, ${JSON.stringify(zone)})` };
}

function dateFnsArgs(api: CalendarApi, args: unknown[], spec: CalendarSpec) {
  const support = spec.dateFns!;
  const signatures: Partial<Record<CalendarApi, string[]>> = {
    parse: ['text', 'text', 'date'], parseISO: ['text'], parseJSON: ['text'],
    addBusinessDays: ['date', 'days'], format: ['date', 'text'],
    addMonths: ['date', 'days'], set: ['date', 'components'],
    differenceInBusinessDays: ['date', 'date'],
    getOverlappingDaysInIntervals: ['interval', 'interval'],
    eachMonthOfInterval: ['interval'], eachQuarterOfInterval: ['interval'], eachYearOfInterval: ['interval'],
    intervalToDuration: ['interval'],
    formatDistance: ['date', 'date'], formatDistanceStrict: ['date', 'date'], intlFormatDistance: ['date', 'date'],
    formatRelative: ['date', 'date'], differenceInMonths: ['date', 'date'],
  };
  const signature = signatures[api];
  if (!signature || args.length < signature.length || args.length > signature.length + 1) return;
  const rendered = [];
  const heldOutMarkers = [];
  for (const [index, kind] of signature.entries()) {
    const arg = args[index];
    if (kind === 'date') {
      const date = dateFnsInstant(arg, support);
      if (!date) return;
      rendered.push(date.expression);
      heldOutMarkers.push(String(date.time));
    } else if (kind === 'interval') {
      if (!arg || typeof arg !== 'object' || Array.isArray(arg) || Object.keys(arg).length !== 2 ||
          !Object.hasOwn(arg, 'start') || !Object.hasOwn(arg, 'end')) return;
      const { start, end } = arg as Record<string, unknown>;
      const first = dateFnsInstant(start, support), last = dateFnsInstant(end, support);
      if (!first || !last) return;
      rendered.push(`{ start: ${first.expression}, end: ${last.expression} }`);
      heldOutMarkers.push(String(first.time), String(last.time));
    } else if (kind === 'components') {
      if (!arg || typeof arg !== 'object' || Array.isArray(arg) ||
          !Object.keys(arg).length || !Object.entries(arg).every(([key, value]) =>
            ['year','month','date','hours','minutes','seconds','milliseconds'].includes(key) &&
            typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 10_000)) return;
      rendered.push(JSON.stringify(arg));
    } else if (kind === 'text' && typeof arg === 'string' && arg) {
      rendered.push(JSON.stringify(arg));
      if (index === 0) heldOutMarkers.push(arg);
    } else if (kind === 'days' && typeof arg === 'number' && Number.isInteger(arg) && Math.abs(arg) <= 3660) {
      rendered.push(String(arg));
    } else return;
  }
  if (spec.heldOut.some(line => heldOutMarkers.every(marker => line.includes(marker)))) return;
  if (args.length > signature.length) {
    const options = args.at(-1);
    if (typeof options !== 'object' || options === null) return;
    const { inZone, ...other } = options as Record<string, unknown>;
    if (inZone === undefined) rendered.push(JSON.stringify(other));
    else {
      if (!support.tz || typeof inZone !== 'string' || !/^[a-zA-Z0-9_+:/-]{1,80}$/.test(inZone)) return;
      rendered.push(`{ ...${JSON.stringify(other)}, in: tz(${JSON.stringify(inZone)}) }`);
    }
  }
  return rendered;
}

function expectCalendar(call: string, result: string, expected: unknown) {
  if (result === 'epochs') return `expect(${call}.map(Number).join(',')).toBe(${JSON.stringify(expected)});`;
  if (['years', 'months', 'days', 'hours', 'minutes', 'seconds'].includes(result)) {
    return `expect(${call}.${result} ?? 0).toBe(${JSON.stringify(expected)});`;
  }
  const actual = {
    value: call, epoch: call + '.getTime()', iso: call + '.toISOString()',
    'invalid-date': `Number.isNaN(${call}.getTime())`, day: call + '.D',
  }[result as 'value' | 'epoch' | 'iso' | 'invalid-date' | 'day'];
  return `expect(${actual}).toBe(${JSON.stringify(expected)});`;
}

export function calendarProposal(answer: unknown, spec: CalendarSpec): { statements: string[]; async: boolean } | undefined {
  if (typeof answer !== 'string' || Buffer.byteLength(answer) > 4096) return;
  const text = answer.trim();
  const json = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/.exec(text)?.[1] ?? text;
  let proposal: unknown;
  try {
    proposal = JSON.parse(json);
  } catch {
    return;
  }
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal) || Object.keys(proposal).length !== 4) return;
  const { api, args, result, expected } = proposal as Record<string, unknown>;
  if (typeof api !== 'string' || !spec.apis.includes(api as CalendarApi) ||
      !Object.hasOwn(results, api) || typeof result !== 'string' ||
      !(results[api as CalendarApi] as readonly string[]).includes(result) ||
      !Array.isArray(args) || !args.every(value => literal(value))) return;
  const expectedType = result === 'epoch' || result === 'day' ||
    ['years','months','days','hours','minutes','seconds'].includes(result) ||
    ['differenceInMonths','differenceInBusinessDays','getOverlappingDaysInIntervals'].includes(api) ? 'number' :
    result === 'invalid-date' || api === 'isValid' ? 'boolean' : 'string';
  if (typeof expected !== expectedType || !literal(expected) || (result === 'invalid-date' && expected !== true)) return;

  if (spec.dateFns) {
    const rendered = dateFnsArgs(api as CalendarApi, args, spec);
    if (!rendered) return;
    return { statements: [expectCalendar(`${api}(${rendered.join(', ')})`, result, expected)], async: false };
  }

  const [input, pattern, options] = args;
  if (typeof input !== 'string' || !input || (api === 'parseISO'
    ? args.length !== 1
    : args.length < 2 || args.length > 3 || typeof pattern !== 'string' || !pattern)) return;
  if (options !== undefined && (!options || typeof options !== 'object')) return;
  // Held-out code is trusted and only used to exclude its chosen input.
  if (spec.heldOut.some(line => line.includes(JSON.stringify(input)) || line.includes("'" + input + "'"))) return;

  const rendered = args.map(value => JSON.stringify(value));
  const statements: string[] = [];
  if (api === 'format') {
    const calendarDate = /^([1-9]\d{3})-(\d{2})-(\d{2})$/.exec(input);
    if (calendarDate && Number.isFinite(Date.parse(input))) {
      const [, year, month, day] = calendarDate;
      const constructor = `new Date(${Number(year)}, ${Number(month) - 1}, ${Number(day)})`;
      if (spec.heldOut.some(line => line.includes(constructor))) return;
      rendered[0] = constructor;
    } else {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input) || !Number.isFinite(Date.parse(input))) return;
      rendered[0] = `new Date(${rendered[0]})`;
    }
    if (typeof options?.locale === 'string') {
      const { locale, ...other } = options;
      if (!spec.localeLookup || locale !== 'en') return;
      statements.push("const locale = (await importLocales()).find(item => item.getLocale() === 'en');");
      rendered[2] = '{ ...' + JSON.stringify(other) + ', locale }';
    }
  }
  if (api === 'preparse' && options !== undefined) {
    const { replaceFrom, replaceWith, ...other } = options;
    if (typeof replaceFrom !== 'string' || !replaceFrom || typeof replaceWith !== 'string' || Object.keys(other).length) return;
    rendered[2] = `{ numeral: { encode: text => text, decode: text => text.replaceAll(${JSON.stringify(replaceFrom)}, ${JSON.stringify(replaceWith)}) } }`;
  }

  const call = `${api}(${rendered.join(', ')})`;
  statements.push(expectCalendar(call, result, expected));
  return { statements, async: statements.length > 1 };
}
