import {expect, it, vi} from 'vitest';
import {readFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import axios from 'axios';

it('continues after an existing file and outputs the next analysis link', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vt-output-'));
  const output = join(dir, 'output');
  const summary = join(dir, 'summary');
  const filename = 'build & release.zip';
  const client = axios.create();
  const post = vi
    .spyOn(client, 'post')
    .mockRejectedValueOnce({isAxiosError: true, response: {status: 409, data: {error: {code: 'AlreadyExistsError'}}}})
    .mockResolvedValueOnce({data: {data: {id: 'second-analysis'}}});
  vi.spyOn(axios, 'create').mockReturnValue(client);
  try {
    writeFileSync(output, '');
    writeFileSync(summary, '');
    writeFileSync(join(dir, filename), 'scan me');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    vi.stubEnv('GITHUB_OUTPUT', output);
    vi.stubEnv('INPUT_FILES', `src/context.ts,${join(dir, filename).replaceAll('\\', '/')}`);
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', 'false');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
    await import('../src/main.js');
    const url = 'https://www.virustotal.com/gui/file-analysis/second-analysis/detection';
    await vi.waitFor(() => expect(readFileSync(summary, 'utf8')).toContain(`href="${url}"`));
    const report = readFileSync(summary, 'utf8');
    expect(report).toContain('<h2>🛡 <a href="https://github.com/crazy-max/ghaction-virustotal">VirusTotal GitHub Action</a> analysis</h2>');
    expect(report).toContain('build &amp; release.zip</a>');
    expect(report).not.toContain('context.ts');
    expect(readFileSync(output, 'utf8')).toContain(`${filename}=${url}`);
    expect(readFileSync(output, 'utf8')).not.toContain('context.ts');
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, {recursive: true, force: true});
  }
});
