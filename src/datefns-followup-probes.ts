const day = 86_400_000;
const hour = 3_600_000;
const instant = (text: string) => Date.parse(text);
const zoned = (time: number, zone = 'UTC') => `new TZDate(${time}, ${JSON.stringify(zone)})`;
const plain = (time: number) => `new Date(${time})`;
const utc = (year: number, month: number, date = 1, hours = 0, minutes = 0, seconds = 0, ms = 0) => {
  const result = new Date(0);
  result.setUTCFullYear(year, month, date);
  result.setUTCHours(hours, minutes, seconds, ms);
  return +result;
};

// Fixed wall-clock pairs use independently specified numeric offsets. None of
// the expectations below are calculated by calling date-fns.
const transitions = [
  ['America/New_York', '2024-03-10T03:30:00-04:00', '2024-02-10T03:30:00-05:00'],
  ['America/New_York', '2024-11-03T02:30:00-05:00', '2024-10-03T02:30:00-04:00'],
  ['Europe/Berlin', '2025-03-30T03:15:00+02:00', '2025-02-28T03:15:00+01:00'],
  ['Australia/Lord_Howe', '2024-10-06T03:15:00+11:00', '2024-09-06T03:15:00+10:30'],
] as const;

function interval(start: string, end: string) {
  return `{ start: ${start}, end: ${end} }`;
}

export function calendarContractAssertions(helper: string): string[] {
  const assertions: string[] = [];
  const add = (expression: string, expected: unknown) => {
    assertions.push(`expect(${expression}).toBe(${JSON.stringify(expected)});`);
  };
  if (helper === 'addMonths') {
    for (const year of [2024, 2025]) {
      for (const [month, date, amount] of [[0, 30, 1], [0, 31, 1], [2, 31, -1], [11, 31, 2], [5, 30, 8], [1, 28, 12], [9, 31, 0]]) {
        const start = utc(year, month, date, 13, 20);
        const last = new Date(utc(year, month + amount + 1, 0)).getUTCDate();
        const expected = utc(year, month + amount, Math.min(date, last), 13, 20);
        add(`+addMonths(new UTCDate(${start}), ${amount})`, expected);
      }
    }
    for (const [zone, later, earlier] of transitions) {
      if (zone !== 'Europe/Berlin') add(`+addMonths(${zoned(instant(earlier), zone)}, 1)`, instant(later));
      add(`+addMonths(${zoned(instant(later), zone)}, -1)`, instant(earlier));
    }
  }
  if (helper === 'differenceInBusinessDays') {
    for (const base of [Date.UTC(2024, 0, 15), Date.UTC(2025, 7, 4)]) {
      for (const dayIndex of [0, 4, 5, 6]) {
        const start = base + dayIndex * day;
        for (const days of [-14, -8, -6, -1, 0, 1, 6, 8, 14]) {
          let expected = 0;
          const sign = Math.sign(days);
          for (let i = 0; i < Math.abs(days); i++) {
            const weekday = new Date(start + sign * i * day).getUTCDay();
            if (weekday > 0 && weekday < 6) expected += sign;
          }
          add(`differenceInBusinessDays(${zoned(start + days * day)}, ${zoned(start)})`, expected);
        }
      }
    }
  }
  if (helper === 'set') {
    const updates = [
      { year: 2020 }, { year: 0 }, { month: 0 }, { date: 1 }, { hours: 0 },
      { minutes: 0 }, { seconds: 0 }, { milliseconds: 0 },
      { year: 2024, month: 1, date: 29, hours: 0, minutes: 0, seconds: 0, milliseconds: 0 },
    ] as const;
    for (const base of [[2024, 8, 17, 13, 25, 18, 512], [2025, 10, 9, 19, 55, 44, 201]] as const) {
      const [year, month, date, hours, minutes, seconds, milliseconds] = base;
      for (const update of updates) {
        const input = utc(year, month, date, hours, minutes, seconds, milliseconds);
        const u = update as Partial<{year:number;month:number;date:number;hours:number;minutes:number;seconds:number;milliseconds:number}>;
        const expected = utc(u.year ?? year, u.month ?? month, u.date ?? date, u.hours ?? hours,
          u.minutes ?? minutes, u.seconds ?? seconds, u.milliseconds ?? milliseconds);
        add(`+set(new UTCDate(${input}), ${JSON.stringify(update)})`, expected);
      }
    }
    for (const [zone, later] of transitions) {
      const time = instant(later);
      const local = later.slice(0, 11) + '04:00:00' + later.slice(19);
      add(`+set(${zoned(time, zone)}, { hours: 4, minutes: 0 })`, instant(local));
    }
  }
  const stepMonths: Record<string, number> = { eachMonthOfInterval: 1, eachQuarterOfInterval: 3, eachYearOfInterval: 12 };
  if (Object.hasOwn(stepMonths, helper)) {
    const stride = stepMonths[helper];
    for (const year of [2024, 2025]) {
      const startMonth = 9;
      const first = utc(year, startMonth, 12, 8);
      for (const [count, step] of [[0, 1], [1, 1], [3, 1], [4, 2], [4, -2], [-4, 2], [-4, -2]]) {
        const last = utc(year, startMonth + count * stride, 22, 12);
        const firstMonth = Math.floor(startMonth / stride) * stride;
        const lastMonth = firstMonth + count * stride;
        const expected: number[] = [];
        for (let month = Math.min(firstMonth, lastMonth); month <= Math.max(firstMonth, lastMonth); month += stride * Math.abs(step)) {
          expected.push(utc(year, month));
        }
        if ((count < 0) !== (step < 0)) expected.reverse();
        add(`${helper}(${interval(`new UTCDate(${first})`, `new UTCDate(${last})`)}, { step: ${step} }).map(Number).join(',')`, expected.join(','));
      }
    }
  }
  if (helper === 'intervalToDuration') {
    for (const [year, month, date] of [[2024, 0, 15], [2025, 8, 21]]) {
      const start = utc(year, month, date, 13, 20, 30);
      for (const [years, months, days, hours, minutes, seconds] of [
        [0, 0, 0, 0, 0, 1], [0, 0, 0, 0, 1, 0], [0, 0, 0, 1, 0, 0],
        [0, 0, 1, 0, 0, 0], [0, 1, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0],
        [1, 2, 3, 4, 5, 6], [0, 0, 5, 2, 1, 0],
      ]) {
        const end = utc(year + years, month + months, date + days, 13 + hours, 20 + minutes, 30 + seconds);
        const duration = { years, months, days, hours, minutes, seconds };
        for (const direction of [1, -1]) {
          for (const [unit, magnitude] of Object.entries(duration)) {
            const endpoints = direction === 1 ? [start, end] : [end, start];
            add(`intervalToDuration(${interval(zoned(endpoints[0]), zoned(endpoints[1]))}).${unit} ?? 0`, magnitude * direction || 0);
          }
        }
      }
    }
  }
  if (helper === 'getOverlappingDaysInIntervals') {
    for (const start of [utc(2024, 0, 15, 12), utc(2025, 6, 16, 12)]) {
      for (const [a, b, c, d, expected] of [
        [0, 1, 1, 2, 0], [0, 1, -1, 0, 0], [0, 24, 23, 48, 1], [0, 48, 24, 72, 1],
        [0, 72, 23, 49, 2], [72, 0, 49, 23, 2], [0, 48, 12, 36, 1], [0, 0, -1, 1, 0],
      ]) {
        const args = [interval(plain(start + a * hour), plain(start + b * hour)),
          interval(plain(start + c * hour), plain(start + d * hour))];
        add(`getOverlappingDaysInIntervals(${args.join(', ')})`, expected);
      }
    }
  }
  if (helper === 'milliseconds') {
    const daysInYear = 365.2425;
    const msFrom = (d: { years?: number; months?: number; weeks?: number; days?: number; hours?: number; minutes?: number; seconds?: number }) => {
      let totalDays = 0;
      if (d.years) totalDays += d.years * daysInYear;
      if (d.months) totalDays += d.months * (daysInYear / 12);
      if (d.weeks) totalDays += d.weeks * 7;
      if (d.days) totalDays += d.days;
      let totalSeconds = totalDays * 24 * 60 * 60;
      if (d.hours) totalSeconds += d.hours * 60 * 60;
      if (d.minutes) totalSeconds += d.minutes * 60;
      if (d.seconds) totalSeconds += d.seconds;
      return Math.trunc(totalSeconds * 1000);
    };
    for (const sign of [-1, 1]) {
      for (const duration of [
        { years: sign * 1 },
        { years: sign * 2 },
        { months: sign * 3 },
        { weeks: sign * 2 },
        { days: sign * 5 },
        { hours: sign * 2 },
        { minutes: sign * 5 },
        { years: sign * 1, hours: sign * 3, minutes: sign * 15 },
      ]) {
        add(`milliseconds(${JSON.stringify(duration)})`, msFrom(duration));
      }
    }
  }
  return [...new Set(assertions)];
}

export function tokenContractAssertions(helper: string): string[] {
  const assertions: string[] = [];
  const add = (expression: string, expected: unknown) => assertions.push(
    `expect(${expression}).toBe(${JSON.stringify(expected)});`,
  );
  if (helper === 'parse') {
    for (const year of [2024, 2025]) {
      const ref = `new UTCDate(${utc(year, 5, 15)})`;
      for (const [text, pattern, expected] of [
        ['00', 'hh', Number.NaN], ['13', 'hh', Number.NaN],
        ['12 AM', 'hh a', utc(year, 5, 15, 0)], ['12 PM', 'hh a', utc(year, 5, 15, 12)],
        ['01 PM', 'hh a', utc(year, 5, 15, 13)], ['11 AM', 'hh a', utc(year, 5, 15, 11)],
        ['2024-366', 'yyyy-DDD', utc(2024, 11, 31)], ['2020-366', 'yyyy-DDD', utc(2020, 11, 31)],
        ['2100-366', 'yyyy-DDD', Number.NaN], ['1900-366', 'yyyy-DDD', Number.NaN],
        ['2024-000', 'yyyy-DDD', Number.NaN], ['2025-000', 'yyyy-DDD', Number.NaN],
        ['2024-02-29', 'yyyy-MM-dd', utc(2024, 1, 29)], ['2020-02-29', 'yyyy-MM-dd', utc(2020, 1, 29)],
        ['1900-02-29', 'yyyy-MM-dd', Number.NaN], ['2100-02-29', 'yyyy-MM-dd', Number.NaN],
        ['2024-04-31', 'yyyy-MM-dd', Number.NaN], ['2025-06-31', 'yyyy-MM-dd', Number.NaN],
        ['2024-02-29T00:15:00+054530', "yyyy-MM-dd'T'HH:mm:ssXXXX", utc(2024, 1, 28, 18, 29, 30)],
        ['2025-08-01T23:59:00-033015', "yyyy-MM-dd'T'HH:mm:ssXXXX", utc(2025, 7, 2, 3, 29, 15)],
        ['0', 'K', utc(year, 5, 15, 0)], ['11', 'KK', utc(year, 5, 15, 11)],
        ['12', 'KK', Number.NaN], ['00', 'KK', utc(year, 5, 15, 0)],
        ['11 PM', 'KK a', utc(year, 5, 15, 23)], ['00 PM', 'KK a', utc(year, 5, 15, 12)],
      ] as const) {
        const expr = `+parse(${JSON.stringify(text)}, ${JSON.stringify(pattern)}, ${ref})`;
        if (Number.isNaN(expected)) assertions.push(`expect(${expr}).toBeNaN();`);
        else add(expr, expected);
      }
      for (const reference of [23, 49, 51, 99, 100, 101, 149, 1950, 1999, 2000, 2099]) {
        const candidates = Array.from({length: 300}, (_, i) => Math.max(1, reference - 150) + i);
        for (const number of [0, 1, 49, 50, 51, 99]) {
          const expected = candidates.filter(value => value % 100 === number)
            .sort((a, b) => Math.abs(a - reference) - Math.abs(b - reference))[0];
          if (Math.abs(reference - expected) === 50 || reference < 51) continue;
          const referenceDate = `new UTCDate(${utc(reference, year === 2024 ? 0 : 10, 15)})`;
          add(`+parse('${String(number).padStart(2, '0')}', 'yy', ${referenceDate})`, utc(expected, 0));
        }
      }
    }
  }
  if (helper === 'format') {
    for (const [year, month, date] of [[2024, 1, 29], [2025, 7, 1]]) {
      for (const hour of [0, 1, 3, 4, 11, 12, 13, 16, 17, 23]) {
        const time = utc(year, month, date, hour, 5, 9, 123);
        const b = hour === 0 ? 'midnight' : hour === 12 ? 'noon' : hour < 12 ? 'AM' : 'PM';
        const B = hour < 4 ? 'at night' : hour < 12 ? 'in the morning' : hour < 17 ? 'in the afternoon' : 'in the evening';
        const expected = [b, B, hour < 12 ? 'AM' : 'PM', String(hour % 12 || 12).padStart(2, '0'), '12'];
        for (const [index, token] of ['b', 'B', 'a', 'hh', 'SS'].entries()) {
          add(`format(${plain(time)}, '${token}', { in: tz('UTC') })`, expected[index]);
        }
      }
    }
    for (const [iso, zone, expected] of [
      ['2024-08-01T00:30:00Z', 'America/New_York', 'in the evening'],
      ['2025-01-01T23:30:00Z', 'Asia/Kathmandu', 'in the morning'],
      ['2024-05-10T12:30:00Z', 'Pacific/Marquesas', 'at night'],
      ['2025-10-04T15:30:00Z', 'Australia/Lord_Howe', 'at night'],
    ]) add(`format(${plain(instant(iso))}, 'B', { in: tz(${JSON.stringify(zone)}) })`, expected);
  }
  return [...new Set(assertions)];
}

export function coreExtraContractAssertions(helper: string): string[] {
  const assertions: string[] = [];
  const add = (expression: string, expected: unknown) => {
    assertions.push(`expect(${expression}).toBe(${JSON.stringify(expected)});`);
  };
  if (helper === 'differenceInDays') {
    for (const [a, b, expected] of [
      [utc(2024, 0, 15, 12), utc(2024, 0, 15, 12), 0],
      [utc(2024, 0, 16, 12), utc(2024, 0, 15, 12), 1],
      [utc(2024, 0, 15, 12), utc(2024, 0, 16, 12), -1],
      [utc(2024, 0, 16, 11, 59, 59), utc(2024, 0, 15, 12, 0, 0), 0],
      [utc(2024, 0, 15, 12, 0, 0), utc(2024, 0, 16, 11, 59, 59), 0],
      [utc(2024, 0, 17, 12, 0, 1), utc(2024, 0, 15, 12, 0, 0), 2],
      [utc(2024, 0, 15, 12, 0, 0), utc(2024, 0, 17, 12, 0, 1), -2],
      [utc(2024, 2, 1, 0), utc(2024, 1, 28, 0), 2],
      [utc(2025, 2, 1, 0), utc(2025, 1, 28, 0), 1],
      [utc(2024, 0, 15, 12, 0, 0, 500), utc(2024, 0, 15, 12, 0, 0, 499), 0],
      [utc(2024, 0, 16, 12, 0, 0, 499), utc(2024, 0, 15, 12, 0, 0, 500), 0],
    ] as const) {
      add(`differenceInDays(${zoned(a)}, ${zoned(b)})`, expected);
    }
    // Zones without daylight saving: full days equal elapsed time, truncated toward zero.
    for (const [zone, base] of [
      ['UTC', utc(2024, 1, 27, 13, 25, 18, 512)], ['UTC', utc(2025, 11, 30, 9, 41, 37, 204)],
      ['Asia/Kathmandu', utc(2025, 7, 30, 7, 12, 46, 318)], ['Pacific/Marquesas', utc(2024, 9, 29, 20, 33, 21, 740)],
    ] as const) {
      for (const days of [1, 3, 35, 370]) {
        for (const unit of [1, 1000, 60_000, hour]) {
          for (const offset of [-unit, 0, unit]) {
            const other = base + days * day + offset;
            const expected = offset < 0 ? days - 1 : days;
            add(`differenceInDays(${zoned(other, zone)}, ${zoned(base, zone)})`, expected);
            add(`differenceInDays(${zoned(base, zone)}, ${zoned(other, zone)})`, expected === 0 ? 0 : -expected);
          }
        }
      }
    }
    for (const [zone, later, earlier, expected] of [
      ['America/New_York', '2024-03-10T03:30:00-04:00', '2024-03-09T03:30:00-05:00', 1],
      ['America/New_York', '2024-11-03T02:30:00-05:00', '2024-11-02T02:30:00-04:00', 1],
      ['Europe/Berlin', '2025-03-30T03:15:00+02:00', '2025-03-29T03:15:00+01:00', 1],
      ['Australia/Lord_Howe', '2024-10-06T03:15:00+11:00', '2024-10-05T03:15:00+10:30', 1],
      // Year / month / day / hour / minute / second / ms UTC-straddling & tie pairs for compareLocalAsc
      ['Asia/Tokyo', '2025-01-01T02:00:00+09:00', '2024-12-31T23:00:00+09:00', 0],
      ['America/New_York', '2024-12-31T22:00:00-05:00', '2025-01-01T01:00:00-05:00', 0],
      ['Asia/Tokyo', '2024-02-01T01:30:00+09:00', '2024-01-31T22:30:00+09:00', 0],
      ['America/New_York', '2024-03-31T23:15:00-04:00', '2024-04-01T01:15:00-04:00', 0],
      ['Asia/Tokyo', '2024-06-16T01:00:00+09:00', '2024-06-15T01:00:00+09:00', 1],
      ['America/New_York', '2024-06-15T22:00:00-04:00', '2024-06-14T22:00:00-04:00', 1],
      ['Asia/Kolkata', '2024-07-10T00:15:00+05:30', '2024-07-09T00:15:00+05:30', 1],
      ['America/New_York', '2024-07-10T00:20:00-04:00', '2024-07-11T00:10:00-04:00', 0],
      ['Asia/Tokyo', '2024-08-12T00:10:00+09:00', '2024-08-13T00:20:00+09:00', 0],
      ['Asia/Kolkata', '2024-09-05T10:20:30.000+05:30', '2024-09-05T10:45:30.000+05:30', 0],
      ['Asia/Kolkata', '2024-09-06T10:45:30.000+05:30', '2024-09-06T10:20:30.000+05:30', 0],
      ['Asia/Tokyo', '2024-10-07T02:00:10.000+09:00', '2024-10-07T02:00:40.000+09:00', 0],
      ['Asia/Tokyo', '2024-10-08T02:00:40.000+09:00', '2024-10-08T02:00:10.000+09:00', 0],
      ['Asia/Tokyo', '2024-10-09T02:00:10.100+09:00', '2024-10-09T02:00:10.900+09:00', 0],
      ['America/New_York', '2024-10-10T22:00:10.900-04:00', '2024-10-10T22:00:10.100-04:00', 0],
      // Negative / zero sub-day and 1-day-minus-1ms boundaries for diff < 0 and diff > 0
      ['UTC', '2024-04-10T10:00:00.000Z', '2024-04-11T10:00:00.001Z', -1],
      ['UTC', '2024-04-12T10:00:00.001Z', '2024-04-11T10:00:00.000Z', 1],
      ['UTC', '2024-04-13T10:00:00.000Z', '2024-04-14T09:59:59.999Z', 0],
      ['UTC', '2024-04-15T09:59:59.999Z', '2024-04-14T10:00:00.000Z', 0],
      ['UTC', '2024-04-16T08:00:00.500Z', '2024-04-17T08:00:00.500Z', -1],
      ['UTC', '2024-04-18T12:00:00.000Z', '2024-04-18T12:00:00.001Z', 0],
      ['UTC', '2024-04-19T12:00:00.001Z', '2024-04-19T12:00:00.000Z', 0],
      ['UTC', '2024-04-20T12:00:10.000Z', '2024-04-20T12:00:25.000Z', 0],
      ['UTC', '2024-04-21T12:00:25.000Z', '2024-04-21T12:00:10.000Z', 0],
      ['UTC', '2024-04-22T12:10:00.000Z', '2024-04-22T12:30:00.000Z', 0],
      ['UTC', '2024-04-23T12:30:00.000Z', '2024-04-23T12:10:00.000Z', 0],
      ['UTC', '2024-04-24T12:00:00.000Z', '2024-04-24T14:00:00.000Z', 0],
      ['UTC', '2024-04-25T14:00:00.000Z', '2024-04-25T12:00:00.000Z', 0],
    ] as const) {
      add(`differenceInDays(${zoned(instant(later), zone)}, ${zoned(instant(earlier), zone)})`, expected);
    }
  }
  if (helper === 'add') {
    for (const [base, dur, expected] of [
      [utc(2024, 0, 31, 10, 0), { months: 1 }, utc(2024, 1, 29, 10, 0)],
      [utc(2025, 0, 31, 10, 0), { months: 1 }, utc(2025, 1, 28, 10, 0)],
      [utc(2024, 1, 29, 12, 0), { years: 1 }, utc(2025, 1, 28, 12, 0)],
      [utc(2024, 5, 11, 12, 0), { weeks: 2, days: 3 }, utc(2024, 5, 28, 12, 0)],
      [utc(2024, 5, 12, 12, 0), { hours: 2, minutes: 30, seconds: 15 }, utc(2024, 5, 12, 14, 30, 15)],
      [utc(2024, 5, 13, 12, 0), { years: 1, months: 2, weeks: 1, days: 3, hours: 4, minutes: 5, seconds: 6 }, utc(2025, 7, 23, 16, 5, 6)],
      [utc(2024, 5, 14, 12, 0), { days: -5, hours: -2 }, utc(2024, 5, 9, 10, 0)],
      [utc(2024, 5, 15, 12, 0), { months: 0, days: 0 }, utc(2024, 5, 15, 12, 0)],
      [utc(2024, 5, 16, 12, 0), { years: 0, weeks: 1 }, utc(2024, 5, 23, 12, 0)],
      [utc(2024, 5, 17, 12, 0), { minutes: -90 }, utc(2024, 5, 17, 10, 30)],
      [utc(2024, 5, 18, 12, 0), { seconds: 3661 }, utc(2024, 5, 18, 13, 1, 1)],
      [utc(2024, 5, 19, 12, 0), {}, utc(2024, 5, 19, 12, 0)],
    ] as const) {
      add(`+add(new UTCDate(${base}), ${JSON.stringify(dur)})`, expected);
    }
  }
  if (helper === 'getWeekOfMonth') {
    for (const [y, m, d, opts, expected] of [
      [2024, 0, 1, undefined, 1],
      [2024, 0, 6, undefined, 1],
      [2024, 0, 7, undefined, 2],
      [2024, 0, 31, undefined, 5],
      [2024, 0, 1, { weekStartsOn: 1 }, 1],
      [2024, 0, 7, { weekStartsOn: 1 }, 1],
      [2024, 0, 8, { weekStartsOn: 1 }, 2],
      [2024, 2, 31, { weekStartsOn: 0 }, 6],
      [2024, 2, 31, { weekStartsOn: 1 }, 5],
      [2025, 1, 1, { weekStartsOn: 0 }, 1],
      [2025, 1, 2, { weekStartsOn: 0 }, 2],
    ] as const) {
      const optLiteral = opts ? `{ weekStartsOn: ${opts.weekStartsOn}, in: tz('UTC') }` : `{ in: tz('UTC') }`;
      add(`getWeekOfMonth(${plain(utc(y, m, d, 12))}, ${optLiteral})`, expected);
    }
  }
  if (helper === 'areIntervalsOverlapping') {
    const b = utc(2024, 5, 10, 12);
    for (const [l1, l2, r1, r2, opts, expected] of [
      [0, 5, 3, 8, undefined, true],
      [0, 5, 5, 8, undefined, false],
      [0, 5, 5, 8, { inclusive: true }, true],
      [0, 5, 6, 8, { inclusive: true }, false],
      [5, 0, 8, 3, undefined, true],
      [5, 0, 8, 5, undefined, false],
      [5, 0, 8, 5, { inclusive: true }, true],
      [10, 14, 6, 10, undefined, false],
      [10, 14, 6, 10, { inclusive: true }, true],
      [15, 18, 10, 12, undefined, false],
      [15, 18, 10, 12, { inclusive: true }, false],
      [20, 23, 25, 29, undefined, false],
      [20, 23, 25, 29, { inclusive: true }, false],
      [0, 2, 2, 2, undefined, false],
      [0, 2, 2, 2, { inclusive: true }, true],
      [0, 10, 3, 7, undefined, true],
      [3, 7, 0, 10, undefined, true],
      [0, 3, 4, 6, undefined, false],
    ] as const) {
      const li = interval(plain(b + l1 * day), plain(b + l2 * day));
      const ri = interval(plain(b + r1 * day), plain(b + r2 * day));
      const arg = opts ? `${li}, ${ri}, ${JSON.stringify(opts)}` : `${li}, ${ri}`;
      add(`areIntervalsOverlapping(${arg})`, expected);
    }
  }
  if (helper === 'max' || helper === 'min') {
    const b = utc(2024, 5, 10, 12);
    const sets = [
      [[0, 2, 1], 2, 0],
      [[-3, -1, -2], -1, -3],
      [[5, 5, 5], 5, 5],
      [[10, 0, 20, -5], 20, -5],
      [[7], 7, 7],
      [[1, 2, 3, 4], 4, 1],
      [[4, 3, 2, 1], 4, 1],
      [[-10, 0, 10], 10, -10],
      [[0, -1, 1], 1, -1],
    ] as const;
    for (const [offsets, mx, mn] of sets) {
      const arr = `[${offsets.map(o => zoned(b + o * day)).join(', ')}]`;
      add(`+${helper}(${arr})`, b + (helper === 'max' ? mx : mn) * day);
    }
    add(`Number.isNaN(+${helper}([${zoned(b)}, new UTCDate(NaN)]))`, true);
    add(`Number.isNaN(+${helper}([new UTCDate(NaN), ${zoned(b)}]))`, true);
    add(`Number.isNaN(+${helper}([]))`, true);
  }
  if (helper === 'getISOWeekYear') {
    for (const [y, m, d, expected] of [
      [2023, 11, 31, 2023],
      [2024, 0, 1, 2024],
      [2024, 11, 29, 2024],
      [2024, 11, 30, 2025],
      [2024, 11, 31, 2025],
      [2025, 0, 1, 2025],
      [2025, 11, 29, 2026],
      [2026, 0, 1, 2026],
      [2026, 11, 31, 2026],
      [2027, 0, 1, 2026],
      [2027, 0, 3, 2026],
      [2027, 0, 4, 2027],
    ] as const) {
      add(`getISOWeekYear(${plain(utc(y, m, d, 0, 0, 0))}, { in: tz('UTC') })`, expected);
    }
    for (const [iso, zone, expected] of [
      ['2025-01-01T02:00:00+09:00', 'Asia/Tokyo', 2025],
      ['2024-12-31T22:00:00-05:00', 'America/New_York', 2025],
      ['2027-01-01T02:00:00+09:00', 'Asia/Tokyo', 2026],
      ['2026-12-31T22:00:00-05:00', 'America/New_York', 2026],
    ] as const) {
      add(`getISOWeekYear(${plain(instant(iso))}, { in: tz(${JSON.stringify(zone)}) })`, expected);
    }
  }
  if (helper === 'getWeekYear') {
    for (const [y, m, d, opts, expected] of [
      [2024, 11, 28, undefined, 2024],
      [2024, 11, 29, undefined, 2025],
      [2025, 0, 1, undefined, 2025],
      [2025, 11, 28, undefined, 2026],
      [2026, 11, 26, undefined, 2026],
      [2026, 11, 27, undefined, 2027],
      [2024, 11, 29, { weekStartsOn: 1, firstWeekContainsDate: 4 }, 2024],
      [2024, 11, 30, { weekStartsOn: 1, firstWeekContainsDate: 4 }, 2025],
      [2027, 0, 3, { weekStartsOn: 1, firstWeekContainsDate: 4 }, 2026],
      [2027, 0, 4, { weekStartsOn: 1, firstWeekContainsDate: 4 }, 2027],
      [2023, 0, 1, { weekStartsOn: 1, firstWeekContainsDate: 4 }, 2022],
      [2023, 11, 30, undefined, 2023],
      [2023, 11, 31, undefined, 2024],
      [2026, 0, 1, { weekStartsOn: 1, firstWeekContainsDate: 4 }, 2026],
    ] as const) {
      const optLiteral = opts
        ? `{ weekStartsOn: ${opts.weekStartsOn}, firstWeekContainsDate: ${opts.firstWeekContainsDate}, in: tz('UTC') }`
        : `{ in: tz('UTC') }`;
      add(`getWeekYear(${plain(utc(y, m, d, 0, 0, 0))}, ${optLiteral})`, expected);
    }
    for (const [iso, zone, expected] of [
      ['2025-01-01T02:00:00+09:00', 'Asia/Tokyo', 2025],
      ['2024-12-31T22:00:00-05:00', 'America/New_York', 2025],
      ['2023-01-01T02:00:00+09:00', 'Asia/Tokyo', 2023],
      ['2022-12-31T22:00:00-05:00', 'America/New_York', 2022],
    ] as const) {
      add(`getWeekYear(${plain(instant(iso))}, { in: tz(${JSON.stringify(zone)}) })`, expected);
    }
  }
  return [...new Set(assertions)];
}


export function parserContractAssertions(helper: string): string[] {
  const assertions: string[] = [];
  if (helper !== 'parse') return assertions;
  const add = (text: string, pattern: string, refMs: number, expected: number | 'NaN') => {
    const expr = `+parse(${JSON.stringify(text)}, ${JSON.stringify(pattern)}, new UTCDate(${refMs}))`;
    assertions.push(expected === 'NaN' ? `expect(${expr}).toBeNaN();` : `expect(${expr}).toBe(${expected});`);
  };
  const ref = utc(2024, 5, 15);
  const cases: [string, string, number | 'NaN'][] = [
    // Hour0to23 (H/HH) — distinct text+pattern per boundary
    ['0', 'H', utc(2024, 5, 15, 0)], ['00', 'HH', utc(2024, 5, 15, 0)],
    ['23', 'H', utc(2024, 5, 15, 23)], ['23', 'HH', utc(2024, 5, 15, 23)],
    ['24', 'H', 'NaN'], ['24', 'HH', 'NaN'], ['-1', 'H', 'NaN'],
    // Hour1To24 (k/kk)
    ['1', 'k', utc(2024, 5, 15, 1)], ['01', 'kk', utc(2024, 5, 15, 1)],
    ['0', 'k', 'NaN'], ['00', 'kk', 'NaN'],
    ['24', 'k', utc(2024, 5, 15, 0)], ['24', 'kk', utc(2024, 5, 15, 0)],
    ['25', 'k', 'NaN'], ['25', 'kk', 'NaN'], ['12', 'k', utc(2024, 5, 15, 12)],
    // Minute (m/mm) & Second (s/ss)
    ['0', 'm', utc(2024, 5, 15, 0, 0)], ['00', 'mm', utc(2024, 5, 15, 0, 0)],
    ['59', 'm', utc(2024, 5, 15, 0, 59)], ['59', 'mm', utc(2024, 5, 15, 0, 59)],
    ['60', 'm', 'NaN'], ['60', 'mm', 'NaN'],
    ['0', 's', utc(2024, 5, 15, 0, 0, 0)], ['00', 'ss', utc(2024, 5, 15, 0, 0, 0)],
    ['59', 's', utc(2024, 5, 15, 0, 0, 59)], ['59', 'ss', utc(2024, 5, 15, 0, 0, 59)],
    ['60', 's', 'NaN'], ['60', 'ss', 'NaN'],
    // Month (M/MM/MMM/MMMM) & StandAloneMonth (L/LL/LLL/LLLL) — wide, abbr, narrow + out-of-range
    ['0', 'M', 'NaN'], ['00', 'MM', 'NaN'], ['13', 'M', 'NaN'], ['13', 'MM', 'NaN'],
    ['1', 'M', utc(2024, 0, 15)], ['01', 'MM', utc(2024, 0, 15)],
    ['12', 'M', utc(2024, 11, 15)], ['12', 'MM', utc(2024, 11, 15)],
    ['January', 'MMMM', utc(2024, 0, 15)], ['December', 'MMMM', utc(2024, 11, 15)],
    ['Jan', 'MMM', utc(2024, 0, 15)], ['Dec', 'MMM', utc(2024, 11, 15)],
    ['F', 'MMMMM', utc(2024, 1, 15)], ['S', 'MMMMM', utc(2024, 8, 15)],
    ['0', 'L', 'NaN'], ['00', 'LL', 'NaN'], ['13', 'L', 'NaN'], ['13', 'LL', 'NaN'],
    ['1', 'L', utc(2024, 0, 15)], ['02', 'LL', utc(2024, 1, 15)],
    ['12', 'L', utc(2024, 11, 15)], ['11', 'LL', utc(2024, 10, 15)],
    ['March', 'LLLL', utc(2024, 2, 15)], ['April', 'LLLL', utc(2024, 3, 15)],
    ['Mar', 'LLL', utc(2024, 2, 15)], ['Apr', 'LLL', utc(2024, 3, 15)],
    ['F', 'LLLLL', utc(2024, 1, 15)], ['N', 'LLLLL', utc(2024, 10, 15)],
    // Quarter (Q/QQ/QQQ/QQQQ/QQQQQ) & StandAloneQuarter (q/qq/qqq/qqqq/qqqqq)
    ['0', 'Q', 'NaN'], ['00', 'QQ', 'NaN'], ['5', 'Q', 'NaN'], ['05', 'QQ', 'NaN'],
    ['1', 'Q', utc(2024, 0, 1)], ['01', 'QQ', utc(2024, 0, 1)],
    ['4', 'Q', utc(2024, 9, 1)], ['04', 'QQ', utc(2024, 9, 1)],
    ['Q1', 'QQQ', utc(2024, 0, 1)], ['Q4', 'QQQ', utc(2024, 9, 1)],
    ['1st quarter', 'QQQQ', utc(2024, 0, 1)], ['2nd quarter', 'QQQQ', utc(2024, 3, 1)],
    ['3', 'QQQQQ', utc(2024, 6, 1)], ['4', 'QQQQQ', utc(2024, 9, 1)],
    ['0', 'q', 'NaN'], ['00', 'qq', 'NaN'], ['5', 'q', 'NaN'], ['05', 'qq', 'NaN'],
    ['1', 'q', utc(2024, 0, 1)], ['02', 'qq', utc(2024, 3, 1)],
    ['4', 'q', utc(2024, 9, 1)], ['03', 'qq', utc(2024, 6, 1)],
    ['Q2', 'qqq', utc(2024, 3, 1)], ['Q3', 'qqq', utc(2024, 6, 1)],
    ['1st quarter', 'qqqq', utc(2024, 0, 1)], ['4th quarter', 'qqqq', utc(2024, 9, 1)],
    ['1', 'qqqqq', utc(2024, 0, 1)], ['2', 'qqqqq', utc(2024, 3, 1)],
    // AMPM (a/aa/aaaaa), AMPMMidnight (b/bb/bbbbb), DayPeriod (B/BBBB), Era (G/GGGG/GGGGG)
    ['AM', 'a', utc(2024, 5, 15, 0)], ['am', 'aa', utc(2024, 5, 15, 0)],
    ['PM', 'a', utc(2024, 5, 15, 12)], ['pm', 'aa', utc(2024, 5, 15, 12)],
    ['a', 'aaaaa', utc(2024, 5, 15, 0)], ['p', 'aaaaa', utc(2024, 5, 15, 12)],
    ['midnight', 'b', utc(2024, 5, 15, 0)], ['midnight', 'bb', utc(2024, 5, 15, 0)],
    ['noon', 'b', utc(2024, 5, 15, 12)], ['noon', 'bb', utc(2024, 5, 15, 12)],
    ['mi', 'bbbbb', utc(2024, 5, 15, 0)], ['n', 'bbbbb', utc(2024, 5, 15, 12)],
    ['in the morning', 'B', utc(2024, 5, 15, 9)], ['in the evening', 'B', utc(2024, 5, 15, 19)],
    ['at night', 'B', utc(2024, 5, 15, 2)], ['in the afternoon', 'B', utc(2024, 5, 15, 14)],
    ['2024 AD', 'yyyy G', utc(2024, 0, 1)], ['2025 Anno Domini', 'yyyy GGGG', utc(2025, 0, 1)],
    ['2026 A', 'yyyy GGGGG', utc(2026, 0, 1)], ['0044 B', 'yyyy GGGGG', utc(-43, 0, 1)],
    ['0044 BC', 'yyyy G', utc(-43, 0, 1)], ['0010 Before Christ', 'yyyy GGGG', utc(-9, 0, 1)],
    // ISODay (i/ii/iii/iiii/iiiii/iiiiii), LocalDay (e/ee/eee/eeee/eeeee/eeeeee), StandAloneLocalDay (c..cccccc), Day (E..EEEEEE)
    ['0', 'i', 'NaN'], ['00', 'ii', 'NaN'], ['8', 'i', 'NaN'], ['08', 'ii', 'NaN'],
    ['1', 'i', utc(2024, 5, 10)], ['01', 'ii', utc(2024, 5, 10)],
    ['7', 'i', utc(2024, 5, 16)], ['07', 'ii', utc(2024, 5, 16)],
    ['Mon', 'iii', utc(2024, 5, 10)], ['Tuesday', 'iiii', utc(2024, 5, 11)],
    ['Fr', 'iiiiii', utc(2024, 5, 14)], ['W', 'iiiii', utc(2024, 5, 12)],
    ['0', 'e', 'NaN'], ['00', 'ee', 'NaN'], ['8', 'e', 'NaN'], ['08', 'ee', 'NaN'],
    ['1', 'e', utc(2024, 5, 9)], ['02', 'ee', utc(2024, 5, 10)],
    ['07', 'ee', utc(2024, 5, 15)], ['6', 'e', utc(2024, 5, 14)],
    ['Mon', 'eee', utc(2024, 5, 10)], ['Tuesday', 'eeee', utc(2024, 5, 11)],
    ['Fr', 'eeeeee', utc(2024, 5, 14)], ['W', 'eeeee', utc(2024, 5, 12)],
    ['0', 'c', 'NaN'], ['00', 'cc', 'NaN'], ['8', 'c', 'NaN'], ['08', 'cc', 'NaN'],
    ['1', 'c', utc(2024, 5, 9)], ['02', 'cc', utc(2024, 5, 10)],
    ['07', 'cc', utc(2024, 5, 15)], ['6', 'c', utc(2024, 5, 14)],
    ['Mon', 'ccc', utc(2024, 5, 10)], ['Tuesday', 'cccc', utc(2024, 5, 11)],
    ['Fr', 'cccccc', utc(2024, 5, 14)], ['W', 'ccccc', utc(2024, 5, 12)],
    ['Mon', 'EEE', utc(2024, 5, 10)], ['Monday', 'EEEE', utc(2024, 5, 10)],
    ['Sun', 'EEE', utc(2024, 5, 9)], ['Sunday', 'EEEE', utc(2024, 5, 9)],
    ['Fr', 'EEEEEE', utc(2024, 5, 14)], ['Sa', 'EEEEEE', utc(2024, 5, 15)],
    ['W', 'EEEEE', utc(2024, 5, 12)], ['F', 'EEEEE', utc(2024, 5, 14)],
    // ISOWeek (I/II), LocalWeek (w/ww)
    ['0', 'I', 'NaN'], ['00', 'II', 'NaN'], ['54', 'I', 'NaN'], ['54', 'II', 'NaN'],
    ['1', 'I', utc(2024, 0, 1)], ['01', 'II', utc(2024, 0, 1)],
    ['0', 'w', 'NaN'], ['00', 'ww', 'NaN'], ['54', 'w', 'NaN'], ['54', 'ww', 'NaN'],
    ['1', 'w', utc(2024, 0, 1)], ['01', 'ww', utc(2024, 0, 1)],
    // ExtendedYear (u/uuuu), ISOWeekYear (R/RR/RRRR), LocalWeekYear (Y/YY/YYYY), Year (y/yy/yyyy)
    ['-0001', 'uuuu', utc(-1, 0, 1)], ['-0005', 'uuuu', utc(-5, 0, 1)], ['2024', 'uuuu', utc(2024, 0, 1)],
    ['2025', 'u', utc(2025, 0, 1)], ['2026', 'u', utc(2026, 0, 1)],
    ['2024', 'RRRR', utc(2024, 0, 1)], ['2025', 'RRRR', utc(2024, 11, 30)],
    ['2024', 'R', utc(2024, 0, 1)], ['2025', 'R', utc(2024, 11, 30)],
    ['2025', 'YYYY', utc(2024, 11, 29)], ['2024', 'YYYY', utc(2023, 11, 31)],
    ['25', 'YY', utc(2024, 11, 29)], ['24', 'YY', utc(2023, 11, 31)],
    ['2025', 'Y', utc(2024, 11, 29)], ['2024', 'Y', utc(2023, 11, 31)],
    ['2024', 'yyyy', utc(2024, 0, 1)], ['2025', 'yyyy', utc(2025, 0, 1)],
    ['0000', 'yyyy', 'NaN'], ['0000', 'y', 'NaN'],
    // ISOTimezone (x/xx/xxx) & ISOTimezoneWithZ (X/XX/XXX)
    ['2024-06-15T12:00:00Z', "yyyy-MM-dd'T'HH:mm:ssX", utc(2024, 5, 15, 12, 0)],
    ['2024-06-15T12:00:00Z', "yyyy-MM-dd'T'HH:mm:ssXX", utc(2024, 5, 15, 12, 0)],
    ['2024-06-15T12:00:00+0530', "yyyy-MM-dd'T'HH:mm:ssXX", utc(2024, 5, 15, 6, 30)],
    ['2024-06-15T12:00:00-0400', "yyyy-MM-dd'T'HH:mm:ssXX", utc(2024, 5, 15, 16, 0)],
    ['2024-06-15T12:00:00-05:45', "yyyy-MM-dd'T'HH:mm:ssXXX", utc(2024, 5, 15, 17, 45)],
    ['2024-06-15T12:00:00+0000', "yyyy-MM-dd'T'HH:mm:ssxx", utc(2024, 5, 15, 12, 0)],
    ['2024-06-15T12:00:00+05:30', "yyyy-MM-dd'T'HH:mm:ssxxx", utc(2024, 5, 15, 6, 30)],
    ['2024-06-15T12:00:00-03:30', "yyyy-MM-dd'T'HH:mm:ssxxx", utc(2024, 5, 15, 15, 30)],
    ['2024-06-15T12:00:00Z', "yyyy-MM-dd'T'HH:mm:ssx", 'NaN'],
    ['2024-06-15T12:00:00Z', "yyyy-MM-dd'T'HH:mm:ssxx", 'NaN'],
    ['2024-06-15T12:00:00+2500', "yyyy-MM-dd'T'HH:mm:ssXX", 'NaN'],
    ['2024-06-15T12:00:00+0560', "yyyy-MM-dd'T'HH:mm:ssXX", 'NaN'],
  ];
  for (const [text, pattern, expected] of cases) add(text, pattern, ref, expected);
  return [...new Set(assertions)];
}

export function coreWave2ContractAssertions(helper: string): string[] {
  const assertions: string[] = [];
  const add = (expr: string, expected: unknown) => assertions.push(`expect(${expr}).toBe(${JSON.stringify(expected)});`);
  const utcTz = `, { in: tz('UTC') }`;
  if (helper === 'roundToNearestMinutes') {
    for (const [h, m, s, opts, eh, em] of [
      [12, 12, 0, `{ in: tz('UTC') }`, 12, 12],
      [12, 12, 29, `{ in: tz('UTC') }`, 12, 12],
      [12, 12, 30, `{ in: tz('UTC') }`, 12, 13],
      [12, 12, 0, `{ nearestTo: 15, in: tz('UTC') }`, 12, 15],
      [12, 7, 29, `{ nearestTo: 15, in: tz('UTC') }`, 12, 0],
      [12, 7, 30, `{ nearestTo: 15, in: tz('UTC') }`, 12, 15],
      [12, 7, 30, `{ nearestTo: 15, roundingMethod: 'floor', in: tz('UTC') }`, 12, 0],
      [12, 1, 0, `{ nearestTo: 15, roundingMethod: 'ceil', in: tz('UTC') }`, 12, 15],
      [12, 22, 30, `{ nearestTo: 15, roundingMethod: 'trunc', in: tz('UTC') }`, 12, 15],
      [23, 55, 0, `{ nearestTo: 15, in: tz('UTC') }`, 24, 0],
    ] as const) add(`+roundToNearestMinutes(${plain(utc(2024, 5, 15, h, m, s))}, ${opts})`, utc(2024, 5, 15, eh, em, 0));
    assertions.push(`expect(+roundToNearestMinutes(${plain(utc(2024, 5, 15, 12, 10))}, { nearestTo: 0, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestMinutes(${plain(utc(2024, 5, 16, 12, 10))}, { nearestTo: 0, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestMinutes(${plain(utc(2024, 5, 15, 12, 10))}, { nearestTo: 31, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestMinutes(${plain(utc(2024, 5, 16, 12, 10))}, { nearestTo: 32, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestMinutes(${plain(utc(2024, 5, 17, 12, 10))}, { nearestTo: 32, in: tz('UTC') })).toBeNaN();`);
  }
  if (helper === 'roundToNearestHours') {
    for (const [d, h, m, opts, ed, eh] of [
      [15, 12, 29, `{ in: tz('UTC') }`, 15, 12],
      [15, 12, 30, `{ in: tz('UTC') }`, 15, 13],
      [15, 13, 0, `{ nearestTo: 6, in: tz('UTC') }`, 15, 12],
      [15, 15, 0, `{ nearestTo: 6, in: tz('UTC') }`, 15, 18],
      [15, 15, 0, `{ nearestTo: 6, roundingMethod: 'floor', in: tz('UTC') }`, 15, 12],
      [15, 12, 1, `{ nearestTo: 6, roundingMethod: 'ceil', in: tz('UTC') }`, 15, 18],
      [15, 17, 59, `{ nearestTo: 6, roundingMethod: 'trunc', in: tz('UTC') }`, 15, 12],
      [15, 22, 0, `{ nearestTo: 6, in: tz('UTC') }`, 16, 0],
    ] as const) add(`+roundToNearestHours(${plain(utc(2024, 5, d, h, m))}, ${opts})`, utc(2024, 5, ed, eh, 0));
    assertions.push(`expect(+roundToNearestHours(${plain(utc(2024, 5, 15, 12, 0))}, { nearestTo: 0, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestHours(${plain(utc(2024, 5, 16, 12, 0))}, { nearestTo: 0, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestHours(${plain(utc(2024, 5, 15, 12, 0))}, { nearestTo: 13, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestHours(${plain(utc(2024, 5, 16, 12, 0))}, { nearestTo: 14, in: tz('UTC') })).toBeNaN();`);
    assertions.push(`expect(+roundToNearestHours(${plain(utc(2024, 5, 17, 12, 0))}, { nearestTo: 14, in: tz('UTC') })).toBeNaN();`);
  }
  if (helper === 'closestTo' || helper === 'closestIndexTo') {
    const b = utc(2024, 5, 15, 12);
    const wrap = (ms: number) => helper === 'closestTo' ? `+closestTo(${plain(ms)}, ` : `closestIndexTo(${plain(ms)}, `;
    const exp = (ms: number, idx: number) => helper === 'closestTo' ? ms : idx;
    for (const [targetOff, list, winOff, winIdx] of [
      [0, [-10, -2, 3, 10], -2, 1],
      [0, [5, -1, 1], -1, 1],
      [10, [0, 8, 13, 20], 8, 1],
      [0, [100], 100, 0],
      [-5, [-20, -6, 0], -6, 1],
      [7, [1, 4, 9, 15], 9, 2],
      [20, [18, 22, 25], 18, 0],
    ] as const) {
      const arr = `[${list.map(o => plain(b + o * hour)).join(', ')}]`;
      add(`${wrap(b + targetOff * hour)}${arr})`, exp(b + winOff * hour, winIdx));
    }
    assertions.push(`expect(${wrap(b)}[])).toBeUndefined();`);
    assertions.push(`expect(${helper === 'closestTo' ? '+' : ''}${helper}(new Date(NaN), [${plain(b)}])).toBeNaN();`);
  }
  if (helper === 'parseJSON') {
    for (const [text, expected] of [
      ['2024-06-15T12:30:45.123Z', Date.parse('2024-06-15T12:30:45.123Z')],
      ['2024-06-15T12:30:45Z', Date.parse('2024-06-15T12:30:45Z')],
      ['2024-06-15T12:30:45+05:30', Date.parse('2024-06-15T07:00:45Z')],
      ['2024-06-15T12:30:45-04:45', Date.parse('2024-06-15T17:15:45Z')],
      ['2024-06-15T12:30:45+09:15', Date.parse('2024-06-15T03:15:45Z')],
      ['2024-06-15 12:30:45.5Z', Date.parse('2024-06-15T12:30:45.500Z')],
      ['2024-06-15T12:30:45.123456Z', Date.parse('2024-06-15T12:30:45.123Z')],
      ['2024-02-29T00:00:00Z', Date.parse('2024-02-29T00:00:00Z')],
      ['1999-12-31T23:59:59+02:00', Date.parse('1999-12-31T21:59:59Z')],
    ] as const) add(`+parseJSON(${JSON.stringify(text)})`, expected);
    for (const bad of ['invalid', '', '2024-13-01T00:00:00Z', '2024-06-15T25:00:00Z']) {
      assertions.push(`expect(+parseJSON(${JSON.stringify(bad)})).toBeNaN();`);
    }
  }
  if (helper === 'formatDuration') {
    for (const [dur, opts, expected] of [
      [{ years: 2, months: 3 }, undefined, '2 years 3 months'],
      [{ years: 1, days: 1, hours: 1 }, undefined, '1 year 1 day 1 hour'],
      [{ minutes: 0, seconds: 5 }, undefined, '5 seconds'],
      [{ minutes: 0, seconds: 5 }, { zero: true, format: ['minutes', 'seconds'] }, '0 minutes 5 seconds'],
      [{ hours: 2, minutes: 30 }, { delimiter: ', ' }, '2 hours, 30 minutes'],
      [{ hours: 2, minutes: 30 }, { format: ['hours'] }, '2 hours'],
      [{}, undefined, ''],
      [{ weeks: 1, days: 2 }, undefined, '1 week 2 days'],
      [{ seconds: 0 }, { zero: true }, '0 years 0 months 0 weeks 0 days 0 hours 0 minutes 0 seconds'],
      [{ days: 3, seconds: 1 }, undefined, '3 days 1 second'],
    ] as const) {
      add(opts ? `formatDuration(${JSON.stringify(dur)}, ${JSON.stringify(opts)})` : `formatDuration(${JSON.stringify(dur)})`, expected);
    }
  }
  if (helper === 'compareAsc' || helper === 'compareDesc') {
    const sign = helper === 'compareAsc' ? 1 : -1;
    const b = utc(2024, 5, 10, 12);
    for (const [base, o1, o2, ord] of [
      [0, 0, 1, -1], [10, 1, 0, 1], [20, 0, 0, 0],
      [30, -5, 5, -1], [40, 5, -5, 1], [50, 100, 99, 1],
      [60, 2, 2, 0], [70, 0, 3, -1], [80, 4, 1, 1],
    ] as const) add(`${helper}(${plain(b + (base + o1) * day)}, ${plain(b + (base + o2) * day)})`, ord === 0 ? 0 : ord * sign);
    assertions.push(`expect(${helper}(new Date(NaN), ${plain(b)})).toBeNaN();`);
    assertions.push(`expect(${helper}(${plain(b)}, new Date(NaN))).toBeNaN();`);
  }
  if (helper === 'isWithinInterval') {
    for (const [baseDay, t, s, e, expected] of [
      [1, 10, 10, 15, true], [2, 15, 10, 15, true], [3, 12, 10, 15, true],
      [4, 9, 10, 15, false], [5, 16, 10, 15, false],
      [6, 12, 15, 10, true], [7, 10, 15, 10, true], [8, 15, 15, 10, true],
      [9, 9, 15, 10, false], [10, 16, 15, 10, false],
    ] as const) {
      const b = utc(2024, 3, baseDay, 12);
      add(`isWithinInterval(${plain(b + (t - 10) * day)}, ${interval(plain(b + (s - 10) * day), plain(b + (e - 10) * day))})`, expected);
    }
  }
  if (helper === 'isLeapYear') {
    for (const [y, expected] of [
      [2000, true], [2024, true], [2020, true], [2400, true],
      [1900, false], [2100, false], [2023, false], [2025, false],
    ] as const) add(`isLeapYear(${plain(utc(y, 5, 15))}${utcTz})`, expected);
    add(`isLeapYear(${plain(instant('2024-12-31T22:00:00-05:00'))}, { in: tz('America/New_York') })`, true);
    add(`isLeapYear(${plain(instant('2025-01-01T02:00:00+09:00'))}, { in: tz('Asia/Tokyo') })`, false);
  }
  if (helper === 'isSameMonth') {
    for (const [a, b, expected] of [
      [utc(2024, 5, 1), utc(2024, 5, 30), true],
      [utc(2024, 5, 1), utc(2024, 6, 1), false],
      [utc(2024, 5, 1), utc(2025, 5, 1), false],
      [utc(2024, 1, 1), utc(2024, 1, 29), true],
    ] as const) add(`isSameMonth(${plain(a)}, ${plain(b)}${utcTz})`, expected);
    add(`isSameMonth(${zoned(instant('2024-02-01T02:00:00+09:00'), 'Asia/Tokyo')}, ${zoned(instant('2024-01-31T20:00:00+09:00'), 'Asia/Tokyo')})`, false);
    add(`isSameMonth(${zoned(instant('2024-01-31T22:00:00-05:00'), 'America/New_York')}, ${zoned(instant('2024-02-01T02:00:00-05:00'), 'America/New_York')})`, false);
  }
  if (helper === 'getISODay') {
    for (const [d, expected] of [[9, 7], [10, 1], [11, 2], [12, 3], [13, 4], [14, 5], [15, 6]] as const) {
      add(`getISODay(${plain(utc(2024, 5, d, 12))}${utcTz})`, expected);
    }
    add(`getISODay(${plain(instant('2024-06-10T02:00:00+09:00'))}, { in: tz('Asia/Tokyo') })`, 1);
    add(`getISODay(${plain(instant('2024-06-09T22:00:00-04:00'))}, { in: tz('America/New_York') })`, 7);
  }
  if (helper === 'getDaysInYear') {
    for (const [y, expected] of [[2000, 366], [2024, 366], [1900, 365], [2023, 365], [2025, 365], [2100, 365]] as const) {
      add(`getDaysInYear(${plain(utc(y, 5, 15))}${utcTz})`, expected);
    }
    add(`getDaysInYear(${plain(instant('2024-12-31T22:00:00-05:00'))}, { in: tz('America/New_York') })`, 366);
    add(`getDaysInYear(${plain(instant('2025-01-01T02:00:00+09:00'))}, { in: tz('Asia/Tokyo') })`, 365);
  }
  if (helper === 'differenceInYears') {
    for (const [y1, m1, d1, y2, m2, d2, expected] of [
      [2025, 5, 15, 2024, 5, 15, 1],
      [2025, 5, 14, 2024, 5, 15, 0],
      [2024, 5, 15, 2025, 5, 15, -1],
      [2024, 5, 15, 2025, 5, 14, 0],
      [2025, 1, 28, 2024, 1, 29, 0],
      [2025, 2, 1, 2024, 1, 29, 1],
      [2028, 1, 29, 2024, 1, 29, 4],
    ] as const) add(`differenceInYears(${zoned(utc(y1, m1, d1, 12))}, ${zoned(utc(y2, m2, d2, 12))})`, expected);
  }
  if (helper === 'differenceInISOWeekYears') {
    for (const [y1, m1, d1, y2, m2, d2, expected] of [
      [2025, 0, 1, 2024, 0, 1, 1],
      [2024, 11, 30, 2024, 0, 1, 1],
      [2024, 11, 29, 2024, 0, 1, 0],
      [2024, 0, 1, 2025, 0, 1, -1],
      [2027, 0, 3, 2026, 0, 1, 0],
      [2027, 0, 4, 2026, 0, 1, 1],
      [2026, 0, 5, 2026, 0, 5, 0],
      [2023, 5, 15, 2023, 5, 15, 0],
    ] as const) add(`differenceInISOWeekYears(${zoned(utc(y1, m1, d1, 12))}, ${zoned(utc(y2, m2, d2, 12))})`, expected);
  }
  if (helper === 'setDay') {
    for (const [d, target, opts, ed] of [
      [12, 0, `{ in: tz('UTC') }`, 9],
      [13, 6, `{ in: tz('UTC') }`, 15],
      [14, 0, `{ weekStartsOn: 1, in: tz('UTC') }`, 16],
      [19, 1, `{ weekStartsOn: 1, in: tz('UTC') }`, 17],
      [20, 7, `{ in: tz('UTC') }`, 23],
      [21, -1, `{ in: tz('UTC') }`, 15],
      [18, 0, `{ in: tz('UTC') }`, 16],
      [17, 6, `{ weekStartsOn: 1, in: tz('UTC') }`, 22],
      [22, 8, `{ in: tz('UTC') }`, 24],
      [25, -2, `{ in: tz('UTC') }`, 21],
      [26, 8, `{ in: tz('UTC') }`, 31],
      [27, -2, `{ in: tz('UTC') }`, 21],
      [28, 0, `{ in: tz('UTC') }`, 23],
      [29, 6, `{ in: tz('UTC') }`, 29],
    ] as const) add(`+setDay(${plain(utc(2024, 5, d, 12))}, ${target}, ${opts})`, utc(2024, 5, ed, 12));
  }
  if (helper === 'setYear') {
    for (const [y, m, d, ny, em, ed] of [
      [2024, 5, 15, 2025, 5, 15],
      [2024, 1, 29, 2025, 1, 28],
      [2024, 1, 29, 2028, 1, 29],
      [2023, 0, 1, 2000, 0, 1],
    ] as const) add(`+setYear(${plain(utc(y, m, d, 12))}, ${ny}${utcTz})`, utc(ny, em, ed, 12));
  }
  if (helper === 'startOfWeek') {
    for (const [d, opts, ed] of [
      [12, `{ in: tz('UTC') }`, 9],
      [9, `{ in: tz('UTC') }`, 9],
      [12, `{ weekStartsOn: 1, in: tz('UTC') }`, 10],
      [9, `{ weekStartsOn: 1, in: tz('UTC') }`, 3],
      [15, `{ weekStartsOn: 6, in: tz('UTC') }`, 15],
    ] as const) add(`+startOfWeek(${plain(utc(2024, 5, d, 15, 30))}, ${opts})`, utc(2024, 5, ed, 0, 0, 0, 0));
  }
  if (helper === 'endOfWeek' || helper === 'lastDayOfWeek') {
    const ms = helper === 'endOfWeek' ? [23, 59, 59, 999] : [0, 0, 0, 0];
    for (const [d, opts, ed] of [
      [12, `{ in: tz('UTC') }`, 15],
      [15, `{ in: tz('UTC') }`, 15],
      [12, `{ weekStartsOn: 1, in: tz('UTC') }`, 16],
      [9, `{ weekStartsOn: 1, in: tz('UTC') }`, 9],
      [16, `{ weekStartsOn: 1, in: tz('UTC') }`, 16],
      [15, `{ weekStartsOn: 6, in: tz('UTC') }`, 21],
      [22, `{ weekStartsOn: 6, in: tz('UTC') }`, 28],
    ] as const) add(`+${helper}(${plain(utc(2024, 5, d, 15, 30))}, ${opts})`, utc(2024, 5, ed, ms[0], ms[1], ms[2], ms[3]));
  }
  if (helper === 'nextDay') {
    for (const [d, target, ed] of [
      [12, 3, 19], [13, 4, 20], [14, 5, 21], [12, 4, 13], [12, 0, 16], [12, 6, 15], [15, 0, 16], [9, 1, 10],
    ] as const) add(`+nextDay(${plain(utc(2024, 5, d, 12))}, ${target}${utcTz})`, utc(2024, 5, ed, 12));
  }
  if (helper === 'previousDay') {
    for (const [d, target, ed] of [
      [12, 3, 5], [13, 4, 6], [14, 5, 7], [12, 2, 11], [12, 0, 9], [12, 6, 8], [9, 6, 8], [15, 5, 14],
    ] as const) add(`+previousDay(${plain(utc(2024, 5, d, 12))}, ${target}${utcTz})`, utc(2024, 5, ed, 12));
  }
  return [...new Set(assertions)];
}
