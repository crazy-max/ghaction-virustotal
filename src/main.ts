import * as path from 'path';

import {RateLimiter} from 'limiter';
import * as core from '@actions/core';
import * as github from '@actions/github';
import {retry as retryPlugin} from '@octokit/plugin-retry';

import * as context from './context.js';
import * as ghrelease from './ghrelease.js';
import {VirusTotal} from './virustotal.js';

let octokit: ReturnType<typeof github.getOctokit>;
let inputs: context.Inputs;
const outputAnalysis: string[] = [];

async function run() {
  try {
    inputs = await context.getInputs();
    if (inputs.files.length == 0) {
      core.setFailed(`You must enter at least one path glob in the input 'files'`);
      return;
    }

    octokit = github.getOctokit(inputs.githubToken, undefined, retryPlugin);

    const limiter = inputs.requestRate > 0 ? new RateLimiter({tokensPerInterval: inputs.requestRate, interval: 'minute'}) : undefined;
    const vt = new VirusTotal(inputs.vtApiKey);
    if (inputs.releaseId !== undefined || github.context.eventName == 'release') {
      const release = await ghrelease.getRelease(octokit, inputs.releaseId ?? github.context.ref.replace('refs/tags/', ''));
      await runForRelease(release, vt, limiter);
    } else {
      await runForLocalFiles(vt, limiter);
    }

    await core.group(`Setting output analysis`, async () => {
      core.setOutput('analysis', outputAnalysis.join(','));
      core.info(`analysis=${outputAnalysis.join(',')}`);
    });
  } catch (error) {
    core.setFailed(error.message);
  }
}

async function runForLocalFiles(vt: VirusTotal, limiter: RateLimiter | undefined) {
  const files: string[] = context.resolvePaths(inputs.files);
  if (files.length == 0) {
    core.warning(`No files were found. Please check the 'files' input.`);
    return;
  }

  await core.group(`${files.length} file(s) will be sent to VirusTotal for analysis`, async () => {
    await context.asyncForEach(files, async filepath => {
      if (limiter !== undefined) {
        const remainingRequests = await limiter.removeTokens(1);
        core.debug(`limiter: remaining requests: ${remainingRequests}`);
      }
      const upload = inputs.vtMonitor ? await vt.monitorItems(filepath, inputs.monitorPath) : await vt.files(filepath);
      if (upload) {
        outputAnalysis.push(`${filepath}=${upload.url}`);
        core.info(`${filepath} successfully uploaded. Check detection analysis at ${upload.url}`);
      }
    });
  });
}

async function runForRelease(release: ghrelease.Release, vt: VirusTotal, limiter: RateLimiter | undefined) {
  core.info(`Preparing to scan assets for release ${release.tag_name}...`);

  const assets = await ghrelease.getReleaseAssets(octokit, release, inputs.files);
  if (assets.length == 0) {
    core.warning(`No assets were found for ${release.tag_name} release tag. Please check the 'files' input.`);
    return;
  }

  const links: string[] = [];
  core.info(`${assets.length} asset(s) will be sent to VirusTotal for analysis.`);
  await core.group(`${assets.length} asset(s) will be sent to VirusTotal for analysis.`, async () => {
    const dlretrycb = (msg: string): void => {
      core.debug(msg);
    };
    await context.asyncForEach(assets, async asset => {
      core.info(`Downloading release asset ${asset.name}...`);
      if (limiter !== undefined) {
        const remainingRequests = await limiter.removeTokens(1);
        core.debug(`Limiter: remaining requests: ${remainingRequests}`);
      }
      const filepath = await ghrelease.downloadReleaseAsset(octokit, asset, path.join(context.tmpDir(), asset.name), dlretrycb);
      const upload = inputs.vtMonitor ? await vt.monitorItems(filepath, inputs.monitorPath) : await vt.files(filepath);
      if (upload) {
        outputAnalysis.push(`${asset.name}=${upload.url}`);
        core.info(`${asset.name} successfully uploaded. Check detection analysis at ${upload.url}`);
        links.push(`  * [\`${asset.name}\`](${upload.url})`);
      }
    });
  });
  if (inputs.updateReleaseBody && links.length > 0) {
    release.body ??= '';
    if (links.length <= 5) {
      release.body += `\n\n🛡 [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal) analysis:\n${links.join('\n')}`;
    } else {
      release.body += `\n\n<details>\n  <summary>🛡 VirusTotal analysis</summary>\n\n${links.join('\n')}\n<sub>These scans were produced by the [VirusTotal GitHub Action](https://github.com/crazy-max/ghaction-virustotal)</sub></details>\n`;
    }
    core.debug(`Appending analysis link(s) to release body`);
    await ghrelease.updateReleaseBody(octokit, release);
  }
}

run();
