import {expect, it, vi} from 'vitest';
import {join} from 'node:path';
import axios from 'axios';
import * as github from '@actions/github';

import * as ghrelease from '../src/ghrelease.js';

it.each([true, false])('updates the release only when an upload succeeds (success: %s)', async hasSuccess => {
  vi.resetModules();
  const release = {body: null, tag_name: 'v1'} as ghrelease.Release;
  const assets = ['first.txt', 'second.txt'].map((name, id) => ({name, id, size: 7}));
  const updateReleaseBody = vi.fn();
  const setOutput = vi.fn();
  vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setOutput}));
  vi.doMock('@actions/github', () => ({...github, context: {...github.context, eventName: 'release'}}));
  vi.doMock('../src/ghrelease.js', () => ({
    getRelease: async () => release,
    getReleaseAssets: async () => assets,
    downloadReleaseAsset: async () => join(__dirname, 'fixtures/data/foo/bar.txt'),
    updateReleaseBody
  }));
  const client = axios.create();
  const duplicate = {isAxiosError: true, response: {status: 409, data: {error: {code: 'AlreadyExistsError'}}}};
  const post = vi.spyOn(client, 'post').mockRejectedValue(duplicate).mockRejectedValueOnce(duplicate);
  if (hasSuccess) {
    post.mockResolvedValueOnce({data: {data: {id: 'second-analysis'}}});
  }
  vi.spyOn(axios, 'create').mockReturnValue(client);
  try {
    vi.stubEnv('INPUT_FILES', '.txt$');
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', 'true');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'true');
    await import('../src/main.js');
    const report = 'https://www.virustotal.com/monitor/analyses/item:second-analysis';
    await vi.waitFor(() => expect(setOutput).toHaveBeenCalledWith('analysis', hasSuccess ? `second.txt=${report}` : ''));
    expect(post).toHaveBeenCalledTimes(2);
    expect(updateReleaseBody).toHaveBeenCalledTimes(hasSuccess ? 1 : 0);
    const heading = '\n\n🛡 [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal) analysis:';
    expect(release.body).toBe(hasSuccess ? `${heading}\n  * [\`second.txt\`](${report})` : null);
  } finally {
    vi.doUnmock('@actions/github');
    vi.doUnmock('@actions/core');
    vi.doUnmock('../src/ghrelease.js');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});
