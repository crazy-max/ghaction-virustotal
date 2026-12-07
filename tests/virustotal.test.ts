import {describe, expect, it, vi} from 'vitest';
import {randomBytes, randomUUID} from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import axios from 'axios';

import {mimeOrDefault, asset, VirusTotal} from '../src/virustotal.js';

const fixturesDir = path.join(__dirname, 'fixtures');

const createUniqueAssetFile = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-upload-'));
  const filePath = path.join(dir, `${randomUUID()}.txt`);
  const content = `scan me ${randomUUID()} ${randomBytes(32).toString('hex')}\n`;
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
};

describe('virustotal', () => {
  describe('mimeOrDefault', () => {
    it('returns a specific mime for common path', async () => {
      expect(mimeOrDefault('foo.tar.gz')).toEqual('application/gzip');
    });
    it('returns default mime for uncommon path', async () => {
      expect(mimeOrDefault('foo.uncommon')).toEqual('application/octet-stream');
    });
  });

  it('derives asset info from a path', async () => {
    const {name, mime, size, file} = asset(path.join(fixturesDir, 'data/foo/bar.txt'));
    expect(name).toEqual('bar.txt');
    expect(mime).toEqual('text/plain');
    expect(size).toEqual(7);
    expect(file.toString()).toEqual('scan me');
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

  it('takes one token before every VirusTotal request across uploads', async () => {
    const events: string[] = [];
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
      await vt.files(path.join(fixturesDir, 'data/foo/bar.txt'));
      fs.truncateSync(largeFile, 32 * 1024 * 1024);
      const upload = vt.monitorItems(largeFile);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(events).toEqual(['post /files']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(events).toEqual(['post /files', 'get /monitor/items/upload_url']);
      await vi.advanceTimersByTimeAsync(1);
      await upload;
      expect(events).toEqual(['post /files', 'get /monitor/items/upload_url', `post ${uploadUrl}`]);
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
      const body = post.mock.calls[0][1] as Buffer;
      expect(body.includes(`name="path"\r\n\r\n/releases/${path.basename(uploadFile)}\r\n`)).toBe(true);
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
