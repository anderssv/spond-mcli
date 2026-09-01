import { chromium } from 'playwright';
import nodeFetch from 'node-fetch';
import { writeFileSync, mkdirSync, chmodSync, existsSync, readFileSync } from 'fs';
import { dirname } from 'path';
import { DEFAULT_TOKEN_FILE, DEFAULT_REFRESH_TOKEN_FILE, findValidTokenFromEnv, validateSpondToken } from './token-config.js';
import { extractAccessToken, extractRefreshToken, isTokenExpiringSoon } from './domain-logic.js';

export const DEFAULT_REFRESH_BUFFER_MS = 30 * 60 * 1000;

export function extractTokenFromLocalStorage(rawValue: string | null): string | null {
  if (!rawValue) return null;
  return rawValue;
}

const SPOND_CLIENT_URL = 'https://spond.com/client';
const LOGIN_URL = 'https://api.spond.com/core/v1/auth2/login';
const REFRESH_URL = 'https://api.spond.com/core/v1/auth2/login/refresh';
const POLL_INTERVAL_MS = 1000;
const LOGIN_TIMEOUT_MS = 120_000;

function saveToken(token: string, tokenFilePath: string): void {
  mkdirSync(dirname(tokenFilePath), { recursive: true });
  writeFileSync(tokenFilePath, token, { encoding: 'utf-8', mode: 0o600 });
  chmodSync(tokenFilePath, 0o600);
}

function saveAuthResult(authResult: Record<string, unknown>, tokenFilePath: string, refreshTokenFilePath: string): string {
  const token = extractAccessToken(authResult);
  const refreshToken = extractRefreshToken(authResult);

  saveToken(token, tokenFilePath);
  if (refreshToken) {
    saveToken(refreshToken, refreshTokenFilePath);
  }
  console.error(`Token saved to ${tokenFilePath}`);
  return token;
}

export async function performPasswordLogin(
  email: string,
  password: string,
  tokenFilePath: string = DEFAULT_TOKEN_FILE,
  fetchFn: typeof nodeFetch = nodeFetch,
  refreshTokenFilePath: string = DEFAULT_REFRESH_TOKEN_FILE
): Promise<string> {
  const response = await fetchFn(LOGIN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password })
  });

  const loginResult = await response.json() as Record<string, unknown>;
  return saveAuthResult(loginResult, tokenFilePath, refreshTokenFilePath);
}

async function fetchRefreshResult(refreshToken: string, fetchFn: typeof nodeFetch): Promise<Record<string, unknown>> {
  const response = await fetchFn(REFRESH_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: refreshToken })
  });

  return await response.json() as Record<string, unknown>;
}

export async function performTokenRefresh(
  refreshToken: string,
  tokenFilePath: string = DEFAULT_TOKEN_FILE,
  refreshTokenFilePath: string = DEFAULT_REFRESH_TOKEN_FILE,
  fetchFn: typeof nodeFetch = nodeFetch
): Promise<string> {
  const refreshResult = await fetchRefreshResult(refreshToken, fetchFn);
  return saveAuthResult(refreshResult, tokenFilePath, refreshTokenFilePath);
}

export interface RefreshedTokens {
  accessToken: string;
  refreshToken?: string;
}

export async function exchangeRefreshToken(
  refreshToken: string,
  fetchFn: typeof nodeFetch = nodeFetch
): Promise<RefreshedTokens> {
  const refreshResult = await fetchRefreshResult(refreshToken, fetchFn);
  return {
    accessToken: extractAccessToken(refreshResult),
    refreshToken: extractRefreshToken(refreshResult)
  };
}

export async function performBrowserLogin(
  tokenFilePath: string = DEFAULT_TOKEN_FILE,
  refreshTokenFilePath: string = DEFAULT_REFRESH_TOKEN_FILE
): Promise<string> {
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(SPOND_CLIENT_URL);
    console.error('Browser opened at ' + SPOND_CLIENT_URL);
    console.error('Waiting for login... (timeout: 2 minutes)');

    const token = await pollForToken(page);

    const validation = validateSpondToken(token);
    if (!validation.isValid) {
      throw new Error(`Extracted token is invalid: ${validation.error}`);
    }

    saveToken(token, tokenFilePath);
    const refreshToken = await readRefreshTokenFromPage(page);
    if (refreshToken) {
      saveToken(refreshToken, refreshTokenFilePath);
    }
    console.error(`Token saved to ${tokenFilePath}`);
    return token;
  } finally {
    await browser.close();
  }
}

export async function refreshTokenFileIfExpiring(
  tokenFilePath: string = DEFAULT_TOKEN_FILE,
  refreshTokenFilePath: string = DEFAULT_REFRESH_TOKEN_FILE,
  fetchFn: typeof nodeFetch = nodeFetch,
  bufferMs: number = DEFAULT_REFRESH_BUFFER_MS,
  now: Date = new Date()
): Promise<void> {
  if (!existsSync(tokenFilePath) || !existsSync(refreshTokenFilePath)) {
    return;
  }

  const token = readFileSync(tokenFilePath, 'utf-8').trim();
  if (!isTokenExpiringSoon(token, bufferMs, now)) {
    return;
  }

  const refreshToken = readFileSync(refreshTokenFilePath, 'utf-8').trim();
  try {
    await performTokenRefresh(refreshToken, tokenFilePath, refreshTokenFilePath, fetchFn);
  } catch {
    // Best-effort: if the refresh token itself is invalid/expired, leave the
    // stale access token in place — the next real API call will surface a
    // clear expired-token error instead of failing silently here.
  }
}

export async function ensureTokenFileFresh(): Promise<void> {
  if (!findValidTokenFromEnv().isValid) {
    await refreshTokenFileIfExpiring();
  }
}

interface PollablePage {
  evaluate(fn: () => string | null): Promise<string | null>;
}

export async function readRefreshTokenFromPage(page: PollablePage): Promise<string | null> {
  try {
    return await page.evaluate(() => window.localStorage.getItem('refreshToken'));
  } catch {
    return null;
  }
}

export async function pollForToken(
  page: PollablePage,
  pollIntervalMs: number = POLL_INTERVAL_MS,
  timeoutMs: number = LOGIN_TIMEOUT_MS
): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    let rawToken: string | null = null;
    try {
      rawToken = await page.evaluate(() => window.localStorage.getItem('token'));
    } catch {
      // The SPA can navigate mid-poll, destroying the execution context.
      // Treat that as "no token yet" and keep polling rather than aborting login.
    }

    const extracted = extractTokenFromLocalStorage(rawToken);
    if (extracted) return extracted;

    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error('Login timed out — no token found after 2 minutes');
}
