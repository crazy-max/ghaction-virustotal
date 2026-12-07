import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import * as core from '@actions/core';
import * as glob from 'glob';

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
  return {
    vtApiKey: core.getInput('vt_api_key'),
    files: await getInputList('files'),
    releaseId,
    vtMonitor: core.getBooleanInput('vt_monitor'),
    monitorPath: core.getInput('monitor_path') || '/',
    summary: core.getBooleanInput('summary'),
    updateReleaseBody: core.getBooleanInput('update_release_body'),
    githubToken: core.getInput('github_token'),
    requestRate: parseInt(core.getInput('request_rate') || '0')
  };
}

export async function getInputList(name: string): Promise<string[]> {
  const items = core.getInput(name);
  if (items == '') {
    return [];
  }
  return items.split(/\r?\n/).reduce<string[]>(
    (acc, line) =>
      acc
        .concat(line.split(','))
        .filter(pat => pat)
        .map(pat => pat.trim()),
    []
  );
}

export const asyncForEach = async (array, callback) => {
  for (let index = 0; index < array.length; index++) {
    await callback(array[index], index, array);
  }
};

export const resolvePaths = (patterns: string[]): string[] => {
  return patterns.reduce((acc: string[], pattern: string): string[] => {
    return acc.concat(glob.sync(pattern).filter(path => fs.lstatSync(path).isFile()));
  }, []);
};
