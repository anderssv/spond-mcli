import { getTokenExpiration, isTokenExpiringSoon, isRefreshToken } from '../../src/domain-logic.js';

function makeToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64');
  const jwt = `${header}.${body}.signature`;
  return Buffer.from(jwt).toString('base64');
}

describe('getTokenExpiration', () => {
  test('returns the exp claim as a Date for a valid token', () => {
    const token = makeToken({ exp: 1787260708 });

    const result = getTokenExpiration(token);

    expect(result).toEqual(new Date(1787260708 * 1000));
  });

  test('returns null for a non-JWT token (e.g. "mock-data")', () => {
    const result = getTokenExpiration('mock-data');

    expect(result).toBeNull();
  });

  test('returns null when the JWT payload has no exp claim', () => {
    const token = makeToken({ sub: 'someone' });

    const result = getTokenExpiration(token);

    expect(result).toBeNull();
  });
});

describe('isTokenExpiringSoon', () => {
  test('returns true when now is past expiration', () => {
    const expiresAt = new Date('2026-08-19T12:00:00Z');
    const token = makeToken({ exp: expiresAt.getTime() / 1000 });
    const now = new Date('2026-08-19T13:00:00Z');

    const result = isTokenExpiringSoon(token, 30 * 60 * 1000, now);

    expect(result).toBe(true);
  });

  test('returns true when now is within the buffer before expiration', () => {
    const expiresAt = new Date('2026-08-19T13:00:00Z');
    const token = makeToken({ exp: expiresAt.getTime() / 1000 });
    const now = new Date('2026-08-19T12:45:00Z');

    const result = isTokenExpiringSoon(token, 30 * 60 * 1000, now);

    expect(result).toBe(true);
  });

  test('returns false when now is well before expiration (outside the buffer)', () => {
    const expiresAt = new Date('2026-08-19T13:00:00Z');
    const token = makeToken({ exp: expiresAt.getTime() / 1000 });
    const now = new Date('2026-08-19T10:00:00Z');

    const result = isTokenExpiringSoon(token, 30 * 60 * 1000, now);

    expect(result).toBe(false);
  });

  test('returns false when expiration cannot be determined', () => {
    const result = isTokenExpiringSoon('mock-data', 30 * 60 * 1000, new Date());

    expect(result).toBe(false);
  });
});

describe('isRefreshToken', () => {
  test('returns true for a token with type 15 (refresh)', () => {
    const token = makeToken({ type: 15, exp: 1787260708 });

    const result = isRefreshToken(token);

    expect(result).toBe(true);
  });

  test('returns false for a token with type 11 (access)', () => {
    const token = makeToken({ type: 11, exp: 1787260708 });

    const result = isRefreshToken(token);

    expect(result).toBe(false);
  });

  test('returns false for an undecodable token (e.g. "mock-data")', () => {
    const result = isRefreshToken('mock-data');

    expect(result).toBe(false);
  });
});
