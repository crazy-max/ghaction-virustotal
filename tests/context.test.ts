import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

import * as context from '../src/context.js';

beforeEach(() => {
  vi.stubEnv('INPUT_RELEASE_ID', '');
  vi.stubEnv('INPUT_REQUEST_RATE', '');
  vi.stubEnv('INPUT_VT_MONITOR', 'false');
  vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
});

afterEach(() => vi.unstubAllEnvs());

it.each(['0', '-1', '123abc', '1.5', '9007199254740993'])('rejects invalid release_id %s', async value => {
  vi.stubEnv('INPUT_RELEASE_ID', value);
  await expect(context.getInputs()).rejects.toThrow("'release_id' input must be a positive integer");
});

it.each(['0.5', 'four', '-1', '4rpm', '9007199254740993'])('rejects invalid request_rate %s', async value => {
  vi.stubEnv('INPUT_REQUEST_RATE', value);
  await expect(context.getInputs()).rejects.toThrow("'request_rate' input must be a non-negative integer");
});

it.each([
  ['', 0],
  ['0', 0],
  ['4', 4]
] as const)('reads request_rate "%s" as %i', async (value, expected) => {
  vi.stubEnv('INPUT_REQUEST_RATE', value);
  expect((await context.getInputs()).requestRate).toBe(expected);
});

describe('tmpDir', () => {
  it('returns the same directory and normalizes path separators', () => {
    const first = context.tmpDir();
    const second = context.tmpDir();
    const nativePath = first.split(path.posix.sep).join(path.sep);
    expect(first).toBe(second);
    expect(first).not.toContain('\\');
    expect(fs.existsSync(nativePath)).toBeTruthy();
  });
});

it('reads file patterns separated by newlines or commas', async () => {
  vi.stubEnv('INPUT_FILES', 'foo, bar\r\n\nbaz, ,');
  expect((await context.getInputs()).files).toEqual(['foo', 'bar', 'baz']);
});
