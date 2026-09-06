import { describe, test, expect, afterEach } from '@jest/globals';
import { formatLocal, setTimeZone, getTimeZone, resetTimeZone } from '../../src/local-time.js';

describe('local time', () => {
  afterEach(() => {
    resetTimeZone();
    delete process.env.SPOND_TZ;
  });

  test('formats a UTC instant in the given zone with its offset', () => {
    expect(formatLocal('2026-09-08T16:00:00Z', 'Europe/Oslo')).toBe('2026-09-08T18:00:00+02:00');
    expect(formatLocal('2026-01-08T16:00:00Z', 'Europe/Oslo')).toBe('2026-01-08T17:00:00+01:00');
    expect(formatLocal('2026-09-08T16:00:00Z', 'UTC')).toBe('2026-09-08T16:00:00+00:00');
  });

  test('returns undefined for missing or unparseable input', () => {
    expect(formatLocal(undefined, 'Europe/Oslo')).toBeUndefined();
    expect(formatLocal('unknown', 'Europe/Oslo')).toBeUndefined();
  });

  test('--tz (setTimeZone) wins over SPOND_TZ, which wins over the system default', () => {
    process.env.SPOND_TZ = 'Europe/Oslo';
    resetTimeZone();
    expect(getTimeZone()).toBe('Europe/Oslo');

    setTimeZone('America/New_York');
    expect(getTimeZone()).toBe('America/New_York');
    expect(formatLocal('2026-09-08T16:00:00Z')).toBe('2026-09-08T12:00:00-04:00');
  });

  test('rejects an unknown zone with a clear error', () => {
    expect(() => setTimeZone('Mars/Olympus')).toThrow(/time zone/i);
  });
});
