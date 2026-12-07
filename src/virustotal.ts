import {createHash} from 'crypto';
import {lstatSync, readFileSync} from 'fs';
import {basename, posix} from 'path';

import * as core from '@actions/core';
import axios, {AxiosInstance} from 'axios';
import FormData from 'form-data';
import {RateLimiter} from 'limiter';
import mime from 'mime';

interface UploadData {
  id: string;
  type: string;
  url: string;
}

export interface Asset {
  name: string;
  mime: string;
  size: number;
  file: Buffer;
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

  public async files(filename: string): Promise<UploadData> {
    const {name, mime, size, file} = asset(filename);
    const fd = new FormData();
    fd.append('file', file, {
      filename: name,
      contentType: mime,
      knownLength: size
    });

    try {
      const upload = await this.postFile(await this.uploadUrl('/files', size), fd);
      if ('duplicate' in upload) {
        const sha256 = createHash('sha256').update(file).digest('hex');
        const url = `https://www.virustotal.com/gui/file/${sha256}/detection`;
        core.warning(`Skipping upload of ${name}: ${upload.duplicate}. File report: ${url}`);
        return {id: sha256, type: 'file', url};
      }
      const data = upload.data;
      data.url = `https://www.virustotal.com/gui/file-analysis/${data.id}/detection`;
      return data;
    } catch (error) {
      throw new Error(`Cannot send ${name} to VirusTotal: ${this.describeError(error)}`, {cause: error});
    }
  }

  public async monitorItems(filename: string, path?: string): Promise<UploadData | undefined> {
    const {name, mime, size, file} = asset(filename);
    const fd = new FormData();
    fd.append('file', file, {
      filename: name,
      contentType: mime,
      knownLength: size
    });

    const itemPath: string = posix.join(path ? path : '/', name);
    core.debug(`monitorItems path: ${itemPath}`);
    fd.append('path', itemPath);

    try {
      const upload = await this.postFile(await this.uploadUrl('/monitor/items', size), fd);
      if ('duplicate' in upload) {
        core.warning(`Skipping ${itemPath}: ${upload.duplicate}`);
        return;
      }
      const data = upload.data;
      data.url = `https://www.virustotal.com/monitor/analyses/item:${data.id}`;
      return data;
    } catch (error) {
      throw new Error(`Cannot send ${name} to VirusTotal Monitor at ${itemPath}: ${this.describeError(error)}`, {cause: error});
    }
  }

  private async postFile(url: string, form: FormData): Promise<{data: UploadData} | {duplicate: string}> {
    try {
      const response = await this.instance.post<{data: UploadData}>(url, form.getBuffer(), {headers: form.getHeaders()});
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

export const asset = (path: string): Asset => {
  return {
    name: basename(path),
    mime: mimeOrDefault(path),
    size: lstatSync(path).size,
    file: readFileSync(path)
  };
};

export const mimeOrDefault = (path: string): string => {
  return mime.getType(path) || 'application/octet-stream';
};
