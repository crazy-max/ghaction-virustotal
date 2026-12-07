import {expect, it, vi} from 'vitest';
import {join} from 'node:path';
import axios from 'axios';
import * as github from '@actions/github';

import * as ghrelease from '../src/ghrelease.js';

it.each([
  {eventName: 'release', releaseId: '', hasSuccess: true},
  {eventName: 'release', releaseId: '', hasSuccess: false},
  {eventName: 'workflow_run', releaseId: '42', hasSuccess: true},
  {eventName: 'release', releaseId: '42', hasSuccess: true}
])('scans release assets on $eventName with release_id="$releaseId" (success: $hasSuccess)', async ({eventName, releaseId, hasSuccess}) => {
  vi.resetModules();
  const release = {id: releaseId ? 42 : 7, body: null, tag_name: '123'} as ghrelease.Release;
  const assets = ['first.txt', 'second.txt'].map((name, id) => ({name, id, size: 7}));
  const repos = {
    getRelease: vi.fn().mockResolvedValue({data: release}),
    getReleaseByTag: vi.fn().mockResolvedValue({data: release}),
    listReleaseAssets: vi.fn(),
    updateRelease: vi.fn().mockResolvedValue({data: release})
  };
  const paginate = vi.fn().mockResolvedValue(assets);
  const setOutput = vi.fn();
  vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setOutput}));
  vi.doMock('@actions/github', () => ({...github, context: {...github.context, eventName, ref: 'refs/tags/123'}, getOctokit: () => ({rest: {repos}, paginate})}));
  vi.doMock('../src/ghrelease.js', async () => ({
    ...(await vi.importActual('../src/ghrelease.js')),
    downloadReleaseAsset: async () => join(__dirname, 'fixtures/data/foo/bar.txt')
  }));
  const client = axios.create();
  const duplicate = {isAxiosError: true, response: {status: 409, data: {error: {code: 'AlreadyExistsError'}}}};
  const post = vi.spyOn(client, 'post').mockRejectedValue(duplicate).mockRejectedValueOnce(duplicate);
  if (hasSuccess) {
    post.mockResolvedValueOnce({data: {data: {id: 'second-analysis'}}});
  }
  vi.spyOn(axios, 'create').mockReturnValue(client);
  try {
    vi.stubEnv('INPUT_RELEASE_ID', releaseId);
    vi.stubEnv('INPUT_FILES', '.txt$');
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', 'true');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'true');
    await import('../src/main.js');
    const report = 'https://www.virustotal.com/monitor/analyses/item:second-analysis';
    await vi.waitFor(() => expect(setOutput).toHaveBeenCalledWith('analysis', hasSuccess ? `second.txt=${report}` : ''));
    expect(post).toHaveBeenCalledTimes(2);
    expect(repos.getRelease.mock.calls).toEqual(releaseId ? [[{...github.context.repo, release_id: 42}]] : []);
    expect(repos.getReleaseByTag.mock.calls).toEqual(releaseId ? [] : [[{...github.context.repo, tag: '123'}]]);
    expect(paginate).toHaveBeenCalledWith(repos.listReleaseAssets, {...github.context.repo, release_id: release.id});
    expect(repos.updateRelease.mock.calls).toEqual(hasSuccess ? [[{...github.context.repo, release_id: release.id, body: release.body}]] : []);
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

it('fails without listing assets when the selected release is inaccessible', async () => {
  vi.resetModules();
  const setFailed = vi.fn();
  const getRelease = vi.fn().mockRejectedValue(new Error('Not Found'));
  const getReleaseByTag = vi.fn();
  const paginate = vi.fn();
  vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setFailed}));
  vi.doMock('@actions/github', () => ({
    ...github,
    context: {...github.context, eventName: 'release'},
    getOctokit: () => ({rest: {repos: {getRelease, getReleaseByTag}}, paginate})
  }));
  try {
    vi.stubEnv('INPUT_RELEASE_ID', '42');
    vi.stubEnv('INPUT_FILES', '.txt$');
    vi.stubEnv('INPUT_VT_MONITOR', 'false');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
    await import('../src/main.js');
    await vi.waitFor(() => expect(setFailed).toHaveBeenCalledWith('Cannot get release 42: Error: Not Found'));
    expect(getReleaseByTag).not.toHaveBeenCalled();
    expect(paginate).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock('@actions/github');
    vi.doUnmock('@actions/core');
    vi.unstubAllEnvs();
  }
});
