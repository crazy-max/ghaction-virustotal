import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import * as core from '@actions/core';

let _tmpDir: string;

export interface Inputs {
  vtApiKey: string;
  files: string[];
  releaseId?: number;
  vtMonitor: boolean;
  monitorPath: string;
  summary: boolean;
  updateReleaseBody: boolean;
  githubToken: string;
  requestRate: number;
}

export function tmpDir(): string {
  if (!_tmpDir) {
    _tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghaction-virustotal-')).split(path.sep).join(path.posix.sep);
  }
  return _tmpDir;
}

export async function getInputs(): Promise<Inputs> {
  const rawId = core.getInput('release_id');
  const releaseId = rawId ? Number(rawId) : undefined;
  if (rawId && (!/^\d+$/.test(rawId) || !Number.isSafeInteger(releaseId) || releaseId < 1)) {
    throw new Error("The 'release_id' input must be a positive integer");
  }
  const rawRate = core.getInput('request_rate') || '0';
  const requestRate = Number(rawRate);
  if (!/^\d+$/.test(rawRate) || !Number.isSafeInteger(requestRate)) {
    throw new Error("The 'request_rate' input must be a non-negative integer");
  }
  return {
    vtApiKey: core.getInput('vt_api_key'),
    files: core.getMultilineInput('files').flatMap(line =>
      line
        .split(',')
        .map(pattern => pattern.trim())
        .filter(Boolean)
    ),
    releaseId,
    vtMonitor: core.getBooleanInput('vt_monitor'),
    monitorPath: core.getInput('monitor_path') || '/',
    summary: core.getBooleanInput('summary'),
    updateReleaseBody: core.getBooleanInput('update_release_body'),
    githubToken: core.getInput('github_token'),
    requestRate
  };
}
