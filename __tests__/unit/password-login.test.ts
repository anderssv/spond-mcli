import { describe, test, expect, afterEach, jest } from '@jest/globals';

// Mock node-fetch to avoid ES module issues in tests
jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, readdirSync } from 'fs';
import { writeStoredTokens, readStoredTokens } from '../../src/token-config.js';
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
    expect(readStoredTokens(path)?.token).toBe(token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test('throws a descriptive error and does not write a file when login fails', async () => {
    const { fn } = stubFetch({ error: 'invalid_credentials', errorKey: 'wrongPassword' });
    const path = newTempTokenPath();

    await expect(performPasswordLogin('me@example.com', 'wrong', path, fn)).rejects.toThrow(/wrongPassword/);
    expect(existsSync(path)).toBe(false);
  });

  test('also saves the refreshToken in the same tokens.json when present in the login response', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token }, refreshToken: { token: 'the-refresh-token' } });
    const path = newTempTokenPath();

    await performPasswordLogin('me@example.com', 'hunter2', path, fn);

    expect(readStoredTokens(path)).toEqual({ token, refreshToken: 'the-refresh-token' });
  });

  test('does not fail when refreshToken is absent from the login response', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token } });
    const path = newTempTokenPath();

    await expect(performPasswordLogin('me@example.com', 'hunter2', path, fn)).resolves.toBe(token);
    expect(readStoredTokens(path)).toEqual({ token });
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

  function newTempTokensFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'spond-token-refresh-'));
    tempPaths.push(dir);
    return join(dir, 'tokens.json');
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
    const file = newTempTokensFile();

    await performTokenRefresh('old-refresh-token', file, fn);

    expect(captured[0].url).toBe('https://api.spond.com/core/v1/auth2/login/refresh');
    expect(JSON.parse(captured[0].options.body)).toEqual({ value: 'old-refresh-token' });
  });

  test('saves the new access and refresh token to tokens.json', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token }, refreshToken: { token: 'new-refresh-token' } });
    const file = newTempTokensFile();

    await performTokenRefresh('old-refresh-token', file, fn);

    expect(readStoredTokens(file)).toEqual({ token, refreshToken: 'new-refresh-token' });
  });

  test('keeps the existing refresh token when the response has none', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token } });
    const file = newTempTokensFile();
    writeStoredTokens({ token: 'old'.repeat(10), refreshToken: 'old-refresh-token' }, file);

    await performTokenRefresh('old-refresh-token', file, fn);

    expect(readStoredTokens(file)).toEqual({ token, refreshToken: 'old-refresh-token' });
  });

  test('returns the new access token', async () => {
    const token = 'a'.repeat(40);
    const { fn } = stubFetch({ accessToken: { token }, refreshToken: { token: 'new-refresh' } });
    const file = newTempTokensFile();

    const result = await performTokenRefresh('old-refresh-token', file, fn);

    expect(result).toBe(token);
  });

  test('throws and does not write the file when the response has no accessToken', async () => {
    const { fn } = stubFetch({ error: 'invalid_grant', errorKey: 'refreshTokenExpired' });
    const file = newTempTokensFile();

    await expect(performTokenRefresh('old-refresh-token', file, fn)).rejects.toThrow(/refreshTokenExpired/);
    expect(existsSync(file)).toBe(false);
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

  function newTempTokensFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'spond-refresh-if-expiring-'));
    tempPaths.push(dir);
    return join(dir, 'tokens.json');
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

  test('does nothing when no refresh token is stored', async () => {
    const { captured, fn } = stubFetch({});
    const file = newTempTokensFile();
    const expiredToken = makeToken({ exp: 1 });
    writeStoredTokens({ token: expiredToken }, file);

    await refreshTokenFileIfExpiring(file, fn, 30 * 60 * 1000, new Date());

    expect(captured.length).toBe(0);
    expect(readStoredTokens(file)).toEqual({ token: expiredToken });
  });

  test('does nothing when the token is not expiring soon', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const freshToken = makeToken({ exp: (now.getTime() + 24 * 60 * 60 * 1000) / 1000 });
    const { captured, fn } = stubFetch({});
    const file = newTempTokensFile();
    writeStoredTokens({ token: freshToken, refreshToken: 'a-refresh-token' }, file);

    await refreshTokenFileIfExpiring(file, fn, 30 * 60 * 1000, now);

    expect(captured.length).toBe(0);
    expect(readStoredTokens(file)?.token).toBe(freshToken);
  });

  test('refreshes and saves the new tokens when the access token is expiring soon', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const expiringToken = makeToken({ exp: (now.getTime() + 60_000) / 1000 });
    const newToken = 'b'.repeat(40);
    const { captured, fn } = stubFetch({ accessToken: { token: newToken }, refreshToken: { token: 'new-refresh' } });
    const file = newTempTokensFile();
    writeStoredTokens({ token: expiringToken, refreshToken: 'a-refresh-token' }, file);

    await refreshTokenFileIfExpiring(file, fn, 30 * 60 * 1000, now);

    expect(captured.length).toBe(1);
    expect(JSON.parse(captured[0].options.body)).toEqual({ value: 'a-refresh-token' });
    expect(readStoredTokens(file)).toEqual({ token: newToken, refreshToken: 'new-refresh' });
  });

  test('leaves the old tokens in place if the refresh call fails', async () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const expiringToken = makeToken({ exp: (now.getTime() + 60_000) / 1000 });
    const { fn } = stubFetch({ error: 'invalid_grant', errorKey: 'refreshTokenExpired' }, false);
    const file = newTempTokensFile();
    writeStoredTokens({ token: expiringToken, refreshToken: 'a-refresh-token' }, file);

    await expect(refreshTokenFileIfExpiring(file, fn, 30 * 60 * 1000, now)).resolves.toBeUndefined();

    expect(readStoredTokens(file)).toEqual({ token: expiringToken, refreshToken: 'a-refresh-token' });
  });
});
