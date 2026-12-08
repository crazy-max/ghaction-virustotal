import {expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import {readFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import axios from 'axios';
import * as core from '@actions/core';

vi.mock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), warning: vi.fn()}));

it.each([false, true])('processes overlapping local matches once in input order (reuse_existing_report=%s)', async reuse => {
  vi.resetModules();
  const first = join('tests', 'fixtures', 'data', 'foo', 'bar.txt');
  const second = resolve('tests/fixtures/app/main.go');
  const patterns = ['tests/fixtures/data/**/*.txt', second, resolve('tests/fixtures/data/foo/*.txt'), 'tests/fixtures/app/*.go'];
  const client = axios.create();
  const lookup = vi.spyOn(client, 'get').mockResolvedValue({data: {data: {type: 'file'}}});
  const post = vi.spyOn(client, 'post').mockResolvedValue({data: {data: {id: 'scan'}}});
  vi.spyOn(axios, 'create').mockReturnValue(client);
  const setOutput = vi.spyOn(core, 'setOutput').mockImplementation(() => {});
  try {
    vi.stubEnv('INPUT_FILES', patterns.map(pattern => pattern.replaceAll('\\', '/')).join('\n'));
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_REUSE_EXISTING_REPORT', String(reuse));
    vi.stubEnv('INPUT_VT_MONITOR', 'false');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
    await import('../src/main.js');
    const reports = [first, second].map(file => {
      const report = reuse ? `file/${createHash('sha256').update(readFileSync(file)).digest('hex')}` : 'file-analysis/scan';
      return `${file}=https://www.virustotal.com/gui/${report}/detection`;
    });
    await vi.waitFor(() => expect(setOutput).toHaveBeenCalledWith('analysis', reports.join(',')));
    expect(lookup).toHaveBeenCalledTimes(reuse ? 2 : 0);
    expect(post).toHaveBeenCalledTimes(reuse ? 0 : 2);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

it.runIf(process.platform === 'win32')('scans local files matched by a Windows backslash glob', async () => {
  vi.resetModules();
  const client = axios.create();
  vi.spyOn(client, 'post').mockResolvedValue({data: {data: {id: 'windows-analysis'}}});
  vi.spyOn(axios, 'create').mockReturnValue(client);
  const setOutput = vi.spyOn(core, 'setOutput').mockImplementation(() => {});
  try {
    vi.stubEnv('INPUT_FILES', String.raw`tests\fixtures\data\foo\*.txt`);
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', 'false');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
    await import('../src/main.js');
    await vi.waitFor(() => expect(setOutput).toHaveBeenCalledWith('analysis', String.raw`tests\fixtures\data\foo\bar.txt=https://www.virustotal.com/gui/file-analysis/windows-analysis/detection`));
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

it('continues when a file is already being submitted and outputs the next analysis link', async () => {
  vi.resetModules();
  const dir = mkdtempSync(join(tmpdir(), 'vt-output-'));
  const output = join(dir, 'output');
  const summary = join(dir, 'summary');
  const filename = 'build & release.zip';
  const client = axios.create();
  const post = vi
    .spyOn(client, 'post')
    .mockRejectedValueOnce({isAxiosError: true, response: {status: 409, data: {error: {code: 'AlreadySubmittedError', message: 'Already being submitted for scanning'}}}})
    .mockResolvedValueOnce({data: {data: {id: 'second-analysis'}}});
  vi.spyOn(axios, 'create').mockReturnValue(client);
  try {
    writeFileSync(output, '');
    writeFileSync(summary, '');
    writeFileSync(join(dir, filename), 'scan me');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    vi.stubEnv('GITHUB_OUTPUT', output);
    vi.stubEnv('INPUT_FILES', `tests/fixtures/data/**/*,${join(dir, filename).replaceAll('\\', '/')}`);
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', 'false');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
    await import('../src/main.js');
    const url = 'https://www.virustotal.com/gui/file-analysis/second-analysis/detection';
    await vi.waitFor(() => expect(readFileSync(summary, 'utf8')).toContain(`href="${url}"`));
    const report = readFileSync(summary, 'utf8');
    expect(report).toContain('<h2>🛡 <a href="https://github.com/crazy-max/ghaction-virustotal">VirusTotal GitHub Action</a> analysis</h2>');
    expect(report).toContain('build &amp; release.zip</a>');
    const hash = createHash('sha256').update(readFileSync('tests/fixtures/data/foo/bar.txt')).digest('hex');
    const existing = `https://www.virustotal.com/gui/file/${hash}/detection`;
    expect(core.warning).toHaveBeenCalledWith(`Skipping upload of bar.txt: HTTP 409: AlreadySubmittedError: Already being submitted for scanning. File report: ${existing}`);
    expect(report).toContain(`href="${existing}"`);
    expect(readFileSync(output, 'utf8')).toContain(`${filename}=${url}`);
    expect(readFileSync(output, 'utf8')).toContain(`bar.txt=${existing}`);
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, {recursive: true, force: true});
  }
});
