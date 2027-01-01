import {lstatSync, mkdtempSync} from 'fs';
import {rm} from 'fs/promises';
import {tmpdir} from 'os';
import * as path from 'path';

import {globSync} from 'glob';
import * as core from '@actions/core';
import * as github from '@actions/github';
import {retry as retryPlugin} from '@octokit/plugin-retry';

import * as context from './context.js';
import * as ghrelease from './ghrelease.js';
import {VirusTotal} from './virustotal.js';

let octokit: ReturnType<typeof github.getOctokit>;
let inputs: context.Inputs;
const uploads: {name: string; url: string}[] = [];

async function run() {
  try {
    inputs = await context.getInputs();
    if (inputs.files.length == 0) {
      core.setFailed(`You must enter at least one path glob in the input 'files'`);
      return;
    }

    octokit = github.getOctokit(inputs.githubToken, undefined, retryPlugin);

    const vt = new VirusTotal(inputs.vtApiKey, inputs.requestRate);
    if (inputs.releaseId !== undefined || github.context.eventName == 'release') {
      const release = await ghrelease.getRelease(octokit, inputs.releaseId ?? github.context.ref.replace('refs/tags/', ''));
      await runForRelease(release, vt);
    } else {
      await runForLocalFiles(vt);
    }

    await core.group(`Setting output analysis`, async () => {
      const analysis = uploads.map(({name, url}) => `${name}=${url}`).join(',');
      core.setOutput('analysis', analysis);
      core.info(`analysis=${analysis}`);
    });
  } catch (error) {
    core.setFailed(error.message);
  } finally {
    await writeJobSummary();
  }
}

async function writeJobSummary() {
  if (!inputs?.summary || !process.env.GITHUB_STEP_SUMMARY || uploads.length === 0) {
    return;
  }
  const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const links = uploads.map(({name, url}) => `<a href="${escapeHtml(url)}">${escapeHtml(name.replace(/[\r\n]+/g, ' '))}</a>`);
  try {
    await core.summary.addHeading('🛡 <a href="https://github.com/crazy-max/ghaction-virustotal">VirusTotal GitHub Action</a> analysis', 2).addList(links).write();
  } catch (error) {
    core.warning(`Cannot write VirusTotal job summary: ${error.message}`);
  }
}

async function runForLocalFiles(vt: VirusTotal) {
  const files = new Map<string, string>();
  for (const pattern of inputs.files) {
    for (const filepath of globSync(pattern, {windowsPathsNoEscape: process.platform === 'win32'})) {
      const resolved = path.resolve(filepath);
      if (!files.has(resolved) && lstatSync(filepath).isFile()) {
        files.set(resolved, filepath);
      }
    }
  }
  if (files.size === 0) {
    core.warning(`No files were found. Please check the 'files' input.`);
    return;
  }

  await core.group(`Processing ${files.size} file(s) for VirusTotal analysis`, async () => {
    for (const filepath of files.values()) {
      const upload = inputs.vtMonitor ? await vt.monitorItems(filepath, inputs.monitorPath, inputs.monitorGroupId) : await vt.files(filepath, inputs.reuseExistingReport);
      if (upload) {
        uploads.push({name: filepath, url: upload.url});
        core.info(`VirusTotal report for ${filepath}: ${upload.url}`);
      }
    }
  });
}

async function runForRelease(release: ghrelease.Release, vt: VirusTotal) {
  core.info(`Preparing to scan assets for release ${release.tag_name}...`);

  const assets = await ghrelease.getReleaseAssets(octokit, release, inputs.files);
  if (assets.length == 0) {
    core.warning(`No assets were found for ${release.tag_name} release tag. Please check the 'files' input.`);
    return;
  }

  await core.group(`Processing ${assets.length} asset(s) for VirusTotal analysis`, async () => {
    for (const asset of assets) {
      core.info(`Downloading release asset ${asset.name}...`);
      const dir = mkdtempSync(path.join(tmpdir(), 'ghaction-virustotal-'));
      try {
        const filepath = await ghrelease.downloadReleaseAsset(octokit, asset, path.join(dir, asset.name));
        const upload = inputs.vtMonitor ? await vt.monitorItems(filepath, inputs.monitorPath, inputs.monitorGroupId) : await vt.files(filepath, inputs.reuseExistingReport);
        if (upload) {
          uploads.push({name: asset.name, url: upload.url});
          core.info(`VirusTotal report for ${asset.name}: ${upload.url}`);
        }
      } finally {
        await rm(dir, {recursive: true, force: true, maxRetries: 3}).catch(error => {
          core.warning(`Cannot remove temporary download directory ${dir}: ${error.message}`);
        });
      }
    }
  });
  if (inputs.updateReleaseBody && uploads.length > 0) {
    const links = uploads.map(({name, url}) => `  * [\`${name}\`](${url})`);
    const report =
      links.length <= 5
        ? `🛡 [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal) analysis:\n${links.join('\n')}`
        : `<details>\n  <summary>🛡 VirusTotal analysis</summary>\n\n${links.join('\n')}\n<sub>These scans were produced by the [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal)</sub></details>`;
    await ghrelease.updateReleaseBody(octokit, release.id, inputs.vtMonitor ? 'monitor' : 'files', report);
  }
}

run();
