import {describe, expect, it, vi} from 'vitest';
import {randomBytes, randomUUID} from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {AddressInfo} from 'node:net';
import axios from 'axios';

import {mimeOrDefault, VirusTotal} from '../src/virustotal.js';

const fixturesDir = path.join(__dirname, 'fixtures');

const createUniqueAssetFile = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-upload-'));
  const filePath = path.join(dir, `${randomUUID()}.txt`);
  const content = `scan me ${randomUUID()} ${randomBytes(32).toString('hex')}\n`;
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
};

describe('virustotal', () => {
  it('sends a file-backed multipart upload with its content length', async () => {
    let body = Buffer.alloc(0);
    let length: string;
    const server = createServer(async (req, res) => {
      length = req.headers['content-length'];
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({data: {id: 'analysis-id'}}));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = axios.create({baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, proxy: false});
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    try {
      await new VirusTotal('test').files(path.join(fixturesDir, 'data/foo/bar.txt'));
      expect(Number(length)).toBe(body.length);
      expect(body.toString()).toContain('name="file"; filename="bar.txt"\r\nContent-Type: text/plain\r\n\r\nscan me\r\n');
    } finally {
      create.mockRestore();
      await server[Symbol.asyncDispose]();
    }
  });

  describe('mimeOrDefault', () => {
    it('returns a specific mime for common path', async () => {
      expect(mimeOrDefault('foo.tar.gz')).toEqual('application/gzip');
    });
    it('returns default mime for uncommon path', async () => {
      expect(mimeOrDefault('foo.uncommon')).toEqual('application/octet-stream');
    });
  });

  it('uploads after an unknown hash and returns the new analysis', async () => {
    const client = axios.create();
    const lookup = vi.spyOn(client, 'get').mockRejectedValue({isAxiosError: true, response: {status: 404}});
    const post = vi.spyOn(client, 'post').mockResolvedValue({data: {data: {id: 'new-analysis'}}});
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    try {
      const report = await new VirusTotal('test').files(path.join(fixturesDir, 'data/foo/bar.txt'), true);
      expect(lookup.mock.calls).toEqual([['/files/cdf614b868c95c1367f3407bc43f9d74f10dfc0a96b2117808eb68569d6bb568']]);
      expect(post).toHaveBeenCalledTimes(1);
      expect(report.url).toBe('https://www.virustotal.com/gui/file-analysis/new-analysis/detection');
    } finally {
      create.mockRestore();
    }
  });

  it.each([401, 429, 500])('fails without uploading when the lookup returns HTTP %i', async status => {
    const client = axios.create();
    const error = {isAxiosError: true, response: {status}};
    vi.spyOn(client, 'get').mockRejectedValue(error);
    const post = vi.spyOn(client, 'post');
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    try {
      await expect(new VirusTotal('test').files(path.join(fixturesDir, 'data/foo/bar.txt'), true)).rejects.toMatchObject({message: expect.stringContaining(`HTTP ${status}`), cause: error});
      expect(post).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  it.skipIf(!process.env.VT_API_KEY)(
    'uploads asset on VirusTotal',
    async () => {
      const vt: VirusTotal = new VirusTotal(process.env.VT_API_KEY);
      const uploadFile = createUniqueAssetFile();
      try {
        const upload = await vt.files(uploadFile);
        expect(upload.id).not.toBeUndefined();
        expect(upload.url).not.toBeUndefined();
      } finally {
        fs.rmSync(path.dirname(uploadFile), {recursive: true, force: true});
      }
    },
    30000
  );

  it.each([
    [409, {error: {code: 'UnexpectedConflict', message: 'Conflict detail'}}, 'UnexpectedConflict: Conflict detail'],
    [429, {error: {code: 'TooManyRequestsError'}}, 'TooManyRequestsError'],
    [409, {error: {message: 'Conflict detail'}}, 'Conflict detail'],
    [409, '<html>upstream error</html>', 'VirusTotal returned no error code or message']
  ])('reports HTTP %i with response %j', async (status, data, reason) => {
    const client = axios.create();
    const error = {isAxiosError: true, config: {headers: {'x-apikey': 'private-test-key'}, data: 'private-test-payload'}, response: {status, data}};
    vi.spyOn(client, 'post').mockRejectedValue(error);
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    try {
      const vt = new VirusTotal('test');
      const file = path.join(fixturesDir, 'data/foo/bar.txt');
      await expect(vt.files(file)).rejects.toMatchObject({message: `Cannot send bar.txt to VirusTotal: HTTP ${status}: ${reason}`, cause: error});
      await expect(vt.monitorItems(file, '/test')).rejects.toMatchObject({message: `Cannot send bar.txt to VirusTotal Monitor at /test/bar.txt: HTTP ${status}: ${reason}`, cause: error});
    } finally {
      create.mockRestore();
    }
  });

  it('checks group limits only for Monitor quota errors and preserves the upload error', async () => {
    const client = axios.create();
    const error = {isAxiosError: true, response: {status: 429, data: {error: {code: 'QuotaExceededError', message: 'Quota exceeded'}}}};
    vi.spyOn(client, 'post').mockRejectedValue(error);
    const quotas = {
      monitor_storage_files: {used: 500, allowed: 500},
      monitor_storage_bytes: {used: 99, allowed: 100},
      monitor_uploaded_files: {used: 0, allowed: 1500},
      api_requests_daily: {used: 2, allowed: 1000}
    };
    const get = vi
      .spyOn(client, 'get')
      .mockResolvedValueOnce({data: {data: {attributes: {quotas}}}})
      .mockRejectedValue(new Error('private lookup error'));
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    try {
      const vt = new VirusTotal('test');
      const file = path.join(fixturesDir, 'data/foo/bar.txt');
      await expect(vt.files(file)).rejects.toThrow('HTTP 429: QuotaExceededError');
      await expect(vt.monitorItems(file)).rejects.toThrow('Set monitor_group_id');
      expect(get).not.toHaveBeenCalled();
      const message = 'Cannot send bar.txt to VirusTotal Monitor at /bar.txt: HTTP 429: QuotaExceededError: Quota exceeded';
      await expect(vt.monitorItems(file, '/', 'example')).rejects.toMatchObject({
        message: `${message}. This upload would exceed monitor_storage_files (500/500 used), monitor_storage_bytes (99/100 used).`,
        cause: error
      });
      expect(get).toHaveBeenCalledWith('/groups/example', {timeout: 5000});
      await expect(vt.monitorItems(file, '/', 'example')).rejects.toMatchObject({message: `${message}. Could not retrieve group quotas.`, cause: error});
    } finally {
      create.mockRestore();
    }
  });

  it('takes one token before every VirusTotal request across uploads', async () => {
    const events: string[] = [];
    const lookup = 'get /files/cdf614b868c95c1367f3407bc43f9d74f10dfc0a96b2117808eb68569d6bb568';
    const uploadUrl = 'https://upload.example.com/one-time';
    const client = axios.create({
      adapter: async config => {
        events.push(`${config.method} ${config.url}`);
        return {config, headers: {}, status: 200, statusText: 'OK', data: {data: config.method === 'get' ? uploadUrl : {id: 'item-id'}}};
      }
    });
    const largeFile = createUniqueAssetFile();
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    vi.useFakeTimers({toFake: ['performance', 'setTimeout', 'clearTimeout']});
    try {
      const vt = new VirusTotal('test', 1);
      await vt.files(path.join(fixturesDir, 'data/foo/bar.txt'), true);
      fs.truncateSync(largeFile, 32 * 1024 * 1024);
      const upload = vt.monitorItems(largeFile);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(events).toEqual([lookup]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(events).toEqual([lookup, 'get /monitor/items/upload_url']);
      await vi.advanceTimersByTimeAsync(1);
      await upload;
      expect(events).toEqual([lookup, 'get /monitor/items/upload_url', `post ${uploadUrl}`]);
    } finally {
      vi.useRealTimers();
      create.mockRestore();
      fs.rmSync(path.dirname(largeFile), {recursive: true, force: true});
    }
  });

  it.each([7, 32 * 1024 * 1024])('selects the Monitor upload endpoint for a %i byte file', async size => {
    const uploadFile = createUniqueAssetFile();
    const uploadUrl = 'https://upload.example.com/one-time';
    const client = axios.create();
    const get = vi.spyOn(client, 'get').mockResolvedValue({data: {data: uploadUrl}});
    const post = vi.spyOn(client, 'post').mockResolvedValue({data: {data: {id: 'item-id'}}});
    const create = vi.spyOn(axios, 'create').mockReturnValue(client);
    try {
      fs.truncateSync(uploadFile, size);
      const upload = await new VirusTotal('test').monitorItems(uploadFile, '/releases');
      expect(get.mock.calls).toEqual(size === 7 ? [] : [['/monitor/items/upload_url']]);
      expect(post.mock.calls[0][0]).toBe(size === 7 ? '/monitor/items' : uploadUrl);
      const form = post.mock.calls[0][1] as FormData;
      expect(form.get('path')).toBe(`/releases/${path.basename(uploadFile)}`);
      const file = form.get('file') as File;
      expect(file.name).toBe(path.basename(uploadFile));
      expect(file.type).toBe('text/plain');
      expect(file.size).toBe(size);
      expect(upload.url).toBe('https://www.virustotal.com/monitor/analyses/item:item-id');
    } finally {
      create.mockRestore();
      fs.rmSync(path.dirname(uploadFile), {recursive: true, force: true});
    }
  });

  it.skipIf(!process.env.VT_MONITOR_API_KEY)(
    'uploads asset on VirusTotal Monitor',
    async () => {
      const vt: VirusTotal = new VirusTotal(process.env.VT_MONITOR_API_KEY);
      const uploadFile = createUniqueAssetFile();
      try {
        const upload = await vt.monitorItems(uploadFile, `/test/${randomUUID()}`);
        expect(upload.id).not.toBeUndefined();
        expect(upload.url).not.toBeUndefined();
      } finally {
        fs.rmSync(path.dirname(uploadFile), {recursive: true, force: true});
      }
    },
    30000
  );
});
