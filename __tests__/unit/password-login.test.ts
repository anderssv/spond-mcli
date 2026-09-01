import { describe, test, expect, afterEach, jest } from '@jest/globals';

// Mock node-fetch to avoid ES module issues in tests
jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { extractAccessToken, extractRefreshToken } from '../../src/domain-logic.js';
import { performPasswordLogin, performTokenRefresh, refreshTokenFileIfExpiring, exchangeRefreshToken } from '../../src/login.js';

describe('extractAccessToken', () => {
  test('returns the token from a successful login response', () => {
    const response = { accessToken: { token: 'the-real-token', expiration: '2026-01-01T00:00:00Z' } };

    const result = extractAccessToken(response);

    expect(result).toBe('the-real-token');
  });

  test('throws with the safe error fields when accessToken is missing', () => {
    const response = { error: 'invalid_credentials', errorKey: 'wrongPassword', message: 'Wrong email or password' };

    expect(() => extractAccessToken(response)).toThrow(/wrongPassword/);
  });

  test('does not leak unsafe fields like phoneNumber or 2FA challenge tokens in the error', () => {
    const response = { error: 'two_factor_required', phoneNumber: '+4712345678', challengeToken: 'super-secret-otp-token' };

    let thrown: Error | undefined;
    try {
      extractAccessToken(response);
    } catch (e) {
      thrown = e as Error;
    }

    expect(thrown).toBeDefined();
    expect(thrown!.message).not.toContain('+4712345678');
    expect(thrown!.message).not.toContain('super-secret-otp-token');
  });

  test('throws a generic message when the response has no recognised diagnostic fields', () => {
    const response = {};

    expect(() => extractAccessToken(response)).toThrow('Login failed');
  });

  test('throws when accessToken.token is missing', () => {
    const response = { accessToken: { expiration: '2026-01-01T00:00:00Z' } };

    expect(() => extractAccessToken(response)).toThrow('Login failed');
  });

  test('throws when accessToken.token is empty', () => {
    const response = { accessToken: { token: '' } };

    expect(() => extractAccessToken(response)).toThrow('Login failed');
  });
});

describe('extractRefreshToken', () => {
  test('returns refreshToken.token from a successful response', () => {
    const response = { accessToken: { token: 'x' }, refreshToken: { token: 'the-refresh-token', expiration: '2026-11-17T20:59:03Z' } };

    const result = extractRefreshToken(response);

    expect(result).toBe('the-refresh-token');
  });

  test('returns undefined when refreshToken is missing', () => {
    const response = { accessToken: { token: 'x' } };

    const result = extractRefreshToken(response);

    expect(result).toBeUndefined();
  });

  test('returns undefined when refreshToken.token is missing', () => {
    const response = { accessToken: { token: 'x' }, refreshToken: { expiration: '2026-11-17T20:59:03Z' } };

    const result = extractRefreshToken(response);

    expect(result).toBeUndefined();
  });

  test('returns undefined when refreshToken.token is an empty string', () => {
    const response = { accessToken: { token: 'x' }, refreshToken: { token: '' } };

    const result = extractRefreshToken(response);

    expect(result).toBeUndefined();
  });
});

describe('performPasswordLogin', () => {
  const tempPaths: string[] = [];

  function newTempTokenPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'spond-password-login-'));
    tempPaths.push(dir);
    return join(dir, 'token');
  }

  afterEach(() => {
    tempPaths.forEach(p => rmSync(p, { recursive: true, force: true }));
    tempPaths.length = 0;
  });

  function stubFetch(responseBody: unknown, ok = true) {
    const captured: { url: string; options: any }[] = [];
    const fn = (async (url: string, options: any) => {
      captured.push({ url, options });
      return {
        ok,
        status: ok ? 200 : 401,
        json: async () => responseBody
      };
    }) as unknown as typeof import('node-fetch').default;
    return { captured, fn };
  }

  test('posts email and password to the login endpoint', async () => {
    const { captured, fn } = stubFetch({ accessToken: { token: 'a'.repeat(40) } });
    const path = newTempTokenPath();

    await performPasswordLogin('me@example.com', 'hunter2', path, fn);

    expect(captured[0].url).toBe('https://api.spond.com/core/v1/auth2/login');
    expect(JSON.parse(captured[0].options.body)).toEqual({ email: 'me@example.com', password: 'hunter2' });
  });

  test('saves the returned token to the token file with restrictive permissions', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token } });
    const path = newTempTokenPath();

    await performPasswordLogin('me@example.com', 'hunter2', path, fn);

    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, 'utf-8')).toBe(token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test('throws a descriptive error and does not write a file when login fails', async () => {
    const { fn } = stubFetch({ error: 'invalid_credentials', errorKey: 'wrongPassword' });
    const path = newTempTokenPath();

    await expect(performPasswordLogin('me@example.com', 'wrong', path, fn)).rejects.toThrow(/wrongPassword/);
    expect(existsSync(path)).toBe(false);
  });

  test('also saves the refreshToken to the refresh token file when present in the login response', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token }, refreshToken: { token: 'the-refresh-token' } });
    const tokenPath = newTempTokenPath();
    const refreshTokenPath = tokenPath + '-refresh';

    await performPasswordLogin('me@example.com', 'hunter2', tokenPath, fn, refreshTokenPath);

    expect(readFileSync(refreshTokenPath, 'utf-8')).toBe('the-refresh-token');
  });

  test('does not fail when refreshToken is absent from the login response', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token } });
    const tokenPath = newTempTokenPath();
    const refreshTokenPath = tokenPath + '-refresh';

    await expect(performPasswordLogin('me@example.com', 'hunter2', tokenPath, fn, refreshTokenPath)).resolves.toBe(token);
    expect(existsSync(refreshTokenPath)).toBe(false);
  });
});

describe('exchangeRefreshToken', () => {
  function stubFetch(responseBody: unknown, ok = true) {
    const captured: { url: string; options: any }[] = [];
    const fn = (async (url: string, options: any) => {
      captured.push({ url, options });
      return {
        ok,
        status: ok ? 200 : 401,
        json: async () => responseBody
      };
    }) as unknown as typeof import('node-fetch').default;
    return { captured, fn };
  }

  test('posts the refresh token to the refresh endpoint', async () => {
    const { captured, fn } = stubFetch({ accessToken: { token: 'a'.repeat(40) }, refreshToken: { token: 'new-refresh' } });

    await exchangeRefreshToken('old-refresh-token', fn);

    expect(captured[0].url).toBe('https://api.spond.com/core/v1/auth2/login/refresh');
    expect(JSON.parse(captured[0].options.body)).toEqual({ value: 'old-refresh-token' });
  });

  test('returns the new accessToken and refreshToken', async () => {
    const { fn } = stubFetch({ accessToken: { token: 'a'.repeat(40) }, refreshToken: { token: 'new-refresh' } });

    const result = await exchangeRefreshToken('old-refresh-token', fn);

    expect(result).toEqual({ accessToken: 'a'.repeat(40), refreshToken: 'new-refresh' });
  });

  test('throws when the response has no accessToken', async () => {
    const { fn } = stubFetch({ error: 'invalid_grant', errorKey: 'refreshTokenExpired' });

    await expect(exchangeRefreshToken('old-refresh-token', fn)).rejects.toThrow(/refreshTokenExpired/);
  });

  test('does not write any files', async () => {
    const { fn } = stubFetch({ accessToken: { token: 'a'.repeat(40) }, refreshToken: { token: 'new-refresh' } });
    const tempDir = mkdtempSync(join(tmpdir(), 'spond-exchange-refresh-'));

    await exchangeRefreshToken('old-refresh-token', fn);

    expect(readdirSync(tempDir)).toEqual([]);
    rmSync(tempDir, { recursive: true, force: true });
  });
});

describe('performTokenRefresh', () => {
  const tempPaths: string[] = [];

  function newTempTokenPaths(): { tokenPath: string; refreshTokenPath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'spond-token-refresh-'));
    tempPaths.push(dir);
    return { tokenPath: join(dir, 'token'), refreshTokenPath: join(dir, 'refresh-token') };
  }

  afterEach(() => {
    tempPaths.forEach(p => rmSync(p, { recursive: true, force: true }));
    tempPaths.length = 0;
  });

  function stubFetch(responseBody: unknown, ok = true) {
    const captured: { url: string; options: any }[] = [];
    const fn = (async (url: string, options: any) => {
      captured.push({ url, options });
      return {
        ok,
        status: ok ? 200 : 401,
        json: async () => responseBody
      };
    }) as unknown as typeof import('node-fetch').default;
    return { captured, fn };
  }

  test('posts the refresh token to the refresh endpoint', async () => {
    const { captured, fn } = stubFetch({ accessToken: { token: 'a'.repeat(40) }, refreshToken: { token: 'new-refresh' } });
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();

    await performTokenRefresh('old-refresh-token', tokenPath, refreshTokenPath, fn);

    expect(captured[0].url).toBe('https://api.spond.com/core/v1/auth2/login/refresh');
    expect(JSON.parse(captured[0].options.body)).toEqual({ value: 'old-refresh-token' });
  });

  test('saves the new access token to the token file', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token }, refreshToken: { token: 'new-refresh' } });
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();

    await performTokenRefresh('old-refresh-token', tokenPath, refreshTokenPath, fn);

    expect(readFileSync(tokenPath, 'utf-8')).toBe(token);
  });

  test('saves the new refresh token to the refresh token file', async () => {
    const { fn } = stubFetch({ accessToken: { token: 'a'.repeat(40) }, refreshToken: { token: 'new-refresh-token' } });
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();

    await performTokenRefresh('old-refresh-token', tokenPath, refreshTokenPath, fn);

    expect(readFileSync(refreshTokenPath, 'utf-8')).toBe('new-refresh-token');
  });

  test('returns the new access token', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token }, refreshToken: { token: 'new-refresh' } });
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();

    const result = await performTokenRefresh('old-refresh-token', tokenPath, refreshTokenPath, fn);

    expect(result).toBe(token);
  });

  test('throws and does not write files when the response has no accessToken', async () => {
    const { fn } = stubFetch({ error: 'invalid_grant', errorKey: 'refreshTokenExpired' });
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();

    await expect(performTokenRefresh('old-refresh-token', tokenPath, refreshTokenPath, fn)).rejects.toThrow(/refreshTokenExpired/);
    expect(existsSync(tokenPath)).toBe(false);
    expect(existsSync(refreshTokenPath)).toBe(false);
  });
});

describe('refreshTokenFileIfExpiring', () => {
  const tempPaths: string[] = [];

  function makeToken(payload: Record<string, unknown>): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64');
    const jwt = `${header}.${body}.signature`;
    return Buffer.from(jwt).toString('base64');
  }

  function newTempTokenPaths(): { tokenPath: string; refreshTokenPath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'spond-refresh-if-expiring-'));
    tempPaths.push(dir);
    return { tokenPath: join(dir, 'token'), refreshTokenPath: join(dir, 'refresh-token') };
  }

  afterEach(() => {
    tempPaths.forEach(p => rmSync(p, { recursive: true, force: true }));
    tempPaths.length = 0;
  });

  function stubFetch(responseBody: unknown, ok = true) {
    const captured: { url: string; options: any }[] = [];
    const fn = (async (url: string, options: any) => {
      captured.push({ url, options });
      return {
        ok,
        status: ok ? 200 : 401,
        json: async () => responseBody
      };
    }) as unknown as typeof import('node-fetch').default;
    return { captured, fn };
  }

  test('does nothing when no refresh-token file exists', async () => {
    const { captured, fn } = stubFetch({});
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();
    const expiredToken = makeToken({ exp: 1 });
    writeFileSync(tokenPath, expiredToken);

    await refreshTokenFileIfExpiring(tokenPath, refreshTokenPath, fn, 30 * 60 * 1000, new Date());

    expect(captured.length).toBe(0);
    expect(readFileSync(tokenPath, 'utf-8')).toBe(expiredToken);
  });

  test('does nothing when the token is not expiring soon', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const freshToken = makeToken({ exp: (now.getTime() + 24 * 60 * 60 * 1000) / 1000 });
    const { captured, fn } = stubFetch({});
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();
    writeFileSync(tokenPath, freshToken);
    writeFileSync(refreshTokenPath, 'a-refresh-token');

    await refreshTokenFileIfExpiring(tokenPath, refreshTokenPath, fn, 30 * 60 * 1000, now);

    expect(captured.length).toBe(0);
    expect(readFileSync(tokenPath, 'utf-8')).toBe(freshToken);
  });

  test('refreshes and saves the new token when it is expiring soon', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const expiringToken = makeToken({ exp: (now.getTime() + 60_000) / 1000 });
    const newToken = 'b'.repeat(40);
    const { captured, fn } = stubFetch({ accessToken: { token: newToken }, refreshToken: { token: 'new-refresh' } });
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();
    writeFileSync(tokenPath, expiringToken);
    writeFileSync(refreshTokenPath, 'a-refresh-token');

    await refreshTokenFileIfExpiring(tokenPath, refreshTokenPath, fn, 30 * 60 * 1000, now);

    expect(captured.length).toBe(1);
    expect(JSON.parse(captured[0].options.body)).toEqual({ value: 'a-refresh-token' });
    expect(readFileSync(tokenPath, 'utf-8')).toBe(newToken);
    expect(readFileSync(refreshTokenPath, 'utf-8')).toBe('new-refresh');
  });

  test('leaves the old token in place if the refresh call fails', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const expiringToken = makeToken({ exp: (now.getTime() + 60_000) / 1000 });
    const { fn } = stubFetch({ error: 'invalid_grant', errorKey: 'refreshTokenExpired' }, false);
    const { tokenPath, refreshTokenPath } = newTempTokenPaths();
    writeFileSync(tokenPath, expiringToken);
    writeFileSync(refreshTokenPath, 'a-refresh-token');

    await expect(refreshTokenFileIfExpiring(tokenPath, refreshTokenPath, fn, 30 * 60 * 1000, now)).resolves.toBeUndefined();

    expect(readFileSync(tokenPath, 'utf-8')).toBe(expiringToken);
    expect(readFileSync(refreshTokenPath, 'utf-8')).toBe('a-refresh-token');
  });
});
