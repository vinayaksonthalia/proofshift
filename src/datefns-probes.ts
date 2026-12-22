import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LocalInvestigationItem } from './local-investigation.ts';
import { verificationEnv } from './verification-runtime.ts';
import { vitestReporterSource } from './vitest-reporter.ts';
import { atomicWrite, digest, withScratch } from './workflow-store.ts';
import { calendarContractAssertions, coreExtraContractAssertions, coreWave2ContractAssertions, parserContractAssertions, tokenContractAssertions } from './datefns-followup-probes.ts';
import { runDateFnsProcess } from './datefns-process.ts';

const hour = 3600;
const day = 86400;
const baseDates = [Date.UTC(2024, 0, 15, 12), Date.UTC(2025, 5, 15, 12)];
function assertionsFor(helper: string): string[] {
  const result: string[] = [];
  const add = (expression: string, expected: unknown) => {
    result.push(`expect(${expression}).toBe(${JSON.stringify(expected)});`);
  };
  const tz = (time: number) => `new TZDate(${time}, 'UTC')`;
  const phrase = (n: number, unit: string) => n + ' ' + unit + (n === 1 ? '' : 's');
  const transitions = [
    ['America/New_York', '2024-03-09T12:00:00-05:00', '2024-03-10T12:00:00-04:00'],
    ['Europe/Berlin', '2024-03-30T12:00:00+01:00', '2024-03-31T12:00:00+02:00'],
    ['Australia/Lord_Howe', '2024-10-05T12:00:00+10:30', '2024-10-06T12:00:00+11:00'],
    ['America/New_York', '2024-11-02T12:00:00-04:00', '2024-11-03T12:00:00-05:00'],
  ];
  const inZone = (instant: number, zone: string) => `new TZDate(${instant}, ${JSON.stringify(zone)})`;

  if (helper === 'addBusinessDays') {
    for (const base of baseDates) {
      for (let i = 0; i < 7; i++) {
        const start = base + i * day * 1000;
        for (const amount of [-11, -10, -6, -5, -1, 0, 1, 5, 6, 10, 11]) {
          const expected = new Date(start);
          let remaining = Math.abs(amount);
          while (remaining) {
            expected.setUTCDate(expected.getUTCDate() + Math.sign(amount));
            if (expected.getUTCDay() !== 0 && expected.getUTCDay() !== 6) remaining--;
          }
          add(`+addBusinessDays(new UTCDate(${start}), ${amount})`, +expected);
        }
      }
    }
  }
  if (helper === 'formatDistance') {
    // Public documented interval boundaries, not dates sampled from the implementation.
    const detailed: [number, string][] = [[0, 'less than 5 seconds'], [4, 'less than 5 seconds'],
      [5, 'less than 10 seconds'], [9, 'less than 10 seconds'], [10, 'less than 20 seconds'],
      [19, 'less than 20 seconds'], [20, 'half a minute'], [39, 'half a minute'],
      [40, 'less than a minute'], [59, 'less than a minute'], [60, '1 minute']];
    const general: [number, string][] = [[0, 'less than a minute'], [29, 'less than a minute'],
      [30, '1 minute'], [89, '1 minute'], [90, '2 minutes'], [2669, '44 minutes'],
      [2670, 'about 1 hour'], [5369, 'about 1 hour'], [5370, 'about 2 hours'],
      [86369, 'about 24 hours'], [86370, '1 day'], [151169, '1 day'], [151170, '2 days'],
      [30 * day, 'about 1 month'], [45 * day, 'about 2 months'], [90 * day, '3 months']];
    for (const base of baseDates) {
      for (const [seconds, expected] of detailed) add(`formatDistance(${tz(base + seconds * 1000)}, ${tz(base)}, { includeSeconds: true })`, expected);
      for (const [seconds, expected] of general) add(`formatDistance(${tz(base + seconds * 1000)}, ${tz(base)})`, expected);
      for (const months of [0, 3, 8, 9, 11, 12, 15, 20, 21, 23, 24, 27, 33]) {
        const date = new Date(base);
        date.setUTCMonth(date.getUTCMonth() + months);
        if (months < 12) continue;
        const years = Math.floor(months / 12), remainder = months % 12;
        const expected = remainder < 3 ? 'about ' + phrase(years, 'year') :
          remainder < 9 ? 'over ' + phrase(years, 'year') : 'almost ' + phrase(years + 1, 'year');
        add(`formatDistance(${tz(+date)}, ${tz(base)}, { addSuffix: true })`, 'in ' + expected);
        add(`formatDistance(${tz(base)}, ${tz(+date)}, { addSuffix: true })`, expected + ' ago');
      }
    }
  }
  if (helper === 'formatDistanceStrict') {
    const units = [['second', 1], ['minute', 60], ['hour', hour], ['day', day],
      ['month', 30 * day], ['year', 365 * day]] as const;
    for (const base of baseDates) {
      for (const [unit, scale] of units) {
        add(`formatDistanceStrict(${tz(base + scale * 1000)}, ${tz(base)})`, phrase(1, unit));
        for (const count of [0.4, 0.5, 0.6, 1, 1.4, 1.5, 1.6, 2.5, 59]) {
          for (const roundingMethod of ['floor', 'ceil', 'round', 'trunc'] as const) {
            add(`formatDistanceStrict(${tz(base + count * scale * 1000)}, ${tz(base)}, { unit: '${unit}', roundingMethod: '${roundingMethod}' })`,
              phrase(Math[roundingMethod](count), unit));
          }
        }
      }
    }
  }
  if (helper === 'formatDistance' || helper === 'formatDistanceStrict') {
    for (const [zone, before, after] of transitions) {
      const start = Date.parse(before), end = Date.parse(after);
      const from = inZone(start, zone), to = inZone(end, zone);
      const since = (end - start) / (hour * 1000);
      const options = helper === 'formatDistanceStrict' ? ', { unit: "day" }' : '';
      add(`${helper}(${to}, ${from}${options})`, '1 day');
      if (helper === 'formatDistanceStrict') {
        add(`${helper}(${to}, ${from}, { unit: "hour" })`, phrase(Math.round(since), 'hour'));
        add(`${helper}(${to}, ${from}, { addSuffix: true, unit: "day" })`, 'in 1 day');
        add(`${helper}(${from}, ${to}, { addSuffix: true, unit: "day" })`, '1 day ago');
      }
    }
  }
  if (helper === 'intlFormatDistance') {
    const formatter = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });
    const units = [['second', 1], ['minute', 60], ['hour', hour], ['day', day], ['week', 7 * day]] as const;
    for (const base of baseDates) {
      for (const [unit, scale] of units) {
        for (const count of [-2, -1, 0, 1, 2, 3]) {
          const date = base + count * scale * 1000;
          const expected = formatter.format(count, unit);
          add(`intlFormatDistance(${tz(date)}, ${tz(base)}, { unit: '${unit}', locale: 'en-US', numeric: 'auto' })`, expected);
          if (count !== 0) add(`intlFormatDistance(${tz(date)}, ${tz(base)}, { locale: 'en-US', numeric: 'auto' })`, expected);
        }
      }
      for (const [unit, scale] of [['month', 1], ['quarter', 3], ['year', 12]] as const) {
        for (const count of [-2, -1, 1, 2]) {
          const date = new Date(base);
          date.setUTCMonth(date.getUTCMonth() + count * scale);
          const expected = formatter.format(count, unit);
          add(`intlFormatDistance(${tz(+date)}, ${tz(base)}, { unit: '${unit}', locale: 'en-US', numeric: 'auto' })`, expected);
          add(`intlFormatDistance(${tz(+date)}, ${tz(base)}, { locale: 'en-US', numeric: 'auto' })`, expected);
        }
      }
    }
  }
  if (helper === 'parseISO') {
    for (const prefix of ['2024-02-29', '2025-08-01']) {
      for (const time of ['00:00:00Z', '12:30:00Z', '23:59:59Z', '12:00:00+05:59', '12:00:00-03:59',
        '12:00:00+00:00', '12:00:00-00:00', '12:00:00+01:01', '12:00:00-01:01']) {
        const text = prefix + 'T' + time;
        add(`+parseISO(${JSON.stringify(text)})`, Date.parse(text));
      }
      for (const time of ['25:00:00Z', '24:00:01Z', '24:01:00Z', '12:00:60Z', '12:60:00Z', '00:00:00+01:60']) {
        result.push(`expect(+parseISO(${JSON.stringify(prefix + 'T' + time)})).toBeNaN();`);
      }
    }
    for (const [input, expected] of [
      ['2024-366T00:00Z', '2024-12-31T00:00:00.000Z'],
      ['2020-366T00:00Z', '2020-12-31T00:00:00.000Z'],
      ['2020-W53-7T00:00Z', '2021-01-03T00:00:00.000Z'],
      ['2015-W53-7T00:00Z', '2016-01-03T00:00:00.000Z'],
      ['2024-W01-1T00:00Z', '2024-01-01T00:00:00.000Z'],
      ['2020-W01-1T00:00Z', '2019-12-30T00:00:00.000Z'],
      ['2000-02-29T24:00:00Z', '2000-03-01T00:00:00.000Z'],
      ['2400-02-29T24:00:00Z', '2400-03-01T00:00:00.000Z'],
      ['2024-02-29T12,5+0530', '2024-02-29T07:00:00.000Z'],
      ['2024-02-29T12:30,5-03', '2024-02-29T15:30:30.000Z'],
      ['2024-02-29T12:30:30,125Z', '2024-02-29T12:30:30.125Z'],
      ['2025-08-01 13:00:00.125Z', '2025-08-01T13:00:00.125Z'],
      ['+012345-01-02T00:00Z', '+012345-01-02T00:00:00.000Z'],
      ['-012345-01-02T00:00Z', '-012345-01-02T00:00:00.000Z'],
    ]) add(`+parseISO(${JSON.stringify(input)})`, Date.parse(expected));
    for (const input of ['2023-366T00:00Z', '2024-367T00:00Z', '2024-000T00:00Z', '2020-000T00:00Z',
      '2020-W00-1T00:00Z', '2015-W54-1T00:00Z', '2020-W53-0T00:00Z', '2015-W53-8T00:00Z',
      '1900-02-29T00:00Z', '2100-02-29T00:00Z', '2024-01-00T00:00Z', '2025-08-00T00:00Z']) {
      result.push(`expect(+parseISO(${JSON.stringify(input)})).toBeNaN();`);
    }
  }
  if (helper === 'parseJSON') {
    for (const [prefix, time] of [['2024-02-29', '00:01:59'], ['2025-08-01', '23:59:01']]) {
      for (const [separator, fraction, offset, normalizedOffset] of [
        ['T', '', '', 'Z'], [' ', '.1', '', 'Z'], ['T', '.0012345', 'Z', 'Z'],
        [' ', '.0001234', 'Z', 'Z'], ['T', '.1250000', '+05:45', '+05:45'],
        ['T', '.9999999', '-0330', '-03:30'], [' ', '.34567', '+0000', 'Z'],
      ]) {
        const text = prefix + separator + time + fraction + offset;
        const millis = fraction.slice(1).padEnd(3, '0').slice(0, 3);
        const expected = Date.parse(`${prefix}T${time}.${millis}${normalizedOffset}`);
        add(`+parseJSON(${JSON.stringify(text)})`, expected);
      }
    }
  }
  if (helper === 'format') {
    for (const base of baseDates) {
      const date = new Date(base);
      const expression = `format(new Date(${base}),`;
      add(`${expression} 'yyyy-MM-dd', { in: tz('UTC') })`, date.toISOString().slice(0, 10));
      add(`${expression} 'HH:mm:ss', { in: tz('UTC') })`, date.toISOString().slice(11, 19));
      add(`${expression} "yyyy-MM-dd'T'HH:mm:ss", { in: tz('UTC') })`, date.toISOString().slice(0, 19));
      add(`${expression} "'at' HH:mm", { in: tz('UTC') })`, 'at 12:00');
      add(`${expression} "''HH''", { in: tz('UTC') })`, "'12'");
      add(`${expression} "'O''clock' hh a", { in: tz('UTC') })`, "O'clock 12 PM");
      add(`${expression} 'XXX', { in: tz('Asia/Kathmandu') })`, '+05:45');
      add(`${expression} 'xx', { in: tz('Pacific/Marquesas') })`, '-0930');
      add(`${expression} 'P', { in: tz('UTC') })`, new Intl.DateTimeFormat('en-US', {timeZone:'UTC',month:'2-digit',day:'2-digit',year:'numeric'}).format(date));
      add(`${expression} 'p', { in: tz('UTC') })`, '12:00 PM');
      add(`${expression} 'DD', { in: tz('UTC'), useAdditionalDayOfYearTokens: true })`, String((base - Date.UTC(date.getUTCFullYear(),0,1,12))/(day*1000)+1).padStart(2,'0'));
      result.push(`expect(() => ${expression} 'DD', { in: tz('UTC') })).toThrow(RangeError);`);
    }
  }
  if (helper === 'parse') {
    for (const base of baseDates) {
      const reference = `new UTCDate(${base})`;
      const date = new Date(base);
      for (const year of [2024, 2025]) {
        add(`+parse('${year}-02-01', 'yyyy-MM-dd', ${reference})`, Date.UTC(year, 1, 1));
        add(`+parse('${year} at 02/01', "yyyy 'at' MM/dd", ${reference})`, Date.UTC(year, 1, 1));
        add(`+parse("'${year}/02/01'", "''yyyy/MM/dd''", ${reference})`, Date.UTC(year, 1, 1));
        add(`+parse('${year}-032', 'yyyy-DDD', ${reference})`, Date.UTC(year, 1, 1));
        add(`+parse('${year}-02-01   ', 'yyyy-MM-dd', ${reference})`, Date.UTC(year, 1, 1));
        result.push(`expect(+parse('${year}-02-01 extra', 'yyyy-MM-dd', ${reference})).toBeNaN();`);
        result.push(`expect(+parse('${year}-13-01', 'yyyy-MM-dd', ${reference})).toBeNaN();`);
        result.push(`expect(() => parse('${year}-02-01', 'YYYY-MM-dd', ${reference})).toThrow(RangeError);`);
      }
      add(`+parse('12:34:56', 'HH:mm:ss', ${reference})`, Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate(),12,34,56));
      for (const [input, pattern, expected] of [
        ['2024-366', 'yyyy-DDD', Date.UTC(2024, 11, 31)],
        ['2020-366', 'yyyy-DDD', Date.UTC(2020, 11, 31)],
        ['2020-W53-7', "RRRR-'W'II-i", Date.UTC(2021, 0, 3)],
        ['2015-W53-7', "RRRR-'W'II-i", Date.UTC(2016, 0, 3)],
        ['2024-02-29T00:01:02.345+05:45', "yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Date.UTC(2024, 1, 28, 18, 16, 2, 345)],
        ['2025-08-01T23:59:00.001-0330', "yyyy-MM-dd'T'HH:mm:ss.SSSxx", Date.UTC(2025, 7, 2, 3, 29, 0, 1)],
      ]) add(`+parse(${JSON.stringify(input)}, ${JSON.stringify(pattern)}, ${reference})`, expected);
      result.push(`expect(() => parse('12 PM', 'HH a', ${reference})).toThrow(RangeError);`);
    }
  }
  if (helper === 'differenceInMonths') {
    for (const [later, earlier, expected] of [
      ['2024-02-29', '2024-01-31', 1], ['2025-02-28', '2025-01-31', 1],
      ['2024-04-30', '2024-03-31', 1], ['2025-06-30', '2025-05-31', 1],
      ['2024-02-27', '2024-01-28', 0], ['2025-02-27', '2025-01-28', 0],
      ['2024-03-02', '2024-02-03', 0], ['2025-09-14', '2025-08-15', 0],
      ['2024-05-13', '2024-03-13', 2], ['2025-12-20', '2025-09-20', 3],
      ['2024-03-10', '2024-05-10', -2], ['2025-04-01', '2025-06-02', -2],
    ] as const) {
      add(`differenceInMonths(${tz(Date.parse(later))}, ${tz(Date.parse(earlier))})`, expected);
    }
  }
  const intervalUnits: Record<string, number> = {
    eachDayOfInterval: day, eachHourOfInterval: hour, eachMinuteOfInterval: 60, eachWeekOfInterval: 7 * day,
  };
  if (Object.hasOwn(intervalUnits, helper)) {
    const milliseconds = intervalUnits[helper] * 1000;
    for (const base of baseDates) {
      const start = Math.floor(base / (milliseconds === 7 * day * 1000 ? day * 1000 : milliseconds)) *
        (milliseconds === 7 * day * 1000 ? day * 1000 : milliseconds);
      for (const [length, step] of [[0, 1], [1, 1], [3, 1], [3, 2], [4, 2], [4, -2], [-4, 2], [-4, -2]]) {
        const end = start + length * milliseconds;
        const expected = [];
        for (let time = Math.min(start, end); time <= Math.max(start, end); time += Math.abs(step) * milliseconds) {
          expected.push(time);
        }
        if ((length < 0) !== (step < 0)) expected.reverse();
        const weekStartsOn = helper === 'eachWeekOfInterval' ? ', weekStartsOn: ' + new Date(start).getUTCDay() : '';
        add(`${helper}({ start: new UTCDate(${start}), end: new UTCDate(${end}) }, { step: ${step}${weekStartsOn} }).map(Number).join(',')`,
          expected.join(','));
      }
    }
  }
  if (helper === 'formatISO' || helper === 'formatISO9075' || helper === 'formatRFC3339') {
    for (const [instant, zone, local, offset] of [
      ['2024-02-29T19:41:52.123Z', 'Asia/Kathmandu', '2024-03-01T01:26:52', '+05:45'],
      ['2025-08-01T03:09:01.009Z', 'Pacific/Marquesas', '2025-07-31T17:39:01', '-09:30'],
      ['2024-06-01T23:59:59.987Z', 'UTC', '2024-06-01T23:59:59', 'Z'],
      ['2025-01-01T00:00:00.100Z', 'Pacific/Chatham', '2025-01-01T13:45:00', '+13:45'],
    ]) {
      const [date, time] = local.split('T');
      const call = `${helper}(new Date(${JSON.stringify(instant)}), { in: tz(${JSON.stringify(zone)})`;
      if (helper === 'formatRFC3339') {
        for (const fractionDigits of [0, 1, 2, 3]) {
          const fraction = fractionDigits ? instant.slice(19, 20 + fractionDigits) : '';
          add(`${call}, fractionDigits: ${fractionDigits} })`, local + fraction + offset);
        }
      } else {
        const separator = helper === 'formatISO' ? 'T' : ' ';
        const suffix = helper === 'formatISO' ? offset : '';
        for (const format of ['basic', 'extended']) {
          const d = format === 'basic' ? date.replaceAll('-', '') : date;
          const t = format === 'basic' ? time.replaceAll(':', '') : time;
          add(`${call}, format: '${format}' })`, d + separator + t + suffix);
          add(`${call}, format: '${format}', representation: 'date' })`, d);
          add(`${call}, format: '${format}', representation: 'time' })`, t + suffix);
        }
      }
    }
  }
  if (helper === 'formatRelative') {
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' });
    const shortDate = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    });
    for (const base of baseDates) {
      for (const delta of [-8, -7, -6, -2, -1, 0, 1, 2, 6, 7, 8]) {
        const date = base + delta * day * 1000;
        const prefix = delta === -1 ? 'yesterday' : delta === 0 ? 'today' : delta === 1 ? 'tomorrow' :
          (delta < 0 ? 'last ' : '') + weekday.format(date);
        const expected = Math.abs(delta) > 6 ? shortDate.format(date) : prefix + ' at 12:00 PM';
        add(`formatRelative(${tz(date)}, ${tz(base)})`, expected);
      }
    }
  }
  return [...new Set(result)];
}

type ProbeResult = { status: 'no-corpus' | 'no-distinct-witness' | 'native-killed' | 'native-error' | 'witnesses'; witness?: string[]; heldOut?: string[]; nativeFailed?: number; nativeTotal?: number; probeKills?: number; at: string };
type ProbeReceipt = { identity: string; results: Record<string, ProbeResult> };
const prefix = 'falsegreen probe ';

function variantAssertions(helper: string): string[] {
  const assertions: string[] = [];
  const comparisons: [number, string][] = helper === 'formatDistance' ? [
    [30, '1 minute'], [41, '1 minute'], [89, '1 minute'], [90, '2 minutes'], [100, '2 minutes'],
    [2639, '44 minutes'], [2669, '44 minutes'], [2670, 'about 1 hour'],
    [5339, 'about 1 hour'], [5369, 'about 1 hour'], [5370, 'about 2 hours'],
    [2 * hour + 29 * 60, 'about 2 hours'], [2 * hour + 31 * 60, 'about 3 hours'],
    [23 * hour + 59 * 60, 'about 24 hours'], [day - 29, '1 day'],
    [42 * hour - 60, '1 day'], [42 * hour, '2 days'], [3 * day + 11 * hour, '3 days'],
    [3 * day + 13 * hour, '4 days'], [30 * day - 60, '30 days'], [30 * day, 'about 1 month'],
    [45 * day - 60, 'about 1 month'], [45 * day, 'about 2 months'],
    [60 * day - 60, 'about 2 months'], [60 * day, '2 months'],
    [90 * day - 1, '3 months'], [107 * day, '4 months'],
  ] : helper === 'formatDistanceStrict' ? [
    [1, '1 second'], [59, '59 seconds'], [60, '1 minute'], [61, '1 minute'],
    [59 * 60, '59 minutes'], [hour - 1, '60 minutes'], [hour, '1 hour'], [hour + 1, '1 hour'],
    [day - 60, '24 hours'], [day, '1 day'], [day + 30, '1 day'], [30 * day - 60, '30 days'],
    [30 * day, '1 month'], [30 * day + 30, '1 month'], [330 * day, '11 months'],
    [345 * day, '1 year'], [365 * day - 60, '1 year'], [365 * day, '1 year'], [365 * day + 30, '1 year'],
  ] : [];
  for (const base of baseDates) {
    const from = `new TZDate(${base}, 'UTC')`;
    for (const [elapsed, expected] of comparisons) {
      const to = `new TZDate(${base + elapsed * 1000}, 'UTC')`;
      assertions.push(`expect(${helper}(${to}, ${from})).toBe(${JSON.stringify(expected)});`);
      assertions.push(`expect(${helper}(${from}, ${to}, { addSuffix: true })).toBe(${JSON.stringify(expected + ' ago')});`);
    }
    if (helper === 'intlFormatDistance') {
      const formatter = new Intl.RelativeTimeFormat('en-US', {numeric: 'auto'});
      const boundaries = [
        [59, 59, 'second'], [60, 1, 'minute'], [61, 1, 'minute'],
        [hour - 1, 59, 'minute'], [hour, 1, 'hour'], [hour + 1, 1, 'hour'],
        [5 * day + hour, 5, 'day'], [6 * day + hour, 6, 'day'],
        [7 * day, 1, 'week'], [7 * day + 1, 1, 'week'],
      ] as const;
      for (const [elapsed, number, unit] of boundaries) {
        for (const sign of [-1, 1]) {
          const to = `new TZDate(${base + sign * elapsed * 1000}, 'UTC')`;
          assertions.push(`expect(intlFormatDistance(${to}, ${from}, { locale: 'en-US' })).toBe(${JSON.stringify(formatter.format(number * sign, unit))});`);
        }
      }
    }
  }
  if (helper === 'parseISO') {
    for (const date of ['2024-01-01', '2025-12-01']) {
      for (const [start, end] of [
        ['T24:00:00Z', 'T24:00:00Z'],
        ['T13:59Z', 'T13:59:00Z'],
        ['T13:30:59Z', 'T13:30:59Z'],
        ['T13:30:00+02:58', 'T13:30:00+02:58'],
        ['T13:30:00-03:58', 'T13:30:00-03:58'],
      ]) {
        assertions.push(`expect(+parseISO(${JSON.stringify(date + start)})).toBe(${Date.parse(date + end)});`);
      }
      for (const suffix of ['T25:00:00Z', 'T25:10:00Z', 'T13:30:00+02:60', 'T13:30:00-03:60']) {
        assertions.push(`expect(+parseISO(${JSON.stringify(date + suffix)})).toBeNaN();`);
      }
    }
    for (const text of ['2020-W54-1Z', '2015-W54-1Z', '2024-00-10T00:00Z', '2025-13-10T00:00Z',
      '2024-02-29T00:00:00Z extra', '2025-08-01T00:00:00Z extra']) {
      assertions.push(`expect(+parseISO(${JSON.stringify(text)})).toBeNaN();`);
    }
  }
  return assertions;
}

function monthDayAssertions(): string[] {
  const assertions: string[] = [];
  for (const year of [2024, 2025]) {
    for (let month = 1; month <= 12; month++) {
      if (month === 2) continue;
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const prefix = `${year}-${String(month).padStart(2, '0')}-`;
      const last = prefix + lastDay + 'T12:00:00Z';
      const invalid = prefix + (lastDay + 1) + 'T12:00:00Z';
      assertions.push(`expect(+parseISO(${JSON.stringify(last)})).toBe(${Date.UTC(year, month - 1, lastDay, 12)});`);
      assertions.push(`expect(+parseISO(${JSON.stringify(invalid)})).toBeNaN();`);
    }
  }
  return assertions;
}

type AssertionResult = {
  title: string;
  fullName: string;
  status: string;
  failureDetails?: { matcherResult?: unknown }[];
};
type ProbeRun = {
  exitCode: number | null;
  total: number;
  failed: number;
  assertions: AssertionResult[];
};

async function runVitest(cwd: string, signal: AbortSignal, file?: string): Promise<ProbeRun | undefined> {
  const root = dirname(cwd);
  const reportPath = join(root, 'falsegreen-probe-results.json');
  const reporterPath = join(root, 'falsegreen-probe-reporter.mjs');
  rmSync(reportPath, { force: true });
  writeFileSync(reporterPath, vitestReporterSource(reportPath), { mode: 0o600 });
  const args = ['node_modules/vitest/vitest.mjs', 'run', '--project', 'main', '--reporter=' + reporterPath];
  if (file) args.push(file, '--testNamePattern', prefix);
  try {
    const run = await runDateFnsProcess(process.execPath, args, join(cwd, 'pkgs/core'),
      { ...verificationEnv, TZ: 'UTC', VITEST_MAX_WORKERS: '2' }, signal, 60_000);
    if (signal.aborted || ![0, 1].includes(run.exitCode ?? -1)) return;
    const info = lstatSync(reportPath, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 8_000_000) return;
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    if (report.wasInterrupted !== false || report.numRuntimeErrorTestSuites !== 0 || !Array.isArray(report.testResults)) return;
    const assertions: AssertionResult[] = report.testResults.flatMap((suite: { assertionResults: AssertionResult[] }) => suite.assertionResults);
    if (assertions.length !== report.numTotalTests || assertions.filter(test => test.status === 'failed').length !== report.numFailedTests) return;
    return { exitCode: run.exitCode, total: assertions.length, failed: report.numFailedTests, assertions };
  } finally {
    rmSync(reportPath, { force: true });
    rmSync(reporterPath, { force: true });
  }
}

function statusFor(run: ProbeRun | undefined) {
  if (!run || run.total < 1 || (run.exitCode === 0 && run.failed) || (run.exitCode === 1 && !run.failed)) return 'native-error';
  return run.failed ? 'native-killed' : 'witnesses';
}
function assertMatcherFailure(test: AssertionResult) {
  return test.status === 'failed' && test.failureDetails?.length === 1 && !!test.failureDetails[0].matcherResult;
}
function helperName(item: LocalInvestigationItem) {
  return item.target.testPaths[0].split('/').at(-2) ?? '';
}
function prepareTests(base: string, assertions: string[]) {
  return base + '\n' + assertions.map((assertion, index) =>
    'it(' + JSON.stringify(prefix + index) + ', () => {\n  ' + assertion + '\n});').join('\n') + '\n';
}

export function dateFnsCaseKey(assertion: string): string {
  const expression = assertion.split(').toBe')[0];
  const dateInputs = [...expression.matchAll(/new (?:TZDate|UTCDate|Date)\(([^,)]+)(?:,[^)]+)?\)/g)]
    .map(match => match[0]).toSorted((a, b) => Number(a > b) - Number(a < b));
  const parsed = expression.match(/\bparse\((["'])(.*?)\1,\s*(["'])(.*?)\3,/);
  if (parsed) {
    const [, , text, , pattern] = parsed;
    return JSON.stringify([text, pattern, ...(pattern === 'yy' ? dateInputs : [])]);
  }
  return dateInputs.length ? JSON.stringify(dateInputs) : expression;
}

export async function discoverDateFnsWitnesses(
  items: readonly LocalInvestigationItem[], repositoryPath: string, signal: AbortSignal, directory?: string,
  { variants = false, monthDays = false, calendar = false, tokens = false, coreExtra = false, parsers = false, coreWave2 = false, readOnly = false, retryErrors = false } = {},
): Promise<LocalInvestigationItem[]> {
  const pending = items.filter(item => !item.witness.length || !item.heldOut.length);
  if (!pending.length) return [...items];
  const target = pending[0].target;
  if (pending.some(item => item.target.revision !== target.revision || item.target.id !== 'date-fns')) {
    throw new Error('Mixed date-fns probe targets');
  }
  const groupName = (item: LocalInvestigationItem) => (tokens || parsers) ? item.target.mutation.path : helperName(item);
  const groups = new Map(pending.map(item => [groupName(item), helperName(item)]));
  const corpus = Object.fromEntries([...groups].map(([group, helper]) => [
    group, calendar ? calendarContractAssertions(helper) :
      tokens ? tokenContractAssertions(helper) : parsers ? parserContractAssertions(helper) :
        coreExtra ? coreExtraContractAssertions(helper) : coreWave2 ? coreWave2ContractAssertions(helper) :
          monthDays ? monthDayAssertions() :
          [...new Set([...assertionsFor(helper), ...(variants ? variantAssertions(helper) : [])])],
  ]));
  const identity = digest(JSON.stringify({ corpus, targets: pending.map(item => item.target), node: process.version, icu: process.versions.icu }));
  const file = 'datefns-probes.json';
  let receipt: ProbeReceipt = { identity, results: {} };
  if (directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, file);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info) {
      if (!info.isFile() || info.size > 1_000_000) throw new Error('Invalid date-fns probe state');
      receipt = JSON.parse(readFileSync(path, 'utf8'));
      if (receipt.identity !== identity || Object.entries(receipt.results).some(([id, result]) => {
        const item = pending.find(candidate => candidate.candidate.candidateId === id);
        return !item || !['no-corpus','no-distinct-witness','native-killed','native-error','witnesses'].includes(result.status) ||
          [...result.witness ?? [], ...result.heldOut ?? []].some(assertion => !corpus[groupName(item)].includes(assertion));
      })) throw new Error('Date-fns probe identity mismatch');
    }
  }
  const save = (item: LocalInvestigationItem, result: Omit<ProbeResult, 'at'>) => {
    receipt.results[item.candidate.candidateId] = { ...result, at: new Date().toISOString() };
    if (directory) atomicWrite(directory, file, JSON.stringify(receipt, null, 2) + '\n');
  };
  const needsProbe = (item: LocalInvestigationItem) => {
    const result = receipt.results[item.candidate.candidateId];
    return !result || (retryErrors && result.status === 'native-error');
  };
  if (pending.some(needsProbe)) {
    if (readOnly) throw new Error('Incomplete date-fns screen');
    await withScratch(repositoryPath, target.revision, async cwd => {
      const [executable, ...args] = target.install;
      const install = await runDateFnsProcess(executable, args, cwd, verificationEnv, signal, 180_000);
      if (signal.aborted) return;
      if (install.exitCode !== 0) throw new Error('Offline date-fns probe installation failed');
      const native = await runVitest(cwd, signal);
      if (signal.aborted) return;
      if (!native || native.exitCode !== 0 || native.failed !== 0 || native.total === 0) throw new Error('Pristine date-fns unit suite did not pass');
      for (const [group, assertions] of Object.entries(corpus)) {
        const candidates = pending.filter(item => groupName(item) === group && needsProbe(item));
        if (!candidates.length) continue;
        if (signal.aborted) return;
        if (assertions.length < 2) {
          for (const item of candidates) save(item, { status: 'no-corpus' });
          continue;
        }
        const sourcePath = join(cwd, candidates[0].target.mutation.path);
        const testPath = candidates[0].target.testPaths[0];
        const testFile = join(cwd, testPath);
        const source = readFileSync(sourcePath, 'utf8');
        const base = readFileSync(testFile, 'utf8');
        const augmented = prepareTests(base, assertions);
        const relative = testPath.replace(/^pkgs\/core\//, '');
        writeFileSync(testFile, augmented);
        try {
          const pristine = await runVitest(cwd, signal, relative);
          if (signal.aborted) return;
          const eligible = new Set(pristine?.assertions.filter(test => test.status === 'passed' && test.title.startsWith(prefix)).map(test => test.title) ?? []);
          if (eligible.size < 2) throw new Error('No independently passing assertions in date-fns probe suite');
          for (const item of candidates) {
            if (signal.aborted) return;
            const mutation = item.target.mutation;
            const offset = source.indexOf(mutation.before);
            if (mutation.path !== candidates[0].target.mutation.path || mutation.sourceSha256 !== digest(source) ||
                offset < 0 || source.indexOf(mutation.before, offset + 1) >= 0 ||
                source.slice(0, offset).split('\n').length !== mutation.line) throw new Error('Date-fns probe source mismatch');
            writeFileSync(sourcePath, source.slice(0, offset) + mutation.after + source.slice(offset + mutation.before.length));
            try {
              const mutant = await runVitest(cwd, signal, relative);
              if (signal.aborted) return;
              if (!mutant) { save(item, { status: 'native-error' }); continue; }
              const kills = mutant?.assertions.filter(test => eligible.has(test.title) && assertMatcherFailure(test))
                .map(test => assertions[Number(test.title.slice(prefix.length))]).filter(Boolean) ?? [];
              const unique = [...new Set(kills)];
              const witness = unique[0];
              const heldOut = unique.find(assertion => dateFnsCaseKey(assertion) !== dateFnsCaseKey(witness));
              if (!heldOut) { save(item, { status: 'no-distinct-witness', probeKills: unique.length }); continue; }
              writeFileSync(testFile, base);
              const unchanged = await runVitest(cwd, signal);
              if (signal.aborted) return;
              const status = statusFor(unchanged);
              if (status === 'witnesses' && unchanged?.total === native.total) {
                save(item, { status, witness: [witness], heldOut: [heldOut], probeKills: unique.length, nativeTotal: unchanged.total, nativeFailed: 0 });
              } else {
                save(item, { status: status === 'witnesses' ? 'native-error' : status,
                  nativeFailed: unchanged?.failed, nativeTotal: unchanged?.total, probeKills: unique.length });
              }
            } finally {
              writeFileSync(sourcePath, source);
              writeFileSync(testFile, augmented);
            }
          }
        } finally {
          writeFileSync(testFile, base);
        }
      }
    });
  }
  if (signal.aborted) return [...items];
  return items.map(item => {
    const result = receipt.results[item.candidate.candidateId];
    return result?.status === 'witnesses' && result.witness?.length && result.heldOut?.length
      ? { ...item, witness: result.witness, heldOut: result.heldOut,
          oracle: { source: 'Independent documented contract assertions', probeKills: result.probeKills, nativeTotal: result.nativeTotal, at: result.at } }
      : item;
  });
}
