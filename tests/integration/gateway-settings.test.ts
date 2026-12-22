import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGateway, type Gateway, type GatewayOptions } from '../../server/src/gateway/gateway';
import { ProxyConfigStore } from '../../server/src/gateway/proxy-config';
import type { ProxySettings } from '../../server/src/gateway/proxy-settings';

/**
 * Trang cài đặt proxy của bản local: lưu là dùng ngay, không khởi động lại cổng, và trang web khác
 * trong cùng trình duyệt không sửa được cấu hình. Mọi máy chủ trong test đều chạy trên máy này.
 * Bản web là tên miền giả chạy http, nên mọi lời gọi /api đều phải đi qua một proxy giả.
 */
const REMOTE = 'http://bgrc.example.vn';
const SECRET = 'gia-tri-thu-1';

interface Reply { status: number; headers: http.IncomingHttpHeaders; text: string }

function call(port: number, options: { method?: string; path: string; headers?: http.OutgoingHttpHeaders; body?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers: { host: `localhost:${port}`, ...options.headers } }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

const listen = (server: http.Server) => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
const close = (server: http.Server) => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });

/** Proxy giả cho đích http: ghi lại phần đăng nhập rồi tự trả lời thay bản web. */
async function fakeProxy(name: string) {
  const auth: Array<string | undefined> = [];
  const server = http.createServer((req, res) => {
    auth.push(req.headers['proxy-authorization'] as string | undefined);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ qua: name }));
  });
  servers.push(server);
  return { auth, address: `127.0.0.1:${await listen(server)}` };
}

const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

let dir = '';
let file = '';
const servers: http.Server[] = [];
const gateways: Gateway[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-settings-'));
  file = path.join(dir, 'du-lieu', 'proxy.json');
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>Thử</title></head><body></body></html>');
});

afterEach(async () => {
  await Promise.all(gateways.splice(0).map(item => item.stop()));
  await Promise.all(servers.splice(0).map(close));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(base: ProxySettings, options: Partial<GatewayOptions> = {}): Promise<number> {
  const gateway = createGateway({
    remoteUrl: REMOTE, allowInsecureRemote: true, staticDir: dir,
    configStore: new ProxyConfigStore(file, base), ...options,
  });
  gateways.push(gateway);
  return (await gateway.start(0)).port;
}

const own = (port: number): http.OutgoingHttpHeaders => ({ origin: `http://localhost:${port}`, 'content-type': 'application/json' });
const save = (port: number, body: unknown) => call(port, { method: 'PUT', path: '/_gateway/api/proxy', headers: own(port), body: JSON.stringify(body) });
const read = async (port: number) => JSON.parse((await call(port, { path: '/_gateway/api/proxy' })).text);
const viaApi = async (port: number) => JSON.parse((await call(port, { path: '/api/v1/echo' })).text);
const saved = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

describe('trang cài đặt proxy', () => {
  it('phục vụ trang và tệp script của trang mà không cần đăng nhập', async () => {
    const port = await start({ mode: 'none' });
    const page = await call(port, { path: '/_gateway/settings' });
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    expect(page.text).toContain('Cài đặt kết nối');
    expect(page.text).toContain('src="/_gateway/settings.js"');
    // Các mục ẩn (xóa mật khẩu, bỏ cài đặt đã lưu) phải ẩn thật dù kiểu của chúng đặt display khác.
    expect(page.text).toContain('[hidden] { display: none !important; }');
    const script = await call(port, { path: '/_gateway/settings.js' });
    expect(script.status).toBe(200);
    expect(script.headers['content-type']).toContain('text/javascript');
    expect(() => new Function(script.text)).not.toThrow();
  });

  it('không có kho cấu hình thì các địa chỉ cài đặt trả 404 chứ không trả trang ứng dụng', async () => {
    const port = await start({ mode: 'none' }, { configStore: undefined });
    expect((await call(port, { path: '/_gateway/settings' })).status).toBe(404);
    expect((await call(port, { path: '/_gateway/api/proxy' })).status).toBe(404);
  });

  it('đọc cấu hình thì có địa chỉ bản web và proxy nhưng không bao giờ có mật khẩu', async () => {
    const port = await start({ mode: 'manual', http: '127.0.0.1:8080', username: 'an', password: SECRET });
    const reply = await call(port, { path: '/_gateway/api/proxy' });
    expect(reply.text).not.toContain(SECRET);
    expect(JSON.parse(reply.text)).toMatchObject({
      remote: REMOTE, saved: false, hasPassword: true, rememberPassword: false,
      settings: { mode: 'manual', http: '127.0.0.1:8080', username: 'an' },
    });
    expect(JSON.parse(reply.text).network).toContain('127.0.0.1:8080');
  });

  it('chỉ chính trang này được ghi cấu hình', async () => {
    const port = await start({ mode: 'none' });
    const body = JSON.stringify({ mode: 'manual', http: '10.0.0.9:80' });
    const put = (headers: http.OutgoingHttpHeaders) => call(port, { method: 'PUT', path: '/_gateway/api/proxy', headers, body });
    expect((await put({ 'content-type': 'application/json' })).status).toBe(403);
    expect((await put({ ...own(port), origin: 'http://trang-la.example' })).status).toBe(403);
    expect((await put({ ...own(port), 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await put({ ...own(port), 'content-type': 'text/plain' })).status).toBe(415);
    expect((await call(port, { method: 'DELETE', path: '/_gateway/api/proxy' })).status).toBe(403);
    expect((await call(port, { method: 'POST', path: '/_gateway/api/proxy/test', headers: { 'content-type': 'application/json' }, body })).status).toBe(403);
    expect((await call(port, { path: '/_gateway/api/proxy', headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect(saved()).toBeNull();
  });

  it('lưu xong thì lời gọi kế tiếp đi qua proxy mới mà không khởi động lại', async () => {
    const first = await fakeProxy('cu');
    const second = await fakeProxy('moi');
    const port = await start({ mode: 'manual', http: first.address });
    expect(await viaApi(port)).toEqual({ qua: 'cu' });

    const reply = await save(port, { mode: 'manual', http: second.address });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.text)).toMatchObject({ saved: true, settings: { mode: 'manual', http: second.address } });
    expect(await viaApi(port)).toEqual({ qua: 'moi' });
  });

  it('mật khẩu dùng được ngay nhưng chỉ ghi vào tệp khi người dùng chọn lưu', async () => {
    const proxy = await fakeProxy('p');
    const port = await start({ mode: 'none' });
    await save(port, { mode: 'manual', http: proxy.address, username: 'an', password: SECRET });
    expect(saved()).not.toContain(SECRET);
    await viaApi(port);
    expect(proxy.auth.at(-1)).toBe(basic('an', SECRET));

    await save(port, { mode: 'manual', http: proxy.address, username: 'an', rememberPassword: true });
    expect(saved()).toContain(SECRET);
    expect(await read(port)).toMatchObject({ hasPassword: true, rememberPassword: true });
  });

  it('để trống mật khẩu thì giữ mật khẩu cũ, đổi địa chỉ proxy hoặc tên đăng nhập thì bỏ', async () => {
    const proxy = await fakeProxy('p');
    const other = await fakeProxy('q');
    const port = await start({ mode: 'manual', http: proxy.address, username: 'an', password: SECRET });

    await save(port, { mode: 'manual', http: proxy.address, username: 'an', noProxy: '.noi.bo' });
    await viaApi(port);
    expect(proxy.auth.at(-1)).toBe(basic('an', SECRET));

    await save(port, { mode: 'manual', http: other.address, username: 'an' });
    await viaApi(port);
    expect(other.auth.at(-1)).toBe(basic('an', ''));
    expect((await read(port)).hasPassword).toBe(false);
  });

  it('chọn xóa mật khẩu thì không còn mật khẩu', async () => {
    const port = await start({ mode: 'manual', http: '127.0.0.1:8080', username: 'an', password: SECRET });
    await save(port, { mode: 'manual', http: '127.0.0.1:8080', username: 'an', clearPassword: true });
    expect((await read(port)).hasPassword).toBe(false);
  });

  it('khởi động lại vẫn giữ cấu hình đã lưu, kể cả mật khẩu khai trong tệp env khi proxy không đổi', async () => {
    const proxy = await fakeProxy('p');
    const base: ProxySettings = { mode: 'manual', http: proxy.address, username: 'an', password: SECRET };
    const first = await start(base);
    await save(first, { mode: 'manual', http: proxy.address, username: 'an', noProxy: '.noi.bo' });

    const again = await start(base);
    expect(await read(again)).toMatchObject({ saved: true, hasPassword: true, settings: { noProxy: '.noi.bo' } });
    await viaApi(again);
    expect(proxy.auth.at(-1)).toBe(basic('an', SECRET));
  });

  it('dùng lại cấu hình ban đầu thì xóa tệp đã lưu', async () => {
    const first = await fakeProxy('cu');
    const second = await fakeProxy('moi');
    const port = await start({ mode: 'manual', http: first.address });
    await save(port, { mode: 'manual', http: second.address });

    const reply = await call(port, { method: 'DELETE', path: '/_gateway/api/proxy', headers: own(port) });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.text)).toMatchObject({ saved: false, settings: { http: first.address } });
    expect(saved()).toBeNull();
    expect(await viaApi(port)).toEqual({ qua: 'cu' });
  });

  it.each([
    [{ mode: 'manual' }, /ít nhất một địa chỉ/],
    [{ mode: 'manual', http: 'co dau cach:80' }, /không đọc được/],
    [{ mode: 'manual', http: 'proxy:99999' }, /không hợp lệ/],
    [{ mode: 'pac' }, /PAC/],
    [{ mode: 'pac', pacUrl: 'file:///C:/proxy.pac' }, /http hoặc https/],
    [{ mode: 'la' }, /Chế độ/],
    [{ mode: 'manual', http: 'proxy:80', socksVersion: 6 }, /SOCKS/],
    [{ mode: 'manual', http: 'proxy:80', noProxy: 'a'.repeat(5000) }, /quá dài/],
  ])('cấu hình sai %j thì báo lỗi và không lưu', async (body, message) => {
    const port = await start({ mode: 'none' });
    const reply = await save(port, body);
    expect(reply.status).toBe(400);
    expect(JSON.parse(reply.text).detail).toMatch(message);
    expect(saved()).toBeNull();
  });

  it('thân yêu cầu không phải JSON hoặc quá lớn thì bị từ chối', async () => {
    const port = await start({ mode: 'none' });
    const put = (body: string) => call(port, { method: 'PUT', path: '/_gateway/api/proxy', headers: own(port), body });
    expect((await put('{"mode":')).status).toBe(400);
    expect((await put(JSON.stringify({ mode: 'none', thua: 'a'.repeat(40_000) }))).status).toBe(413);
    expect(saved()).toBeNull();
  });

  it('thử kết nối dùng cấu hình đang nhập mà không lưu', async () => {
    const current = await fakeProxy('cu');
    const candidate = await fakeProxy('thu');
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await close(dead);
    const port = await start({ mode: 'manual', http: current.address });
    const attempt = async (address: string) => JSON.parse((await call(port, {
      method: 'POST', path: '/_gateway/api/proxy/test', headers: own(port), body: JSON.stringify({ mode: 'manual', http: address }),
    })).text);

    expect(await attempt(`127.0.0.1:${deadPort}`)).toMatchObject({ ok: false, code: 'PROXY_UNREACHABLE' });
    expect(await attempt(candidate.address)).toMatchObject({ ok: true, status: 200 });
    expect(candidate.auth).toHaveLength(1);
    expect(saved()).toBeNull();
    expect(await viaApi(port)).toEqual({ qua: 'cu' });
  });

  it('tệp cấu hình hỏng thì dùng cấu hình ban đầu chứ không làm cổng ngừng chạy', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"mode":"manual","http":');
    const port = await start({ mode: 'manual', http: '127.0.0.1:8080' });
    expect(await read(port)).toMatchObject({ saved: false, settings: { http: '127.0.0.1:8080' } });
  });

  it('trang ứng dụng được đánh dấu để hiện liên kết cài đặt', async () => {
    const withStore = await start({ mode: 'none' });
    expect((await call(withStore, { path: '/' })).text).toContain('<meta name="audit-bgs-gateway" content="settings"></head>');
    const without = await start({ mode: 'none' }, { configStore: undefined });
    expect((await call(without, { path: '/' })).text).not.toContain('audit-bgs-gateway');
  });
});
