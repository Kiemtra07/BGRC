import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway, localizeCookie, type Gateway, type GatewayOptions } from '../../server/src/gateway/gateway';
import { createPacEvaluator } from '../../server/src/gateway/pac';
import { ReadCache } from '../../server/src/gateway/read-cache';
import { ProxySetupError } from '../../server/src/gateway/proxy-settings';

/**
 * Cổng nội bộ chạy thật trên cổng ngẫu nhiên, nối tới một "bản web" giả cũng chạy thật. Không có
 * lời gọi nào ra ngoài máy này.
 */

interface Reply { status: number; headers: http.IncomingHttpHeaders; text: string }

function call(port: number, options: { method?: string; path: string; headers?: http.OutgoingHttpHeaders; body?: Buffer | string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers: options.headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

function listen(server: http.Server): Promise<number> {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

const close = (server: http.Server) => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });

let remote: http.Server;
let remotePort = 0;
let remoteHits = 0;
let staticDir = '';
const opened: Gateway[] = [];

async function gatewayFor(options: Partial<GatewayOptions> = {}): Promise<{ gateway: Gateway; port: number }> {
  const gateway = createGateway({ remoteUrl: `http://127.0.0.1:${remotePort}`, staticDir, ...options });
  const port = (await gateway.start(0)).port;
  opened.push(gateway);
  return { gateway, port };
}

beforeAll(async () => {
  staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-ui-'));
  fs.mkdirSync(path.join(staticDir, 'assets'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Giao diện thử</title>');
  fs.writeFileSync(path.join(staticDir, 'assets', 'app-abc123.js'), 'console.log("app")');
  fs.writeFileSync(path.join(path.dirname(staticDir), 'gateway-secret.txt'), 'không được lộ');

  remote = http.createServer((req, res) => {
    remoteHits += 1;
    if (req.url === '/api/v1/echo') {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          method: req.method, host: req.headers.host, origin: req.headers.origin ?? null, referer: req.headers.referer ?? null,
          cookie: req.headers.cookie ?? null, csrf: req.headers['x-csrf-token'] ?? null, bytes: Buffer.concat(chunks).length,
        }));
      });
      return;
    }
    if (req.url === '/api/v1/auth/login') {
      res.setHeader('set-cookie', [
        'audit_bgs_session=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure',
        'audit_bgs_csrf=xyz; Path=/; SameSite=Lax; Max-Age=28800; Domain=bgrc.example.vn; Secure',
      ]);
      res.end('{"ok":true}');
      return;
    }
    if (req.url === '/api/v1/go') {
      res.writeHead(302, { location: `http://127.0.0.1:${remotePort}/api/v1/echo` });
      res.end();
      return;
    }
    if (req.url === '/api/v1/slow') return; // không bao giờ trả lời
    res.statusCode = 404;
    res.end('{"code":"NOT_FOUND"}');
  });
  remotePort = await listen(remote);
});

afterAll(async () => {
  for (const gateway of opened) await gateway.stop();
  await close(remote);
  fs.rmSync(staticDir, { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(staticDir), 'gateway-secret.txt'), { force: true });
});

describe('phục vụ giao diện', () => {
  it('trả index.html cho màn hình của ứng dụng và tệp tĩnh cho phần còn lại', async () => {
    const { port } = await gatewayFor();
    const screen = await call(port, { path: '/ho-so/find-001', headers: { host: `localhost:${port}` } });
    expect(screen.status).toBe(200);
    expect(screen.text).toContain('Giao diện thử');
    expect(screen.headers['cache-control']).toBe('no-cache');
    expect(screen.headers['x-frame-options']).toBe('DENY');
    expect(screen.headers['content-security-policy']).toContain("default-src 'none'");

    const asset = await call(port, { path: '/assets/app-abc123.js', headers: { host: `localhost:${port}` } });
    expect(asset.status).toBe(200);
    expect(asset.headers['content-type']).toContain('text/javascript');
    expect(asset.headers['cache-control']).toContain('immutable');
  });

  it('tệp có phần mở rộng mà không có thật thì 404 chứ không trả index.html', async () => {
    const { port } = await gatewayFor();
    const reply = await call(port, { path: '/assets/khong-co.js', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(404);
    expect(JSON.parse(reply.text).code).toBe('GATEWAY_FILE_NOT_FOUND');
  });

  it('không cho đọc tệp ngoài thư mục giao diện', async () => {
    const { port } = await gatewayFor();
    // Dấu chấm mã hóa bị trình phân tích địa chỉ gộp trước, dấu gạch chéo mã hóa thì lọt tới bước giải mã.
    for (const [requested, expected] of [['/%2e%2e/gateway-secret.txt', 404], ['/..%2fgateway-secret.txt', 403], ['/assets/..%2f..%2fgateway-secret.txt', 403]] as const) {
      const reply = await call(port, { path: requested, headers: { host: `localhost:${port}` } });
      expect(reply.status, requested).toBe(expected);
      expect(reply.text).not.toContain('không được lộ');
    }
  });

  it('chưa dựng giao diện thì nói rõ cách dựng', async () => {
    const { port } = await gatewayFor({ staticDir: undefined });
    const reply = await call(port, { path: '/', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(404);
    expect(JSON.parse(reply.text).detail).toContain('vite build');
  });
});

describe('chuyển tiếp /api sang bản web', () => {
  it('đổi Host, Origin và Referer sang của bản web, giữ cookie và mã CSRF', async () => {
    const { port } = await gatewayFor();
    const own = `http://localhost:${port}`;
    const reply = await call(port, {
      method: 'POST', path: '/api/v1/echo',
      headers: { host: `localhost:${port}`, origin: own, referer: `${own}/ho-so/1`, cookie: 'audit_bgs_session=abc', 'x-csrf-token': 'tok', 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    const seen = JSON.parse(reply.text);
    expect(reply.status).toBe(200);
    expect(seen).toMatchObject({ method: 'POST', host: `127.0.0.1:${remotePort}`, origin: `http://127.0.0.1:${remotePort}`, cookie: 'audit_bgs_session=abc', csrf: 'tok', bytes: 7 });
    expect(seen.referer).toBe(`http://127.0.0.1:${remotePort}/ho-so/1`);
  });

  it('chuyển cả thân yêu cầu lớn theo dạng luồng', async () => {
    const { port } = await gatewayFor();
    const reply = await call(port, { method: 'POST', path: '/api/v1/echo', headers: { host: `localhost:${port}` }, body: Buffer.alloc(3 * 1024 * 1024, 7) });
    expect(JSON.parse(reply.text).bytes).toBe(3 * 1024 * 1024);
  });

  it('bỏ Secure và Domain khỏi cookie để trình duyệt giữ được trên localhost', async () => {
    const { port } = await gatewayFor();
    const reply = await call(port, { method: 'POST', path: '/api/v1/auth/login', headers: { host: `localhost:${port}` }, body: '{}' });
    const cookies = reply.headers['set-cookie'] ?? [];
    expect(cookies).toEqual([
      'audit_bgs_session=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800',
      'audit_bgs_csrf=xyz; Path=/; SameSite=Lax; Max-Age=28800',
    ]);
    expect(localizeCookie('a=b; Secure; domain=x.vn; HttpOnly')).toBe('a=b; HttpOnly');
  });

  it('đưa chuyển hướng của bản web về lại cổng này', async () => {
    const { port } = await gatewayFor();
    const reply = await call(port, { path: '/api/v1/go', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(`http://localhost:${port}/api/v1/echo`);
  });

  it('chuyển nguyên mã lỗi của bản web', async () => {
    const { port } = await gatewayFor();
    const reply = await call(port, { path: '/api/v1/khong-co', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(404);
    expect(JSON.parse(reply.text).code).toBe('NOT_FOUND');
  });
});

describe('bảo vệ cổng khỏi trang khác', () => {
  it('trang lạ gọi vào bị chặn và bản web không nhận được gì', async () => {
    const { port } = await gatewayFor();
    const before = remoteHits;
    const forged = await call(port, { method: 'POST', path: '/api/v1/echo', headers: { host: `localhost:${port}`, origin: 'http://evil.example' }, body: '{}' });
    expect(forged.status).toBe(403);
    expect(JSON.parse(forged.text).code).toBe('GATEWAY_ORIGIN_REJECTED');
    const crossSite = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}`, 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
    expect(remoteHits).toBe(before);
  });

  it('tên miền lạ trỏ về máy này bị từ chối (DNS rebinding)', async () => {
    const { port } = await gatewayFor();
    const before = remoteHits;
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: 'evil.example' } });
    expect(reply.status).toBe(421);
    expect(remoteHits).toBe(before);
  });

  it('chỉ nghe trên 127.0.0.1', async () => {
    const { gateway } = await gatewayFor();
    expect((gateway.server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('từ chối địa chỉ bản web không an toàn hoặc có đường dẫn', () => {
    expect(() => createGateway({ remoteUrl: 'http://bgrc.example.vn' })).toThrow(/https/);
    expect(() => createGateway({ remoteUrl: 'https://bgrc.example.vn/api' })).toThrow(/đường dẫn/);
  });
});

describe('khi không nối được bản web', () => {
  it('bản web tắt thì báo lỗi có mã và câu giải thích', async () => {
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await close(dead);
    const { port } = await gatewayFor({ remoteUrl: `http://127.0.0.1:${deadPort}` });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(502);
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'REMOTE_UNREACHABLE', title: 'Không kết nối được bản web' });
  });

  it('bản web im lặng quá hạn thì trả 504', async () => {
    const { port } = await gatewayFor({ timeoutMs: 250 });
    const reply = await call(port, { path: '/api/v1/slow', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(504);
    expect(JSON.parse(reply.text).code).toBe('REMOTE_TIMEOUT');
  });
});

describe('đi qua proxy', () => {
  /** Proxy giả: ghi lại điều nhận được. Với HTTP thường nó tự trả lời thay bản web. */
  function fakeProxy(connectReply?: { status: number; headers?: Record<string, string> }) {
    const seen = { requests: [] as Array<{ url: string; auth?: string; host?: string }>, connects: [] as Array<{ authority: string; auth?: string }> };
    const server = http.createServer((req, res) => {
      seen.requests.push({ url: req.url ?? '', auth: req.headers['proxy-authorization'] as string | undefined, host: req.headers.host });
      res.setHeader('content-type', 'application/json');
      res.end('{"qua":"proxy"}');
    });
    server.on('connect', (req, socket) => {
      seen.connects.push({ authority: req.url ?? '', auth: req.headers['proxy-authorization'] as string | undefined });
      const reply = connectReply ?? { status: 502 };
      const headers = Object.entries(reply.headers ?? {}).map(([name, value]) => `${name}: ${value}\r\n`).join('');
      socket.end(`HTTP/1.1 ${reply.status} Proxy Says\r\n${headers}\r\n`);
    });
    return { server, seen };
  }

  it('HTTP thường: gửi địa chỉ đầy đủ tới proxy kèm tên đăng nhập đã điền', async () => {
    const proxy = fakeProxy();
    const proxyPort = await listen(proxy.server);
    const { port } = await gatewayFor({
      remoteUrl: 'http://bgrc.example.vn', allowInsecureRemote: true,
      proxy: { mode: 'manual', http: `127.0.0.1:${proxyPort}`, username: 'an', password: 'bi mat' },
    });
    const reply = await call(port, { path: '/api/v1/echo?x=1', headers: { host: `localhost:${port}` } });
    await close(proxy.server);
    expect(JSON.parse(reply.text)).toEqual({ qua: 'proxy' });
    expect(proxy.seen.requests).toEqual([{ url: 'http://bgrc.example.vn/api/v1/echo?x=1', auth: `Basic ${Buffer.from('an:bi mat').toString('base64')}`, host: 'bgrc.example.vn' }]);
  });

  it('máy trong danh sách ngoại lệ đi thẳng, không qua proxy', async () => {
    const proxy = fakeProxy();
    const proxyPort = await listen(proxy.server);
    const { port } = await gatewayFor({ proxy: { mode: 'manual', http: `127.0.0.1:${proxyPort}` } });
    const reply = await call(port, { path: '/api/v1/khong-co', headers: { host: `localhost:${port}` } });
    await close(proxy.server);
    expect(reply.status).toBe(404);
    expect(proxy.seen.requests).toEqual([]);
  });

  it('HTTPS: mở đường hầm CONNECT tới đúng host:443 kèm tên đăng nhập', async () => {
    const proxy = fakeProxy({ status: 403 });
    const proxyPort = await listen(proxy.server);
    const { port } = await gatewayFor({
      remoteUrl: 'https://bgrc.example.vn',
      proxy: { mode: 'manual', http: `127.0.0.1:${proxyPort}`, username: 'an', password: 'x' },
    });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    await close(proxy.server);
    expect(proxy.seen.connects).toEqual([{ authority: 'bgrc.example.vn:443', auth: `Basic ${Buffer.from('an:x').toString('base64')}` }]);
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'PROXY_REFUSED' });
  });

  it('proxy đòi đăng nhập NTLM thì nói thẳng là chưa hỗ trợ', async () => {
    const proxy = fakeProxy({ status: 407, headers: { 'Proxy-Authenticate': 'NTLM' } });
    const proxyPort = await listen(proxy.server);
    const { port } = await gatewayFor({ remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'manual', http: `127.0.0.1:${proxyPort}` } });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    await close(proxy.server);
    expect(reply.status).toBe(502);
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'PROXY_AUTH_UNSUPPORTED' });
  });

  it('proxy đòi đăng nhập Basic thì báo thiếu hoặc sai thông tin', async () => {
    const proxy = fakeProxy({ status: 407, headers: { 'Proxy-Authenticate': 'Basic realm="congty"' } });
    const proxyPort = await listen(proxy.server);
    const { port } = await gatewayFor({ remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'manual', http: `127.0.0.1:${proxyPort}` } });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    await close(proxy.server);
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'PROXY_AUTH_REQUIRED' });
  });

  it('proxy tắt thì báo không nối được proxy chứ không nói nhầm là bản web hỏng', async () => {
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await close(dead);
    const { port } = await gatewayFor({ remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'manual', http: `127.0.0.1:${deadPort}` } });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'PROXY_UNREACHABLE' });
  });

  it('tệp PAC chọn proxy theo địa chỉ, tuyến đầu hỏng thì thử tuyến kế tiếp', async () => {
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await close(dead);
    const proxy = fakeProxy();
    const proxyPort = await listen(proxy.server);
    const pacText = `function FindProxyForURL(url, host) { return 'PROXY 127.0.0.1:${deadPort}; PROXY 127.0.0.1:${proxyPort}; DIRECT'; }`;
    const { port } = await gatewayFor({
      remoteUrl: 'http://bgrc.example.vn', allowInsecureRemote: true,
      proxy: { mode: 'pac', pacUrl: 'http://wpad.test/proxy.pac' },
      proxyDeps: { evaluatePac: createPacEvaluator({ fetchSource: async () => pacText }) },
    });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    await close(proxy.server);
    expect(JSON.parse(reply.text)).toEqual({ qua: 'proxy' });
    expect(proxy.seen.requests).toHaveLength(1);
  });

  it('hệ thống dùng PAC mà tệp không tải được thì báo lỗi PAC, không đi thẳng âm thầm', async () => {
    const { port } = await gatewayFor({
      remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'system' },
      proxyDeps: {
        readSystem: () => ({ pacUrl: 'http://wpad.congty.vn/proxy.pac', source: 'registry' }),
        evaluatePac: createPacEvaluator({ fetchSource: async () => { throw new ProxySetupError('PROXY_PAC_FAILED', 'Không tải được tệp PAC.'); } }),
      },
    });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    expect(reply.status).toBe(502);
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'PROXY_PAC_FAILED' });
  });

  it('SOCKS5: proxy phân giải tên máy và chuyển yêu cầu tới bản web thật', async () => {
    const asked: string[] = [];
    const socks = net.createServer(client => {
      let buffer = Buffer.alloc(0);
      let stage = 0;
      client.on('error', () => undefined);
      client.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        if (stage === 0 && buffer.length >= 3) { client.write(Buffer.from([5, 0])); buffer = buffer.subarray(3); stage = 1; }
        if (stage === 1 && buffer.length >= 5 && buffer.length >= 7 + buffer[4]) {
          asked.push(buffer.subarray(5, 5 + buffer[4]).toString());
          buffer = Buffer.alloc(0);
          stage = 2;
          const upstream = net.connect(remotePort, '127.0.0.1', () => client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])));
          upstream.on('error', () => client.destroy());
          client.on('close', () => upstream.destroy());
          upstream.pipe(client);
          client.on('data', more => { if (stage === 2) upstream.write(more); });
        }
      });
    });
    const socksPort = await listen(socks as unknown as http.Server);
    const { port } = await gatewayFor({
      remoteUrl: 'http://bgrc.example.vn', allowInsecureRemote: true,
      proxy: { mode: 'manual', socks: `127.0.0.1:${socksPort}` },
    });
    const reply = await call(port, { method: 'POST', path: '/api/v1/echo', headers: { host: `localhost:${port}`, 'content-type': 'application/json' }, body: '{"a":1}' });
    await new Promise<void>(resolve => { socks.close(() => resolve()); socks.closeAllConnections?.(); });
    expect(JSON.parse(reply.text)).toMatchObject({ method: 'POST', host: 'bgrc.example.vn', bytes: 7 });
    expect(asked).toEqual(['bgrc.example.vn']);
  });

  it('SOCKS tắt thì báo không nối được proxy', async () => {
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await close(dead);
    const { port } = await gatewayFor({ remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'manual', socks: `127.0.0.1:${deadPort}` } });
    const reply = await call(port, { path: '/api/v1/echo', headers: { host: `localhost:${port}` } });
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'PROXY_UNREACHABLE' });
  });

  it('trang trạng thái cho biết đang nối tới đâu và đi ra mạng bằng cách nào', async () => {
    const { port } = await gatewayFor({ remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'manual', http: 'p.congty.vn:8080' } });
    const reply = await call(port, { path: '/_gateway/status', headers: { host: `localhost:${port}` } });
    expect(JSON.parse(reply.text)).toEqual({ remote: 'https://bgrc.example.vn', network: 'qua proxy HTTP p.congty.vn:8080 (tự điền)', offlineCache: false });
  });

  it('trang trạng thái báo cấu hình proxy sai bằng câu chữ thay vì lỗi', async () => {
    const { port } = await gatewayFor({ remoteUrl: 'https://bgrc.example.vn', proxy: { mode: 'manual', http: 'ftp://p:21' } });
    const reply = await call(port, { path: '/_gateway/status', headers: { host: `localhost:${port}` } });
    expect(JSON.parse(reply.text).network).toMatch(/chưa được hỗ trợ/);
  });
});

describe('xem ngoại tuyến bằng bản đã lưu', () => {
  type Mode = 'up' | 'unavailable' | 'not-found';
  let mode: Mode = 'up';
  let version = 1;
  let web: http.Server;
  let webPort = 0;
  let cacheDir = '';
  const cookie = (token: string) => ({ cookie: `audit_bgs_session=${token}` });

  const waitForCacheFile = async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const files = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir, { recursive: true }).filter(name => String(name).endsWith('.bin')) : [];
      if (files.length > 0) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Bản đã lưu chưa được ghi ra đĩa.');
  };

  beforeAll(async () => {
    web = http.createServer((req, res) => {
      if (mode === 'unavailable') { res.statusCode = 503; res.end('{"code":"DOWN"}'); return; }
      if (mode === 'not-found') { res.statusCode = 404; res.setHeader('content-type', 'application/json'); res.end('{"code":"FINDING_NOT_FOUND"}'); return; }
      if (req.url === '/api/v1/auth/logout') { res.statusCode = 204; res.end(); return; }
      if (req.url === '/api/v1/auth/login') { res.setHeader('set-cookie', 'audit_bgs_session=phien-moi; Path=/; HttpOnly'); res.setHeader('content-type', 'application/json'); res.end('{"user":{"id":"user-an","fullName":"An"}}'); return; }
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ path: req.url, version }));
    });
    webPort = await listen(web);
  });

  afterAll(async () => { await close(web); });

  const open = async () => {
    mode = 'up';
    version = 1;
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-offline-'));
    return gatewayFor({ remoteUrl: `http://127.0.0.1:${webPort}`, cache: new ReadCache({ dir: cacheDir }) });
  };
  const get = (port: number, url: string, headers: http.OutgoingHttpHeaders = {}) => call(port, { path: url, headers: { host: `localhost:${port}`, ...headers } });

  it('lần đọc bình thường đi thẳng lên bản web, chưa có dấu "đã lưu"', async () => {
    const { port } = await open();
    const reply = await get(port, '/api/v1/findings?page=1', cookie('phien-a'));
    expect(reply.status).toBe(200);
    expect(reply.headers['x-gateway-cache']).toBeUndefined();
    expect(JSON.parse(reply.text)).toEqual({ path: '/api/v1/findings?page=1', version: 1 });
  });

  it('bản web ngừng trả lời (503) thì trả bản đã lưu của lần xem trước, kèm giờ lưu', async () => {
    const { port } = await open();
    await get(port, '/api/v1/findings?page=1', cookie('phien-a'));
    await waitForCacheFile();
    mode = 'unavailable';
    const stale = await get(port, '/api/v1/findings?page=1', cookie('phien-a'));
    expect(stale.status).toBe(200);
    expect(stale.headers['x-gateway-cache']).toBe('stale');
    expect(Date.parse(String(stale.headers['x-gateway-cached-at']))).not.toBeNaN();
    expect(JSON.parse(stale.text)).toEqual({ path: '/api/v1/findings?page=1', version: 1 });
  });

  it('bản web tắt hẳn thì cũng trả bản đã lưu', async () => {
    const { port } = await open();
    await get(port, '/api/v1/me', cookie('phien-a'));
    await waitForCacheFile();
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await close(dead);
    const offline = await gatewayFor({ remoteUrl: `http://127.0.0.1:${deadPort}`, cache: new ReadCache({ dir: cacheDir }) });
    const reply = await get(offline.port, '/api/v1/me', cookie('phien-a'));
    expect(reply.headers['x-gateway-cache']).toBe('stale');
    expect(JSON.parse(reply.text).path).toBe('/api/v1/me');
  });

  it('chưa từng xem màn đó thì vẫn báo lỗi mất kết nối như cũ', async () => {
    const { port } = await open();
    await get(port, '/api/v1/findings?page=1', cookie('phien-a'));
    await waitForCacheFile();
    mode = 'unavailable';
    expect((await get(port, '/api/v1/findings?page=2', cookie('phien-a'))).status).toBe(503);
  });

  it('phiên khác hoặc chưa đăng nhập không được xem bản đã lưu của người khác', async () => {
    const { port } = await open();
    await get(port, '/api/v1/findings?page=1', cookie('phien-a'));
    await waitForCacheFile();
    mode = 'unavailable';
    expect((await get(port, '/api/v1/findings?page=1', cookie('phien-b'))).status).toBe(503);
    expect((await get(port, '/api/v1/findings?page=1')).status).toBe(503);
  });

  it('bản web trả lỗi nghiệp vụ (404) thì chuyển nguyên lỗi đó, không thay bằng bản cũ', async () => {
    const { port } = await open();
    await get(port, '/api/v1/findings/find-001', cookie('phien-a'));
    await waitForCacheFile();
    mode = 'not-found';
    const reply = await get(port, '/api/v1/findings/find-001', cookie('phien-a'));
    expect(reply.status).toBe(404);
    expect(reply.headers['x-gateway-cache']).toBeUndefined();
  });

  it('không đệm màn quản trị, nháp hay lệnh ghi', async () => {
    const { port } = await open();
    await get(port, '/api/v1/admin/users', cookie('phien-a'));
    await get(port, '/api/v1/me/drafts/grid-explanations', cookie('phien-a'));
    await call(port, { method: 'POST', path: '/api/v1/findings', headers: { host: `localhost:${port}`, ...cookie('phien-a'), 'content-type': 'application/json' }, body: '{}' });
    await new Promise(resolve => setTimeout(resolve, 150));
    const files = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir, { recursive: true }).filter(name => String(name).endsWith('.bin')) : [];
    expect(files).toHaveLength(0);
  });

  it('đăng xuất xóa bản đã lưu của phiên đó', async () => {
    const { port } = await open();
    await get(port, '/api/v1/me', cookie('phien-a'));
    await waitForCacheFile();
    await call(port, { method: 'POST', path: '/api/v1/auth/logout', headers: { host: `localhost:${port}`, ...cookie('phien-a') } });
    await new Promise(resolve => setTimeout(resolve, 100));
    mode = 'unavailable';
    expect((await get(port, '/api/v1/me', cookie('phien-a'))).status).toBe(503);
  });

  it('đăng nhập mới (mã phiên mới) xóa bản đã lưu của phiên cũ', async () => {
    const { port } = await open();
    await get(port, '/api/v1/me', cookie('phien-cu'));
    await waitForCacheFile();
    await call(port, { method: 'POST', path: '/api/v1/auth/login', headers: { host: `localhost:${port}`, 'content-type': 'application/json' }, body: '{}' });
    await new Promise(resolve => setTimeout(resolve, 100));
    mode = 'unavailable';
    expect((await get(port, '/api/v1/me', cookie('phien-cu'))).status).toBe(503);
  });

  it('đăng nhập xong là có sẵn bản của /me, nên tải lại lúc mất mạng vẫn vào được', async () => {
    const { port } = await open();
    await call(port, { method: 'POST', path: '/api/v1/auth/login', headers: { host: `localhost:${port}`, 'content-type': 'application/json' }, body: '{}' });
    await waitForCacheFile();
    mode = 'unavailable';
    const reply = await get(port, '/api/v1/me', cookie('phien-moi'));
    expect(reply.headers['x-gateway-cache']).toBe('stale');
    expect(JSON.parse(reply.text)).toEqual({ user: { id: 'user-an', fullName: 'An' } });
  });

  it('trang trạng thái cho biết bộ nhớ đệm đang bật hay tắt', async () => {
    const { port } = await open();
    expect(JSON.parse((await get(port, '/_gateway/status')).text).offlineCache).toBe(true);
    const plain = await gatewayFor();
    expect(JSON.parse((await get(plain.port, '/_gateway/status')).text).offlineCache).toBe(false);
  });
});
