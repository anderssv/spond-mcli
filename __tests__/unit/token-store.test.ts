import { describe, test, expect, afterEach } from '@jest/globals';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { readStoredTokens, writeStoredTokens, tokensFile, setConfigDir, getConfigDir, resetConfigDir } from '../../src/token-config.js';

describe('tokens.json store', () => {
  const dirs: string[] = [];
  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'spond-token-store-'));
    dirs.push(dir);
    return dir;
  }
  afterEach(() => {
    dirs.forEach(d => rmSync(d, { recursive: true, force: true }));
    dirs.length = 0;
    resetConfigDir();
  });

  test('returns null when nothing is stored', () => {
    expect(readStoredTokens(join(tempDir(), 'tokens.json'))).toBeNull();
  });

  test('writes token and refresh token to one file, mode 600', () => {
    const file = join(tempDir(), 'tokens.json');

    writeStoredTokens({ token: 'a'.repeat(40), refreshToken: 'r'.repeat(40) }, file);

    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({ token: 'a'.repeat(40), refreshToken: 'r'.repeat(40) });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readStoredTokens(file)).toEqual({ token: 'a'.repeat(40), refreshToken: 'r'.repeat(40) });
  });

  test('creates the directory when missing', () => {
    const file = join(tempDir(), 'nested', 'deeper', 'tokens.json');

    writeStoredTokens({ token: 'a'.repeat(40) }, file);

    expect(existsSync(file)).toBe(true);
  });

  test('migrates legacy token + refresh-token files into tokens.json and removes them', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'token'), 'legacy-access-token-abcdefghij\n');
    writeFileSync(join(dir, 'refresh-token'), 'legacy-refresh-token-abcdefgh\n');

    const stored = readStoredTokens(join(dir, 'tokens.json'));

    expect(stored).toEqual({ token: 'legacy-access-token-abcdefghij', refreshToken: 'legacy-refresh-token-abcdefgh' });
    expect(existsSync(join(dir, 'tokens.json'))).toBe(true);
    expect(existsSync(join(dir, 'token'))).toBe(false);
    expect(existsSync(join(dir, 'refresh-token'))).toBe(false);
  });

  test('migrates a legacy token file that has no refresh token next to it', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'token'), 'legacy-access-token-abcdefghij');

    expect(readStoredTokens(join(dir, 'tokens.json'))).toEqual({ token: 'legacy-access-token-abcdefghij' });
  });

  test('throws a clear error for a corrupt tokens.json', () => {
    const file = join(tempDir(), 'tokens.json');
    writeFileSync(file, '{not json');

    expect(() => readStoredTokens(file)).toThrow(/tokens.json/);
  });
});

describe('config dir', () => {
  afterEach(() => {
    resetConfigDir();
    delete process.env.SPOND_CONFIG_DIR;
  });

  test('defaults to ~/.config/spond', () => {
    expect(getConfigDir()).toMatch(/\.config[\\/]spond$/);
    expect(tokensFile()).toBe(join(getConfigDir(), 'tokens.json'));
  });

  test('setConfigDir redirects tokensFile', () => {
    setConfigDir('/tmp/spond-alt');

    expect(tokensFile()).toBe(join('/tmp/spond-alt', 'tokens.json'));
  });

  test('SPOND_CONFIG_DIR is honoured when no explicit dir is set', () => {
    process.env.SPOND_CONFIG_DIR = '/tmp/spond-env';
    resetConfigDir();

    expect(getConfigDir()).toBe('/tmp/spond-env');
  });
});
