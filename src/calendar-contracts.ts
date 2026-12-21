import { discoverTransitions, type TransitionInfo } from './calendar-timezones.ts';

const daylightWitness = (time: string) =>
  `expect(format(new Date('${time}T12:00:00Z'), 'Y-MM-DD HH:mm Z', { timeZone: 'America/New_York' })).toBe('${time} 08:00 -0400');`;

const decodedWidthWitness = (glyph: string, day: number) =>
  `expect(preparse('${glyph}${day}', '[${glyph}]D', { numeral: { encode: text => text, decode: text => text.replaceAll('${glyph}', '4') } }).D).toBe(${day});`;

const decimalMonthWitness = (year: number, month: number, expected: string) =>
  `expect(parse('19', 'D', { defaultDate: { Y: ${year}, M: ${month}, Z: 0 } }).toISOString()).toBe('${expected}T00:00:00.000Z');`;

export const calendarContracts = [
  {
    id: 'future-dst-season', path: 'src/datetime.ts', ruleId: 'sonarjs/no-nested-conditional', findingLine: 48,
    before: 'Math.ceil((Y2400 - time) / CYCLE)', after: 'Math.floor((Y2400 - time) / CYCLE)',
    testPath: 'tests/format.spec.ts',
    witness: [daylightWitness('2400-03-15')], heldOut: [daylightWitness('2401-11-01')],
  },
  {
    id: 'decoded-literal-width', path: 'src/preparse.ts', ruleId: 'sonarjs/cyclomatic-complexity', findingLine: 70,
    before: 'pr._index += literal.length;', after: 'pr._index += text.length;',
    testPath: 'tests/preparse.spec.ts',
    witness: [decodedWidthWitness('𝟜', 19)], heldOut: [decodedWidthWitness('𝟦', 28)],
  },
  {
    id: 'early-year-decimal-month', path: 'src/parse.ts', ruleId: 'sonarjs/cyclomatic-complexity', findingLine: 26,
    before: 'Math.trunc(pr.M ?? base.M) - (year < 100 ? 1900 * 12 : 0)',
    after: '(pr.M ?? base.M) - (year < 100 ? 1900 * 12 : 0)',
    testPath: 'tests/parse.spec.ts',
    witness: [decimalMonthWitness(23, 6.5, '0023-06-19')], heldOut: [decimalMonthWitness(71, 2.75, '0071-02-19')],
  },
];


const skipDay = (zone: string, year: number) => {
  const transition = discoverTransitions(zone, year).find(item => item.laterMinutes - item.priorMinutes === 1440);
  if (!transition) throw new Error('Known dateline transition missing from host Intl data');
  return transition;
};
const transitionAssertion = ({ input, zone, expected }: TransitionInfo) =>
  `expect(parse(${JSON.stringify(input)}, 'YYYY-MM-DD[T]HH:mm:ss.SSS', { timeZone: ${JSON.stringify(zone)} }).getTime()).toBe(${Date.parse(expected)});`;

const apia = skipDay('Pacific/Apia', 2011);
const kwajalein = skipDay('Pacific/Kwajalein', 1993);

export const calendarTransitionContract = {
  id: 'dateline-gap-fallback', path: 'src/zone.ts', ruleId: 'sonarjs/cyclomatic-complexity', findingLine: 25,
  complexityThreshold: 5,
  before: 'd * 86400 * 1000', after: 'd * 43200 * 1000', testPath: 'tests/parse.spec.ts',
  witness: [transitionAssertion(apia)], heldOut: [transitionAssertion(kwajalein)],
  oracle: { engine: 'Intl.DateTimeFormat', tz: process.versions.tz, icu: process.versions.icu, witness: apia, heldOut: kwajalein },
};
