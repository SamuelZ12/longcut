import { afterEach, expect, it, vi } from 'vitest';
import { loadLocalEnv } from '../scripts/lib/env';

const read = vi.hoisted(() => vi.fn());
vi.mock('node:fs', () => ({ readFileSync: read }));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it('preserves empty shell overrides and parses quoted command settings', () => {
  vi.stubEnv('LONGCUT_TEST_OVERRIDE', '');
  vi.stubEnv('LONGCUT_TEST_FILE', undefined);
  read.mockReturnValueOnce('LONGCUT_TEST_OVERRIDE=unexpected\nLONGCUT_TEST_FILE="a=b#c" # comment');
  loadLocalEnv();
  expect(process.env.LONGCUT_TEST_OVERRIDE).toBe('');
  expect(process.env.LONGCUT_TEST_FILE).toBe('a=b#c');
});

it('only ignores an absent file when the file is optional', () => {
  read.mockImplementationOnce(() => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
  expect(() => loadLocalEnv(false)).not.toThrow();
  read.mockImplementationOnce(() => { throw Object.assign(new Error('access denied'), { code: 'EACCES' }); });
  expect(() => loadLocalEnv(false)).toThrow('access denied');
});
