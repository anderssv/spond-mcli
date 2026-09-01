import type nodeFetch from 'node-fetch';
import { hashToken } from './workspace-manager.js';
import { isTokenExpiringSoon } from './domain-logic.js';
import { exchangeRefreshToken, RefreshedTokens } from './login.js';

const DEFAULT_BUFFER_MS = 30 * 60 * 1000;

export class AccessTokenCache {
  private cache = new Map<string, string>();

  constructor(
    private readonly exchange: (refreshToken: string, fetchFn?: typeof nodeFetch) => Promise<RefreshedTokens> = exchangeRefreshToken,
    private readonly bufferMs: number = DEFAULT_BUFFER_MS
  ) {}

  async getAccessToken(refreshToken: string, fetchFn?: typeof nodeFetch, now: Date = new Date()): Promise<string> {
    const key = hashToken(refreshToken);
    const cached = this.cache.get(key);
    if (cached && !isTokenExpiringSoon(cached, this.bufferMs, now)) {
      return cached;
    }

    const { accessToken } = await this.exchange(refreshToken, fetchFn);
    this.cache.set(key, accessToken);
    return accessToken;
  }
}
