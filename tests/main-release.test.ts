import {afterAll, describe, expect, it, vi} from 'vitest';
import {dirname, join} from 'node:path';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
  const editedNotes = monitor ? 'Notes edited while scanning.' : null;
  const getRelease = vi.fn().mockResolvedValue({data: {...release, body: editedNotes}});
  if (releaseId) {
    getRelease.mockResolvedValueOnce({data: release});
  }
  const repos = {
    getRelease,
    getReleaseByTag: vi.fn().mockResolvedValue({data: release}),
    listReleaseAssets: vi.fn(),
    getReleaseAsset: vi.fn(async () => ({data: new Response('scan me').body})),
    updateRelease: vi.fn().mockResolvedValue({data: release})
  };
  const paginate = vi.fn().mockResolvedValue(assets);
  const setOutput = vi.fn();
  const addHeading = vi.fn();
  vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setOutput, summary: {addHeading}}));
  vi.doMock('@actions/github', () => ({...github, context: {...github.context, eventName, ref: 'refs/tags/123'}, getOctokit: () => ({rest: {repos}, paginate})}));
  const downloaded: string[] = [];
  vi.doMock('../src/ghrelease.js', async () => {
    const actual = await vi.importActual<typeof ghrelease>('../src/ghrelease.js');
    return {
      ...actual,
      downloadReleaseAsset: async (...args: Parameters<typeof actual.downloadReleaseAsset>) => {
        const filepath = await actual.downloadReleaseAsset(...args);
        downloaded.push(filepath);
        return filepath;
      }
    };
  });
  const client = axios.create();
  const lookup = vi
    .spyOn(client, 'get')
    .mockResolvedValueOnce({data: {data: {type: 'file'}}})
    .mockRejectedValue({isAxiosError: true, response: {status: 404}});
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
    vi.stubEnv('INPUT_REUSE_EXISTING_REPORT', 'true');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'true');
    await import('../src/main.js');
    const monitorReport = 'https://www.virustotal.com/monitor/analyses/item:second-analysis';
    const fileReport = 'https://www.virustotal.com/gui/file/cdf614b868c95c1367f3407bc43f9d74f10dfc0a96b2117808eb68569d6bb568/detection';
    let reports = assets.map(asset => [asset.name, fileReport]);
    if (monitor) {
      reports = hasSuccess ? [['second.txt', monitorReport]] : [];
    }
    await vi.waitFor(() => expect(setOutput).toHaveBeenCalledWith('analysis', reports.map(([name, url]) => `${name}=${url}`).join(',')));
    expect(lookup).toHaveBeenCalledTimes(monitor ? 0 : 2);
    expect(post).toHaveBeenCalledTimes(monitor ? 2 : 1);
    expect(downloaded).toHaveLength(2);
    expect(downloaded.every(filepath => !existsSync(dirname(filepath)))).toBe(true);
    expect(repos.getReleaseAsset).toHaveBeenCalledWith(expect.objectContaining({request: expect.objectContaining({parseSuccessResponseBody: false})}));
    expect(addHeading).not.toHaveBeenCalled();
    const readsById = Number(Boolean(releaseId)) + Number(reports.length > 0);
    expect(getRelease.mock.calls).toEqual(Array(readsById).fill([{...github.context.repo, release_id: release.id}]));
    expect(repos.getReleaseByTag.mock.calls).toEqual(releaseId ? [] : [[{...github.context.repo, tag: '123'}]]);
    expect(paginate).toHaveBeenCalledWith(repos.listReleaseAssets, {...github.context.repo, release_id: release.id});
    const refreshes = getRelease.mock.invocationCallOrder.filter(order => order > post.mock.invocationCallOrder.at(-1));
    expect(refreshes).toHaveLength(reports.length ? 1 : 0);
    const marker = `ghaction-virustotal:${monitor ? 'monitor' : 'files'}`;
    const heading = '🛡 [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal) analysis:';
    const links = reports.map(([name, url]) => `  * [\`${name}\`](${url})`);
    const body = [...(editedNotes ? [editedNotes, ''] : []), `<!-- ${marker}:start -->`, heading, ...links, `<!-- ${marker}:end -->`].join('\n');
    expect(repos.updateRelease.mock.calls).toEqual(reports.length ? [[{...github.context.repo, release_id: release.id, body}]] : []);
  } finally {
    vi.doUnmock('@actions/github');
    vi.doUnmock('@actions/core');
    vi.doUnmock('../src/ghrelease.js');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

it('replaces only the selected scan section and skips an identical rerun', async () => {
  const octokit = github.getOctokit('test');
  const start = '<!-- ghaction-virustotal:files:start -->';
  const end = '<!-- ghaction-virustotal:files:end -->';
  const prefix = 'Release notes\r\n\r\n<!-- ghaction-virustotal:monitor:start -->\r\nMonitor report\r\n<!-- ghaction-virustotal:monitor:end -->\r\n';
  const suffix = '\r\nUser notes after the report.';
  const oldBody = prefix + [start, 'Old report', end].join('\r\n') + suffix;
  const body = prefix + [start, 'New report', end].join('\n') + suffix;
  const getRelease = vi.spyOn(octokit.rest.repos, 'getRelease');
  type Response = Awaited<ReturnType<typeof octokit.rest.repos.getRelease>>;
  const unchangedBody = oldBody.replace('Old report', 'New report');
  getRelease.mockResolvedValueOnce({data: {body: oldBody}} as Response).mockResolvedValueOnce({data: {body: unchangedBody}} as Response);
  const update = vi.spyOn(octokit.rest.repos, 'updateRelease').mockResolvedValue({} as Response);
  await ghrelease.updateReleaseBody(octokit, 42, 'files', 'New report');
  await ghrelease.updateReleaseBody(octokit, 42, 'files', 'New report');
  expect(update.mock.calls).toEqual([[{...github.context.repo, release_id: 42, body}]]);
});

it.each(['start', 'end', 'end start', 'start end start end'])('leaves release notes intact for malformed markers (%s)', async markers => {
  const octokit = github.getOctokit('test');
  const body = markers
    .split(' ')
    .map(marker => `<!-- ghaction-virustotal:files:${marker} -->\nHandwritten notes`)
    .join('\n');
  vi.spyOn(octokit.rest.repos, 'getRelease').mockResolvedValue({data: {body}} as Awaited<ReturnType<typeof octokit.rest.repos.getRelease>>);
  const update = vi.spyOn(octokit.rest.repos, 'updateRelease');
  await ghrelease.updateReleaseBody(octokit, 42, 'files', 'New report');
  expect(update).not.toHaveBeenCalled();
});

it.each([
  {key: '', files: '.txt$', error: 'Input required and not supplied: vt_api_key', lookups: 0},
  {key: 'test', files: '', error: 'Input required and not supplied: files', lookups: 0},
  {key: 'test', files: ', ,', error: "You must enter at least one path glob in the input 'files'", lookups: 0},
  {key: 'test', files: '.txt$', error: 'Cannot get release 42: Error: Not Found', lookups: 1}
])('fails before listing assets with "$error" ($lookups release lookups)', async ({key, files, error, lookups}) => {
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
    vi.stubEnv('INPUT_VT_API_KEY', key);
    vi.stubEnv('INPUT_RELEASE_ID', '42');
    vi.stubEnv('INPUT_FILES', files);
    vi.stubEnv('INPUT_VT_MONITOR', 'false');
    vi.stubEnv('INPUT_UPDATE_RELEASE_BODY', 'false');
    await import('../src/main.js');
    await vi.waitFor(() => expect(setFailed).toHaveBeenCalledWith(error));
    expect(getRelease).toHaveBeenCalledTimes(lookups);
    expect(getReleaseByTag).not.toHaveBeenCalled();
    expect(paginate).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock('@actions/github');
    vi.doUnmock('@actions/core');
    vi.unstubAllEnvs();
  }
});

describe('partial release scans', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vt-summary-'));
  const summary = join(dir, 'summary');
  afterAll(() => rmSync(dir, {recursive: true, force: true}));

  it.each(['upload', 'download'])('keeps earlier reports and cleans up when a later %s fails', async failure => {
    vi.resetModules();
    const setFailed = vi.fn();
    const updateReleaseBody = vi.fn();
    const downloaded: string[] = [];
    vi.doMock('@actions/core', async () => ({...(await vi.importActual('@actions/core')), setFailed}));
    vi.doMock('@actions/github', () => ({...github, context: {...github.context, eventName: 'release'}}));
    vi.doMock('../src/ghrelease.js', () => ({
      getRelease: async () => ({tag_name: 'v1'}),
      getReleaseAssets: async () => [{name: 'first<&"\n.zip'}, {name: 'second.zip'}],
      downloadReleaseAsset: async (_octokit, _asset, destination: string) => {
        const file = join(dirname(destination), 'fixture.zip');
        writeFileSync(file, 'scan me');
        downloaded.push(file);
        if (failure === 'download' && downloaded.length === 2) {
          throw new Error('download failed');
        }
        return file;
      },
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
      expect(setFailed).toHaveBeenCalledWith(expect.stringContaining(`${failure} failed`));
      expect(downloaded).toHaveLength(2);
      expect(downloaded.every(filepath => !existsSync(dirname(filepath)))).toBe(true);
    } finally {
      vi.doUnmock('@actions/github');
      vi.doUnmock('@actions/core');
      vi.doUnmock('../src/ghrelease.js');
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });
});
