import { jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { AccessTokenCache } from '../../src/access-token-cache.js';

function makeToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64');
  const jwt = `${header}.${body}.signature`;
  return Buffer.from(jwt).toString('base64');
}

describe('AccessTokenCache', () => {
  test('returns a freshly exchanged token on first use', async () => {
    const freshToken = makeToken({ exp: (Date.now() + 24 * 60 * 60 * 1000) / 1000 });
    const exchange = jest.fn(async () => ({ accessToken: freshToken, refreshToken: 'new-refresh' }));
    const cache = new AccessTokenCache(exchange);

    const result = await cache.getAccessToken('a-refresh-token');

    expect(result).toBe(freshToken);
    expect(exchange).toHaveBeenCalledTimes(1);
  });

  test('returns the cached token on a second call without re-exchanging', async () => {
    const freshToken = makeToken({ exp: (Date.now() + 24 * 60 * 60 * 1000) / 1000 });
    const exchange = jest.fn(async () => ({ accessToken: freshToken, refreshToken: 'new-refresh' }));
    const cache = new AccessTokenCache(exchange);

    await cache.getAccessToken('a-refresh-token');
    const result = await cache.getAccessToken('a-refresh-token');

    expect(result).toBe(freshToken);
    expect(exchange).toHaveBeenCalledTimes(1);
  });

  test('re-exchanges when the cached token is expiring soon', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const soonToExpire = makeToken({ exp: (now.getTime() + 60_000) / 1000 });
    const renewed = makeToken({ exp: (now.getTime() + 24 * 60 * 60 * 1000) / 1000 });
    let call = 0;
    const exchange = jest.fn(async () => {
      call += 1;
      return call === 1
        ? { accessToken: soonToExpire, refreshToken: 'r1' }
        : { accessToken: renewed, refreshToken: 'r2' };
    });
    const cache = new AccessTokenCache(exchange, 30 * 60 * 1000);

    await cache.getAccessToken('a-refresh-token', undefined, now);
    const result = await cache.getAccessToken('a-refresh-token', undefined, now);

    expect(result).toBe(renewed);
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  test('caches separately per distinct refresh token', async () => {
    const tokenA = makeToken({ exp: (Date.now() + 24 * 60 * 60 * 1000) / 1000 });
    const tokenB = makeToken({ exp: (Date.now() + 24 * 60 * 60 * 1000) / 1000 });
    const exchange = jest.fn(async (refreshToken: string) =>
      refreshToken === 'refresh-a'
        ? { accessToken: tokenA, refreshToken: 'ra' }
        : { accessToken: tokenB, refreshToken: 'rb' }
    );
    const cache = new AccessTokenCache(exchange);

    const resultA = await cache.getAccessToken('refresh-a');
    const resultB = await cache.getAccessToken('refresh-b');

    expect(resultA).toBe(tokenA);
    expect(resultB).toBe(tokenB);
    expect(exchange).toHaveBeenCalledTimes(2);
  });
});
