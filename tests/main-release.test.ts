import {expect, it, vi} from 'vitest';
import {join} from 'node:path';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import axios from 'axios';
import * as github from '@actions/github';

import * as ghrelease from '../src/ghrelease.js';

it.each([
  {eventName: 'release', releaseId: '', hasSuccess: true},
  {eventName: 'release', releaseId: '', hasSuccess: false},
  {eventName: 'workflow_run', releaseId: '42', hasSuccess: true},
  {eventName: 'release', releaseId: '42', hasSuccess: true},
  {eventName: 'release', releaseId: '', hasSuccess: false, monitor: false}
])('scans release assets on $eventName with release_id="$releaseId" (success: $hasSuccess)', async ({eventName, releaseId, hasSuccess, monitor = true}) => {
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
  const addHeading = vi.fn();
  vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setOutput, summary: {addHeading}}));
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
    vi.stubEnv('INPUT_SUMMARY', 'false');
    vi.stubEnv('GITHUB_STEP_SUMMARY', 'summary.md');
    vi.stubEnv('INPUT_FILES', '.txt$');
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', String(monitor));
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'true');
    await import('../src/main.js');
    const monitorReport = 'https://www.virustotal.com/monitor/analyses/item:second-analysis';
    const fileReport = 'https://www.virustotal.com/gui/file/cdf614b868c95c1367f3407bc43f9d74f10dfc0a96b2117808eb68569d6bb568/detection';
    let reports = assets.map(asset => [asset.name, fileReport]);
    if (monitor) {
      reports = hasSuccess ? [['second.txt', monitorReport]] : [];
    }
    await vi.waitFor(() => expect(setOutput).toHaveBeenCalledWith('analysis', reports.map(([name, url]) => `${name}=${url}`).join(',')));
    expect(post).toHaveBeenCalledTimes(2);
    expect(addHeading).not.toHaveBeenCalled();
    expect(repos.getRelease.mock.calls).toEqual(releaseId ? [[{...github.context.repo, release_id: 42}]] : []);
    expect(repos.getReleaseByTag.mock.calls).toEqual(releaseId ? [] : [[{...github.context.repo, tag: '123'}]]);
    expect(paginate).toHaveBeenCalledWith(repos.listReleaseAssets, {...github.context.repo, release_id: release.id});
    expect(repos.updateRelease.mock.calls).toEqual(reports.length ? [[{...github.context.repo, release_id: release.id, body: release.body}]] : []);
    const heading = '\n\n🛡 [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal) analysis:';
    expect(release.body).toBe(reports.length ? heading + reports.map(([name, url]) => `\n  * [\`${name}\`](${url})`).join('') : null);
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

it('keeps successful release uploads in the job summary when a later upload fails', async () => {
  vi.resetModules();
  const dir = mkdtempSync(join(tmpdir(), 'vt-summary-'));
  const summary = join(dir, 'summary');
  const setFailed = vi.fn();
  const updateReleaseBody = vi.fn();
  vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setFailed}));
  vi.doMock('@actions/github', () => ({...github, context: {...github.context, eventName: 'release'}}));
  vi.doMock('../src/ghrelease.js', () => ({
    getRelease: async () => ({tag_name: 'v1'}),
    getReleaseAssets: async () => [{name: 'first<&"\n.zip'}, {name: 'second.zip'}],
    downloadReleaseAsset: async () => join(__dirname, 'fixtures/data/foo/bar.txt'),
    updateReleaseBody
  }));
  const client = axios.create();
  vi.spyOn(client, 'post')
    .mockResolvedValueOnce({data: {data: {id: 'first'}}})
    .mockRejectedValueOnce(new Error('upload failed'));
  vi.spyOn(axios, 'create').mockReturnValue(client);
  try {
    writeFileSync(summary, '');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    vi.stubEnv('INPUT_FILES', '\\.zip$');
    vi.stubEnv('INPUT_GITHUB_TOKEN', 'test');
    vi.stubEnv('INPUT_VT_MONITOR', 'true');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'true');
    await import('../src/main.js');
    await vi.waitFor(() => expect(readFileSync(summary, 'utf8')).toContain('href="https://www.virustotal.com/monitor/analyses/item:first">first&lt;&amp;&quot; .zip</a>'));
    expect(readFileSync(summary, 'utf8')).not.toContain('second.zip');
    expect(updateReleaseBody).not.toHaveBeenCalled();
    expect(setFailed).toHaveBeenCalledWith(expect.stringContaining('upload failed'));
  } finally {
    vi.doUnmock('@actions/github');
    vi.doUnmock('@actions/core');
    vi.doUnmock('../src/ghrelease.js');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, {recursive: true, force: true});
  }
});
