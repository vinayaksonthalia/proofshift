export const profileTimes = [0, 3, 6, 9].map(month => Date.UTC(2024, month, 15, 12));

type OffsetProfile = {
  offsets: number[];
  representative: string | null;
  members: string[];
};

export type DateFnsOffsetProfiles = {
  zones: string[];
  profiles: OffsetProfile[];
};

function offsetMinutes(text: string) {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(text);
  if (!match || Number(match[3]) > 59) throw new Error('Unexpected timezone offset');
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return minutes * (match[1] === '-' ? -1 : 1) || 0;
}

function profileOffsets(zone: string): number[] {
  // The pinned inventory also lists POSIX-like UTC offsets. Interpret their
  // intended signed-minute value explicitly; some hosts ignore those TZ names.
  if (zone.startsWith('UTC+') || zone.startsWith('UTC-')) {
    return profileTimes.map(() => offsetMinutes(zone.slice(3)));
  }
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
  return profileTimes.map(time => {
    const offset = formatter.formatToParts(time).find(part => part.type === 'timeZoneName')?.value;
    if (!offset?.startsWith('GMT')) throw new Error('Missing IANA timezone offset');
    return offset === 'GMT' ? 0 : offsetMinutes(offset.slice(3));
  });
}

export function dateFnsOffsetProfiles(officialZones: readonly string[], preferred: readonly string[]): DateFnsOffsetProfiles {
  if (!officialZones.length || new Set(officialZones).size !== officialZones.length) throw new Error('Invalid timezone inventory');
  const ordered = [...new Set([...preferred.filter(zone => officialZones.includes(zone)), ...officialZones])];
  const byOffsets = new Map<string, OffsetProfile>();
  for (const zone of ordered) {
    const offsets = profileOffsets(zone);
    const key = JSON.stringify(offsets);
    const existing = byOffsets.get(key);
    if (existing) existing.members.push(zone);
    else byOffsets.set(key, { offsets, members: [zone], representative: null });
  }
  const profiles = [...byOffsets.values()];
  for (const profile of profiles) {
    const iana = profile.members.find(zone => !zone.startsWith('UTC+') && !zone.startsWith('UTC-'));
    // This IANA alias is supported by Chromium and has the required -12-hour
    // offset in every sample. Chromium rejects standalone fractional offset IDs.
    const fixedAlias = profile.members.includes('UTC-12:00') ? 'Etc/GMT+12' : null;
    profile.representative = iana ?? fixedAlias;
    if (profile.representative &&
        JSON.stringify(profileOffsets(profile.representative)) !== JSON.stringify(profile.offsets)) {
      throw new Error('Representative does not match timezone profile');
    }
  }
  return { profiles, zones: profiles.flatMap(profile => profile.representative ? [profile.representative] : []) };
}
