/**
 * Local-time rendering for the UTC timestamps Spond returns.
 * Zone: --tz (setTimeZone) > $SPOND_TZ > the process's system zone.
 */

let explicitZone: string | undefined;

function assertZone(zone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    throw new Error(`Unknown time zone: ${zone} (use an IANA name like Europe/Oslo)`);
  }
}

export function setTimeZone(zone: string): void {
  assertZone(zone);
  explicitZone = zone;
}

export function resetTimeZone(): void {
  explicitZone = undefined;
}

export function getTimeZone(): string {
  return explicitZone ?? process.env.SPOND_TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** "2026-09-08T16:00:00Z" in Europe/Oslo -> "2026-09-08T18:00:00+02:00". */
export function formatLocal(iso: string | undefined | null, zone: string = getTimeZone()): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    timeZoneName: 'longOffset'
  }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const rawOffset = get('timeZoneName'); // "GMT+02:00", "GMT-04:00" or "GMT"
  const offset = rawOffset === 'GMT' ? '+00:00' : rawOffset.replace('GMT', '');
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${offset}`;
}
