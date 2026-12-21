export type TransitionInfo = {
  zone: string;
  type: 'gap' | 'fold';
  transition: string;
  priorMinutes: number;
  laterMinutes: number;
  input: string;
  expected: string;
};

export function discoverTransitions(zone: string, year: number): TransitionInfo[] {
  if (!zone || !Number.isInteger(year) || year < 1900 || year > 2100) throw new Error('Invalid transition query');
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
  const hour = 3600_000;
  const offset = (time: number) => {
    const name = formatter.formatToParts(time).find(part => part.type === 'timeZoneName')?.value;
    if (name === 'GMT') return 0;
    const match = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(name ?? '');
    if (!match) throw new Error('Unsupported Intl offset format');
    const [, sign, hours, minutes, seconds] = match;
    return (sign === '-' ? -1 : 1) * (+hours * hour + +minutes * 60000 + Number(seconds ?? 0) * 1000);
  };
  const result: TransitionInfo[] = [];
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  // These curated historical regimes have transitions spaced far apart; sample six-hour intervals.
  for (let time = start; time < end; time += 6 * hour) {
    const next = Math.min(time + 6 * hour, end - 1);
    const before = offset(time);
    const after = offset(next);
    if (before === after) continue;
    let low = time, high = next;
    while (high - low > 1) {
      const midpoint = Math.floor((low + high) / 2);
      if (offset(midpoint) === before) low = midpoint;
      else high = midpoint;
    }
    const type = after > before ? 'gap' : 'fold';
    const wall = high + (before + after) / 2;
    // Compatible disambiguation: shift gaps forward, choose the earlier instant for folds.
    const expected = wall - before;
    result.push({
      zone, type, transition: new Date(high).toISOString(),
      priorMinutes: before / 60000, laterMinutes: after / 60000,
      input: new Date(wall).toISOString().slice(0, 23), expected: new Date(expected).toISOString(),
    });
  }
  return result;
}
