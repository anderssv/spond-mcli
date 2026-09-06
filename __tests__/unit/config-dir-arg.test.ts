import { describe, test, expect } from '@jest/globals';
import { extractConfigDir } from '../../src/cli-args.js';

describe('extractConfigDir', () => {
  test('returns argv unchanged and no dir when the flag is absent', () => {
    expect(extractConfigDir(['upcoming', '--max', '3'])).toEqual({ argv: ['upcoming', '--max', '3'], configDir: undefined });
  });

  test('strips --config-dir <dir> anywhere in argv', () => {
    expect(extractConfigDir(['--config-dir', '/tmp/x', 'upcoming'])).toEqual({ argv: ['upcoming'], configDir: '/tmp/x' });
    expect(extractConfigDir(['upcoming', '--config-dir', '/tmp/x'])).toEqual({ argv: ['upcoming'], configDir: '/tmp/x' });
  });

  test('accepts --config-dir=<dir>', () => {
    expect(extractConfigDir(['--config-dir=/tmp/y', 'groups'])).toEqual({ argv: ['groups'], configDir: '/tmp/y' });
  });

  test('throws when the flag has no value', () => {
    expect(() => extractConfigDir(['upcoming', '--config-dir'])).toThrow(/--config-dir/);
  });
});
