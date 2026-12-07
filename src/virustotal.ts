import axios, {AxiosInstance} from 'axios';
import FormData from 'form-data';
import {lstatSync, readFileSync} from 'fs';
import mime from 'mime';
import {basename, posix} from 'path';
import * as core from '@actions/core';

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

  constructor(apiKey: string | undefined) {
    this.instance = axios.create({
      baseURL: 'https://www.virustotal.com/api/v3',
      headers: {
        'x-apikey': apiKey ?? ''
      },
      maxContentLength: Infinity,
      maxBodyLength: Infinity
    });
  }

  public async files(filename: string): Promise<UploadData> {
    const {name, mime, size, file} = asset(filename);
    const fd = new FormData();
    fd.append('file', file, {
      filename: name,
      contentType: mime,
      knownLength: size
    });

    return this.instance
      .post(await this.uploadUrl('/files', size), fd.getBuffer(), {
        headers: fd.getHeaders()
      })
      .then(upload => {
        const data = upload.data.data as UploadData;
        data.url = `https://www.virustotal.com/gui/file-analysis/${data.id}/detection`;
        return data;
      })
      .catch(error => {
        throw new Error(`Cannot send ${name} to VirusTotal: ${error}`);
      });
  }

  public async monitorItems(filename: string, path?: string): Promise<UploadData> {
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
      const upload = await this.instance.post(await this.uploadUrl('/monitor/items', size), fd.getBuffer(), {
        headers: fd.getHeaders()
      });
      const data = upload.data.data as UploadData;
      data.url = `https://www.virustotal.com/monitor/analyses/item:${data.id}`;
      return data;
    } catch (error) {
      throw new Error(`Cannot send ${name} to VirusTotal Monitor at ${itemPath}: ${error}`, {cause: error});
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
