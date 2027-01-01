import {createHash} from 'crypto';
import {openAsBlob} from 'fs';
import {basename, posix} from 'path';

import * as core from '@actions/core';
import axios, {AxiosInstance} from 'axios';
import {RateLimiter} from 'limiter';
import mime from 'mime';

interface UploadData {
  id: string;
  type: string;
  url: string;
}

export class VirusTotal {
  private instance: AxiosInstance;

  constructor(apiKey: string | undefined, requestRate = 0) {
    this.instance = axios.create({
      baseURL: 'https://www.virustotal.com/api/v3',
      headers: {
        'x-apikey': apiKey ?? ''
      },
      maxContentLength: Infinity,
      maxBodyLength: Infinity
    });
    if (requestRate > 0) {
      const limiter = new RateLimiter({tokensPerInterval: requestRate, interval: 'minute'});
      this.instance.interceptors.request.use(async config => {
        const remaining = await limiter.removeTokens(1);
        core.debug(`Limiter: remaining requests: ${remaining}`);
        return config;
      });
    }
  }

  public async files(filename: string, reuseExistingReport = false): Promise<UploadData> {
    const name = basename(filename);
    try {
      const file = await openAsBlob(filename, {type: mimeOrDefault(filename)});
      const report = reuseExistingReport ? await this.fileReport(file) : undefined;
      if (report && (await this.hasFileReport(report.id))) {
        core.info(`Reusing existing VirusTotal report for ${name}: ${report.url}`);
        return report;
      }
      const upload = await this.postFile('/files', file, name);
      if ('duplicate' in upload) {
        const existing = report ?? (await this.fileReport(file));
        core.warning(`Skipping upload of ${name}: ${upload.duplicate}. File report: ${existing.url}`);
        return existing;
      }
      const data = upload.data;
      data.url = `https://www.virustotal.com/gui/file-analysis/${data.id}/detection`;
      return data;
    } catch (error) {
      throw new Error(`Cannot send ${name} to VirusTotal: ${this.describeError(error)}`, {cause: error});
    }
  }

  public async monitorItems(filename: string, path?: string, groupId?: string): Promise<UploadData | undefined> {
    const name = basename(filename);
    const itemPath: string = posix.join(path ? path : '/', name);
    core.debug(`monitorItems path: ${itemPath}`);

    let file: Blob;
    try {
      file = await openAsBlob(filename, {type: mimeOrDefault(filename)});
      const upload = await this.postFile('/monitor/items', file, name, itemPath);
      if ('duplicate' in upload) {
        core.warning(`Skipping ${itemPath}: ${upload.duplicate}`);
        return;
      }
      const data = upload.data;
      data.url = `https://www.virustotal.com/monitor/analyses/item:${data.id}`;
      return data;
    } catch (error) {
      let reason = this.describeError(error);
      if (axios.isAxiosError(error) && error.response?.status === 429 && error.response.data?.error?.code === 'QuotaExceededError') {
        reason += groupId ? await this.monitorQuotaDetails(groupId, file.size) : '. Set monitor_group_id to check group quotas.';
      }
      throw new Error(`Cannot send ${name} to VirusTotal Monitor at ${itemPath}: ${reason}`, {cause: error});
    }
  }

  private async monitorQuotaDetails(groupId: string, size: number): Promise<string> {
    try {
      const response = await this.instance.get(`/groups/${encodeURIComponent(groupId)}`, {timeout: 5000});
      const quotas = response.data.data.attributes.quotas;
      const limits = [];
      for (const key of ['monitor_storage_files', 'monitor_storage_bytes', 'monitor_uploaded_files', 'monitor_uploaded_bytes', 'api_requests_hourly', 'api_requests_daily', 'api_requests_monthly']) {
        const quota = quotas[key];
        const required = key.endsWith('_bytes') ? size : 1;
        if (Number.isFinite(quota?.used) && Number.isFinite(quota.allowed) && quota.used + required > quota.allowed) {
          limits.push(`${key} (${quota.used}/${quota.allowed} used)`);
        }
      }
      return limits.length ? `. This upload would exceed ${limits.join(', ')}.` : '. No matching group limit was found.';
    } catch {
      return '. Could not retrieve group quotas.';
    }
  }

  private async fileReport(file: Blob): Promise<UploadData> {
    const hash = createHash('sha256');
    for await (const chunk of file.stream()) {
      hash.update(chunk);
    }
    const id = hash.digest('hex');
    return {id, type: 'file', url: `https://www.virustotal.com/gui/file/${id}/detection`};
  }

  private async hasFileReport(id: string): Promise<boolean> {
    try {
      await this.instance.get(`/files/${id}`);
      return true;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return false;
      }
      throw error;
    }
  }

  private async postFile(endpoint: string, file: Blob, name: string, itemPath?: string): Promise<{data: UploadData} | {duplicate: string}> {
    const url = await this.uploadUrl(endpoint, file.size);
    const form = new FormData();
    form.append('file', file, name);
    if (itemPath) {
      form.append('path', itemPath);
    }
    try {
      // The Node redirect transport buffers streamed request bodies for replay.
      const response = await this.instance.post<{data: UploadData}>(url, form, {maxRedirects: 0});
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        const code = error.response.data?.error?.code;
        if (code === 'AlreadyExistsError' || code === 'AlreadySubmittedError') {
          return {duplicate: this.describeError(error)};
        }
      }
      throw error;
    }
  }

  private async uploadUrl(endpoint: string, size: number): Promise<string> {
    // Both endpoints require a dedicated upload URL for files of 32 MiB or more.
    // https://docs.virustotal.com/reference/files-upload-url
    // https://docs.virustotal.com/reference/monitor-items-upload-url
    if (size < 32 * 1024 * 1024) {
      return endpoint;
    }
    const response = await this.instance.get(`${endpoint}/upload_url`);
    return response.data.data;
  }

  private describeError(error: unknown): string {
    if (!axios.isAxiosError(error) || !error.response) {
      return String(error);
    }
    const detail = error.response.data?.error;
    const reason = [detail?.code, detail?.message].filter(value => typeof value === 'string' && value.trim()).join(': ');
    return `HTTP ${error.response.status}: ${reason || 'VirusTotal returned no error code or message'}`;
  }
}

export const mimeOrDefault = (path: string): string => {
  return mime.getType(path) || 'application/octet-stream';
};
