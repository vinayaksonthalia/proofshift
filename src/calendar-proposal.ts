// Only these calls and result projections can appear in a generated test.
const results = {
  parse: ['epoch', 'iso', 'invalid-date'],
  parseISO: ['epoch', 'iso', 'invalid-date'],
  parseJSON: ['epoch', 'iso', 'invalid-date'],
  roundToNearestMinutes: ['epoch', 'iso', 'invalid-date'],
  roundToNearestHours: ['epoch', 'iso', 'invalid-date'],
  closestTo: ['epoch', 'iso', 'invalid-date'],
  closestIndexTo: ['value'],
  formatDuration: ['value'],
  compareAsc: ['value'],
  compareDesc: ['value'],
  isWithinInterval: ['value'],
  isLeapYear: ['value'],
  isSameMonth: ['value'],
  getISODay: ['value'],
  getDaysInYear: ['value'],
  differenceInYears: ['value'],
  differenceInISOWeekYears: ['value'],
  setDay: ['epoch', 'iso', 'invalid-date'],
  setYear: ['epoch', 'iso', 'invalid-date'],
  endOfWeek: ['epoch', 'iso', 'invalid-date'],
  startOfWeek: ['epoch', 'iso', 'invalid-date'],
  lastDayOfWeek: ['epoch', 'iso', 'invalid-date'],
  nextDay: ['epoch', 'iso', 'invalid-date'],
  previousDay: ['epoch', 'iso', 'invalid-date'],
  addBusinessDays: ['epoch', 'iso', 'invalid-date'],
  addMonths: ['epoch', 'iso', 'invalid-date'],
  set: ['epoch', 'iso', 'invalid-date'],
  differenceInBusinessDays: ['value'],
  getOverlappingDaysInIntervals: ['value'],
  eachMonthOfInterval: ['epochs'],
  eachQuarterOfInterval: ['epochs'],
  eachYearOfInterval: ['epochs'],
  intervalToDuration: ['years', 'months', 'days', 'hours', 'minutes', 'seconds'],
  milliseconds: ['value'],
  differenceInDays: ['value'],
  add: ['epoch', 'iso', 'invalid-date'],
  getWeekOfMonth: ['value'],
  areIntervalsOverlapping: ['value'],
  max: ['epoch', 'iso', 'invalid-date'],
  min: ['epoch', 'iso', 'invalid-date'],
  getISOWeekYear: ['value'],
  getWeekYear: ['value'],
  tzOffset: ['value'],
  TZDateMini: ['hour', 'minute', 'timezoneOffset', 'iso', 'epoch'],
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
  dateFnsTz?: boolean;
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

export type CalendarPolicyReason =
  | 'answer_not_string_or_oversized'
  | 'invalid_json'
  | 'invalid_shape'
  | 'disallowed_api'
  | 'disallowed_result'
  | 'invalid_args_literal'
  | 'expected_type_mismatch'
  | 'held_out_overlap'
  | 'invalid_datefns_args'
  | 'invalid_legacy_args';

export type CalendarProposalResult =
  | { proposal: { statements: string[]; async: boolean }; reason?: undefined }
  | { proposal: undefined; reason: CalendarPolicyReason };

function dateFnsArgs(api: CalendarApi, args: unknown[], spec: CalendarSpec):
  { rendered: string[]; reason?: undefined } | { rendered: undefined; reason: CalendarPolicyReason } {
  const support = spec.dateFns!;
  const signatures: Partial<Record<CalendarApi, string[]>> = {
    parse: ['text', 'text', 'date'], parseISO: ['text'], parseJSON: ['text'],
    addBusinessDays: ['date', 'days'], format: ['date', 'text'],
    addMonths: ['date', 'days'], set: ['date', 'components'],
    differenceInBusinessDays: ['date', 'date'],
    getOverlappingDaysInIntervals: ['interval', 'interval'],
    eachMonthOfInterval: ['interval'], eachQuarterOfInterval: ['interval'], eachYearOfInterval: ['interval'],
    intervalToDuration: ['interval'],
    milliseconds: ['duration'],
    differenceInDays: ['date', 'date'],
    add: ['date', 'duration'],
    getWeekOfMonth: ['date'],
    areIntervalsOverlapping: ['interval', 'interval'],
    max: ['dateArray'],
    min: ['dateArray'],
    getISOWeekYear: ['date'],
    getWeekYear: ['date'],
    roundToNearestMinutes: ['date'],
    roundToNearestHours: ['date'],
    closestTo: ['date', 'dateArray'],
    closestIndexTo: ['date', 'dateArray'],
    formatDuration: ['duration'],
    compareAsc: ['date', 'date'],
    compareDesc: ['date', 'date'],
    isWithinInterval: ['date', 'interval'],
    isLeapYear: ['date'],
    isSameMonth: ['date', 'date'],
    getISODay: ['date'],
    getDaysInYear: ['date'],
    differenceInYears: ['date', 'date'],
    differenceInISOWeekYears: ['date', 'date'],
    setDay: ['date', 'days'],
    setYear: ['date', 'days'],
    endOfWeek: ['date'],
    startOfWeek: ['date'],
    lastDayOfWeek: ['date'],
    nextDay: ['date', 'days'],
    previousDay: ['date', 'days'],
    formatDistance: ['date', 'date'], formatDistanceStrict: ['date', 'date'], intlFormatDistance: ['date', 'date'],
    formatRelative: ['date', 'date'], differenceInMonths: ['date', 'date'],
  };
  const signature = signatures[api];
  if (!signature || args.length < signature.length || args.length > signature.length + 1) {
    return { rendered: undefined, reason: 'invalid_datefns_args' };
  }
  const rendered = [];
  const heldOutMarkers = [];
  for (const [index, kind] of signature.entries()) {
    const arg = args[index];
    if (kind === 'date') {
      const date = dateFnsInstant(arg, support);
      if (!date) return { rendered: undefined, reason: 'invalid_datefns_args' };
      rendered.push(date.expression);
      heldOutMarkers.push(String(date.time));
    } else if (kind === 'interval') {
      if (!arg || typeof arg !== 'object' || Array.isArray(arg) || Object.keys(arg).length !== 2 ||
          !Object.hasOwn(arg, 'start') || !Object.hasOwn(arg, 'end')) {
        return { rendered: undefined, reason: 'invalid_datefns_args' };
      }
      const { start, end } = arg as Record<string, unknown>;
      const first = dateFnsInstant(start, support), last = dateFnsInstant(end, support);
      if (!first || !last) return { rendered: undefined, reason: 'invalid_datefns_args' };
      rendered.push(`{ start: ${first.expression}, end: ${last.expression} }`);
      heldOutMarkers.push(String(first.time), String(last.time));
    } else if (kind === 'components') {
      if (!arg || typeof arg !== 'object' || Array.isArray(arg) ||
          !Object.keys(arg).length || !Object.entries(arg).every(([key, value]) =>
            ['year','month','date','hours','minutes','seconds','milliseconds'].includes(key) &&
            typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 10_000)) {
        return { rendered: undefined, reason: 'invalid_datefns_args' };
      }
      rendered.push(JSON.stringify(arg));
    } else if (kind === 'duration') {
      if (!arg || typeof arg !== 'object' || Array.isArray(arg) ||
          !Object.keys(arg).length || !Object.entries(arg).every(([key, value]) =>
            ['years','months','weeks','days','hours','minutes','seconds'].includes(key) &&
            typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0) && Math.abs(value) <= 10_000)) {
        return { rendered: undefined, reason: 'invalid_datefns_args' };
      }
      const canonical = JSON.stringify(Object.fromEntries(Object.entries(arg).sort(([a], [b]) => a.localeCompare(b))));
      rendered.push(canonical);
      heldOutMarkers.push(canonical);
    } else if (kind === 'dateArray') {
      if (!Array.isArray(arg) || arg.length > 20) {
        return { rendered: undefined, reason: 'invalid_datefns_args' };
      }
      const items: string[] = [];
      for (const entry of arg) {
        const d = dateFnsInstant(entry, support);
        if (!d) return { rendered: undefined, reason: 'invalid_datefns_args' };
        items.push(d.expression);
        heldOutMarkers.push(String(d.time));
      }
      rendered.push(`[${items.join(', ')}]`);
    } else if (kind === 'text' && typeof arg === 'string' && arg) {
      rendered.push(JSON.stringify(arg));
      if (index === 0) heldOutMarkers.push(arg);
    } else if (kind === 'days' && typeof arg === 'number' && Number.isInteger(arg) && Math.abs(arg) <= 3660) {
      rendered.push(String(arg));
    } else return { rendered: undefined, reason: 'invalid_datefns_args' };
  }
  if (spec.heldOut.some(line => heldOutMarkers.every(marker => line.includes(marker)))) {
    return { rendered: undefined, reason: 'held_out_overlap' };
  }
  if (args.length > signature.length) {
    const options = args.at(-1);
    if (typeof options !== 'object' || options === null) {
      return { rendered: undefined, reason: 'invalid_datefns_args' };
    }
    const { inZone, ...other } = options as Record<string, unknown>;
    if (inZone === undefined) rendered.push(JSON.stringify(other));
    else {
      if (!support.tz || typeof inZone !== 'string' || !/^[a-zA-Z0-9_+:/-]{1,80}$/.test(inZone)) {
        return { rendered: undefined, reason: 'invalid_datefns_args' };
      }
      rendered.push(`{ ...${JSON.stringify(other)}, in: tz(${JSON.stringify(inZone)}) }`);
    }
  }
  return { rendered };
}

function tzZoneString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length < 1 || value.length > 80) return;
  if (!/^[a-zA-Z0-9_+:/-]{1,80}$/.test(value)) return;
  return value;
}

function dateFnsTzCall(api: CalendarApi, args: unknown[], spec: CalendarSpec):
  { call: string; reason?: undefined } | { call: undefined; reason: CalendarPolicyReason } {
  const heldOutMarkers: string[] = [];
  let call: string;
  if (api === 'tzOffset') {
    if (args.length !== 2) return { call: undefined, reason: 'invalid_datefns_args' };
    const zone = tzZoneString(args[0]);
    const instant = dateFnsInstant(args[1], { utcDate: false, tzDate: false, tz: false });
    if (!zone || !instant) return { call: undefined, reason: 'invalid_datefns_args' };
    const iso = new Date(instant.time).toISOString();
    heldOutMarkers.push(zone, iso.slice(0, 10));
    call = `tzOffset(${JSON.stringify(zone)}, new Date(${JSON.stringify(iso)}))`;
  } else if (api === 'TZDateMini') {
    if (args.length < 2 || args.length > 8) return { call: undefined, reason: 'invalid_datefns_args' };
    const zone = tzZoneString(args.at(-1));
    if (!zone) return { call: undefined, reason: 'invalid_datefns_args' };
    const head = args.slice(0, -1);
    let renderedArgs: string[];
    if (head.length === 1) {
      const instant = dateFnsInstant(head[0], { utcDate: false, tzDate: false, tz: false });
      if (!instant) return { call: undefined, reason: 'invalid_datefns_args' };
      const iso = new Date(instant.time).toISOString();
      heldOutMarkers.push(zone, iso);
      renderedArgs = [JSON.stringify(iso), JSON.stringify(zone)];
    } else {
      if (!head.every(part => typeof part === 'number' && Number.isSafeInteger(part) && Math.abs(part) <= 10_000)) {
        return { call: undefined, reason: 'invalid_datefns_args' };
      }
      const joined = head.map(String).join(', ');
      heldOutMarkers.push(`(${joined}, ${JSON.stringify(zone)})`);
      renderedArgs = [...head.map(String), JSON.stringify(zone)];
    }
    call = `new TZDateMini(${renderedArgs.join(', ')})`;
  } else {
    return { call: undefined, reason: 'disallowed_api' };
  }
  if (spec.heldOut.some(line => heldOutMarkers.every(marker => line.includes(marker)))) {
    return { call: undefined, reason: 'held_out_overlap' };
  }
  return { call };
}

function expectCalendar(call: string, result: string, expected: unknown) {
  if (result === 'epochs') return `expect(${call}.map(Number).join(',')).toBe(${JSON.stringify(expected)});`;
  if (['years', 'months', 'days', 'hours', 'minutes', 'seconds'].includes(result)) {
    return `expect(${call}.${result} ?? 0).toBe(${JSON.stringify(expected)});`;
  }
  const actual = {
    value: call, epoch: call + '.getTime()', iso: call + '.toISOString()',
    hour: call + '.getHours()', minute: call + '.getMinutes()',
    timezoneOffset: call + '.getTimezoneOffset()',
    'invalid-date': `Number.isNaN(${call}.getTime())`, day: call + '.D',
  }[result as 'value' | 'epoch' | 'iso' | 'hour' | 'minute' | 'timezoneOffset' | 'invalid-date' | 'day'];
  return `expect(${actual}).toBe(${JSON.stringify(expected)});`;
}

export function evaluateCalendarProposal(answer: unknown, spec: CalendarSpec): CalendarProposalResult {
  if (typeof answer !== 'string' || Buffer.byteLength(answer) > 4096) {
    return { proposal: undefined, reason: 'answer_not_string_or_oversized' };
  }
  const text = answer.trim();
  const json = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/.exec(text)?.[1] ?? text;
  let proposal: unknown;
  try {
    proposal = JSON.parse(json);
  } catch {
    return { proposal: undefined, reason: 'invalid_json' };
  }
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal) || Object.keys(proposal).length !== 4) {
    return { proposal: undefined, reason: 'invalid_shape' };
  }
  const { api, args, result, expected } = proposal as Record<string, unknown>;
  if (typeof api !== 'string' || !spec.apis.includes(api as CalendarApi) || !Object.hasOwn(results, api)) {
    return { proposal: undefined, reason: 'disallowed_api' };
  }
  if (typeof result !== 'string' || !(results[api as CalendarApi] as readonly string[]).includes(result)) {
    return { proposal: undefined, reason: 'disallowed_result' };
  }
  if (!Array.isArray(args) || !args.every((value, idx) =>
    (idx === 0 && (api === 'max' || api === 'min') && Array.isArray(value) && value.length <= 20)
      ? value.every(item => literal(item))
      : literal(value))) {
    return { proposal: undefined, reason: 'invalid_args_literal' };
  }
  const expectedType = result === 'epoch' || result === 'day' ||
    ['hour', 'minute', 'timezoneOffset', 'years','months','days','hours','minutes','seconds'].includes(result) ||
    ['differenceInMonths','differenceInDays','differenceInBusinessDays','getOverlappingDaysInIntervals','getWeekOfMonth','getISOWeekYear','getWeekYear','milliseconds','tzOffset'].includes(api) ? 'number' :
    result === 'invalid-date' || api === 'isValid' || api === 'areIntervalsOverlapping' ? 'boolean' : 'string';
  if (typeof expected !== expectedType || !literal(expected) || (result === 'invalid-date' && expected !== true)) {
    return { proposal: undefined, reason: 'expected_type_mismatch' };
  }

  if (spec.dateFnsTz) {
    const rendered = dateFnsTzCall(api as CalendarApi, args, spec);
    if (!rendered.call) return { proposal: undefined, reason: rendered.reason };
    return { proposal: { statements: [expectCalendar(rendered.call, result, expected)], async: false } };
  }

  if (spec.dateFns) {
    const rendered = dateFnsArgs(api as CalendarApi, args, spec);
    if (!rendered.rendered) return { proposal: undefined, reason: rendered.reason };
    return { proposal: { statements: [expectCalendar(`${api}(${rendered.rendered.join(', ')})`, result, expected)], async: false } };
  }

  const [input, pattern, options] = args;
  if (typeof input !== 'string' || !input || (api === 'parseISO'
    ? args.length !== 1
    : args.length < 2 || args.length > 3 || typeof pattern !== 'string' || !pattern)) {
    return { proposal: undefined, reason: 'invalid_legacy_args' };
  }
  if (options !== undefined && (!options || typeof options !== 'object')) {
    return { proposal: undefined, reason: 'invalid_legacy_args' };
  }
  // Held-out code is trusted and only used to exclude its chosen input.
  if (spec.heldOut.some(line => line.includes(JSON.stringify(input)) || line.includes("'" + input + "'"))) {
    return { proposal: undefined, reason: 'held_out_overlap' };
  }

  const rendered = args.map(value => JSON.stringify(value));
  const statements: string[] = [];
  if (api === 'format') {
    const calendarDate = /^([1-9]\d{3})-(\d{2})-(\d{2})$/.exec(input);
    if (calendarDate && Number.isFinite(Date.parse(input))) {
      const [, year, month, day] = calendarDate;
      const constructor = `new Date(${Number(year)}, ${Number(month) - 1}, ${Number(day)})`;
      if (spec.heldOut.some(line => line.includes(constructor))) {
        return { proposal: undefined, reason: 'held_out_overlap' };
      }
      rendered[0] = constructor;
    } else {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input) || !Number.isFinite(Date.parse(input))) {
        return { proposal: undefined, reason: 'invalid_legacy_args' };
      }
      rendered[0] = `new Date(${rendered[0]})`;
    }
    if (typeof options?.locale === 'string') {
      const { locale, ...other } = options;
      if (!spec.localeLookup || locale !== 'en') return { proposal: undefined, reason: 'invalid_legacy_args' };
      statements.push("const locale = (await importLocales()).find(item => item.getLocale() === 'en');");
      rendered[2] = '{ ...' + JSON.stringify(other) + ', locale }';
    }
  }
  if (api === 'preparse' && options !== undefined) {
    const { replaceFrom, replaceWith, ...other } = options;
    if (typeof replaceFrom !== 'string' || !replaceFrom || typeof replaceWith !== 'string' || Object.keys(other).length) {
      return { proposal: undefined, reason: 'invalid_legacy_args' };
    }
    rendered[2] = `{ numeral: { encode: text => text, decode: text => text.replaceAll(${JSON.stringify(replaceFrom)}, ${JSON.stringify(replaceWith)}) } }`;
  }

  const call = `${api}(${rendered.join(', ')})`;
  statements.push(expectCalendar(call, result, expected));
  return { proposal: { statements, async: statements.length > 1 } };
}

export function calendarProposal(answer: unknown, spec: CalendarSpec): { statements: string[]; async: boolean } | undefined {
  return evaluateCalendarProposal(answer, spec).proposal;
}
