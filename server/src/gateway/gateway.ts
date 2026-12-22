import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { UpstreamError } from './errors';
import { createPacDetector, createPacEvaluator } from './pac';
import type { ProxyConfigStore } from './proxy-config';
import { ProxySetupError, chooseRoutes, defaultSystemProxyReader, describeRoutes, type ProxyDeps, type ProxySettings } from './proxy-settings';
import { isCacheableRead, sessionTokenFromCookie, type ReadCache } from './read-cache';
import { SECURITY_HEADERS, problem, sendJson } from './responses';
import { createSettingsHandler } from './settings-routes';
import { requestUpstream } from './upstream';

/**
 * Cổng nội bộ của bản local: phục vụ giao diện đã dựng và chuyển mọi lời gọi `/api` sang bản web.
 * Người dùng đăng nhập bằng tài khoản thật của bản web, dữ liệu luôn là dữ liệu của bản web.
 * Trình duyệt chỉ nói chuyện với cổng này, nên cookie, CSRF và Origin của bản web vẫn đúng.
 */
export interface GatewayOptions {
  /** Địa chỉ bản web, ví dụ https://ten-mien.vercel.app (không kèm đường dẫn). */
  remoteUrl: string;
  /** Thư mục giao diện đã dựng (`dist`). Bỏ trống thì cổng chỉ chuyển tiếp `/api`. */
  staticDir?: string;
  proxy?: ProxySettings;
  /** Kho cấu hình proxy sửa được trên trang cài đặt. Có kho thì `proxy` không còn dùng. */
  configStore?: ProxyConfigStore;
  /** Thay phần đọc cấu hình hệ thống, chạy tệp PAC và tự dò WPAD. Dùng khi thử nghiệm. */
  proxyDeps?: Partial<ProxyDeps>;
  /** Bộ nhớ đệm đọc ngoại tuyến. Bỏ trống thì không đệm gì. */
  cache?: ReadCache;
  /** Chỉ dùng khi thử nghiệm: cho phép bản web chạy http ngoài máy này. */
  allowInsecureRemote?: boolean;
  timeoutMs?: number;
}

export interface Gateway {
  server: http.Server;
  remote: URL;
  /** Một dòng cho biết cổng đang đi ra mạng bằng cách nào (thẳng, proxy, PAC...). Ném ProxySetupError nếu cấu hình sai. */
  network(): Promise<string>;
  start(port: number): Promise<AddressInfo>;
  stop(): Promise<void>;
}

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};

function isLoopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost');
}

/** Cookie của bản web đặt cho https và tên miền của nó; ở máy này phải bỏ Secure và Domain thì trình duyệt mới giữ. */
export function localizeCookie(cookie: string): string {
  return cookie.split(';').map(part => part.trim()).filter(part => part && !/^secure$/i.test(part) && !/^domain=/i.test(part)).join('; ');
}

export function createGateway(options: GatewayOptions): Gateway {
  const remote = new URL(options.remoteUrl);
  if (remote.pathname !== '/' || remote.search || remote.hash) throw new Error('Địa chỉ bản web chỉ gồm tên miền, ví dụ https://ten-mien.vercel.app, không kèm đường dẫn.');
  if (remote.protocol !== 'https:' && !(remote.protocol === 'http:' && (isLoopback(remote.hostname) || options.allowInsecureRemote))) {
    throw new Error('Bản web phải chạy https. Chỉ máy này (localhost) được dùng http.');
  }
  const staticRoot = options.staticDir ? path.resolve(options.staticDir) : null;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const fixedProxy: ProxySettings = options.proxy ?? { mode: 'none' };
  /** Đọc lại mỗi lần dùng: trang cài đặt đổi được cấu hình khi cổng đang chạy. */
  const proxySettings = (): ProxySettings => options.configStore?.current() ?? fixedProxy;
  const makeDeps = (): ProxyDeps => ({
    readSystem: defaultSystemProxyReader(),
    evaluatePac: createPacEvaluator(),
    detectPacUrl: createPacDetector(),
    ...options.proxyDeps,
  });
  let proxyDeps = makeDeps();

  const forwardApi = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> => {
    const ownOrigin = `http://${req.headers.host}`;
    // Chặn trang khác gọi vào cổng này: sau khi đổi Origin sang của bản web, bản web không còn thấy nguồn thật.
    if (req.headers.origin !== undefined && req.headers.origin !== ownOrigin) {
      problem(res, 403, 'GATEWAY_ORIGIN_REJECTED', 'Nguồn yêu cầu không hợp lệ', 'Chỉ trang của chính ứng dụng này được gọi vào cổng nội bộ.');
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      problem(res, 403, 'GATEWAY_ORIGIN_REJECTED', 'Nguồn yêu cầu không hợp lệ', 'Chỉ trang của chính ứng dụng này được gọi vào cổng nội bộ.');
      return;
    }

    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(name)) headers[name] = value;
    }
    headers.host = remote.host;
    if (typeof req.headers.origin === 'string') headers.origin = remote.origin;
    if (typeof req.headers.referer === 'string') headers.referer = req.headers.referer.replace(ownOrigin, remote.origin);

    const target = new URL(`${url.pathname}${url.search}`, remote);
    // Đường dẫn bắt đầu bằng // sẽ bị hiểu là tên miền khác; cổng chỉ được nói chuyện với bản web đã khai.
    if (target.origin !== remote.origin) {
      problem(res, 400, 'GATEWAY_BAD_PATH', 'Đường dẫn không hợp lệ', 'Đường dẫn API không hợp lệ.');
      return;
    }
    const cache = options.cache;
    const token = sessionTokenFromCookie(req.headers.cookie);
    const cacheKey = `GET ${url.pathname}${url.search}`;
    const cacheable = Boolean(cache && token && isCacheableRead(req.method, url.pathname));
    /** Mất mạng hoặc bản web ngừng trả lời: trả bản đã lưu của lần xem gần nhất nếu có, kèm dấu để giao diện báo. */
    const serveStale = async (): Promise<boolean> => {
      if (!cache || !token || !cacheable) return false;
      const hit = await cache.get(token, cacheKey);
      if (!hit) return false;
      res.writeHead(hit.status, {
        'Content-Type': hit.contentType, 'Content-Length': hit.body.length, 'Cache-Control': 'no-store',
        'X-Gateway-Cache': 'stale', 'X-Gateway-Cached-At': hit.storedAt, ...SECURITY_HEADERS,
      });
      res.end(hit.body);
      return true;
    };

    let upstream: http.IncomingMessage;
    try {
      const routes = await chooseRoutes(target, proxySettings(), proxyDeps);
      const hasBody = !['GET', 'HEAD'].includes(req.method ?? 'GET');
      upstream = await requestUpstream(target, { method: req.method ?? 'GET', headers, body: hasBody ? req : undefined }, routes, timeoutMs);
    } catch (error) {
      if (error instanceof ProxySetupError) {
        problem(res, 502, error.code, 'Cấu hình proxy chưa dùng được', error.message);
      } else if (error instanceof UpstreamError) {
        if (await serveStale()) return;
        problem(res, error.status, error.code, 'Không kết nối được bản web', error.message);
      } else {
        problem(res, 502, 'REMOTE_UNREACHABLE', 'Không kết nối được bản web', 'Có lỗi không rõ khi nối tới bản web.');
      }
      return;
    }

    if (cacheable && [502, 503, 504].includes(upstream.statusCode ?? 0) && await serveStale()) { upstream.resume(); return; }

    const out: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (HOP_BY_HOP.has(name) || value === undefined) continue;
      if (name === 'set-cookie') out[name] = (value as string[]).map(localizeCookie);
      else if (name === 'location' && typeof value === 'string') out[name] = value.startsWith(remote.origin) ? value.replace(remote.origin, ownOrigin) : value;
      else out[name] = value;
    }
    res.writeHead(upstream.statusCode ?? 502, upstream.statusMessage, out);
    upstream.once('error', () => res.destroy());
    res.once('close', () => { if (!upstream.complete) upstream.destroy(); });
    if (cache) {
      const ok = (upstream.statusCode ?? 500) < 400;
      const contentType = String(upstream.headers['content-type'] ?? '');
      const issued = [upstream.headers['set-cookie']].flat().find(cookie => cookie?.startsWith('audit_bgs_session='));
      const fresh = issued?.slice('audit_bgs_session='.length).split(';')[0];
      if (token && ok && req.method === 'POST' && url.pathname === '/api/v1/auth/logout') void cache.dropSession(token).catch(() => undefined);
      if (ok && fresh) {
        // Phiên mới: bản đã lưu của phiên cũ không còn đọc được nữa nên bỏ đi.
        void cache.dropOtherSessions(fresh).catch(() => undefined);
        if (url.pathname === '/api/v1/auth/login' && /json/i.test(contentType)) {
          // Đăng nhập đã trả người dùng; lưu luôn thành bản của /me để tải lại lúc mất mạng vẫn vào được.
          const chunks: Buffer[] = [];
          let size = 0;
          upstream.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 64 * 1024) chunks.push(chunk); });
          upstream.once('end', () => {
            if (size > 64 * 1024 || !upstream.complete) return;
            try {
              const { user } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { user?: unknown };
              if (user && typeof user === 'object') void cache.put(fresh, 'GET /api/v1/me', { status: 200, contentType, body: Buffer.from(JSON.stringify({ user })) }).catch(() => undefined);
            } catch { /* Phản hồi không phải JSON người dùng: bỏ qua. */ }
          });
        }
      }
      if (token && cacheable && upstream.statusCode === 200 && /json/i.test(contentType) && !upstream.headers['set-cookie']) {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        upstream.on('data', (chunk: Buffer) => {
          if (tooLarge) return;
          size += chunk.length;
          if (size > cache.entryLimit) { tooLarge = true; chunks.length = 0; return; }
          chunks.push(chunk);
        });
        upstream.once('end', () => {
          if (!tooLarge && upstream.complete) void cache.put(token, cacheKey, { status: 200, contentType, body: Buffer.concat(chunks) }).catch(() => undefined);
        });
      }
    }
    upstream.pipe(res);
  };

  const serveStatic = (res: http.ServerResponse, url: URL): void => {
    if (!staticRoot) {
      problem(res, 404, 'GATEWAY_NO_UI', 'Chưa có giao diện', 'Chưa có thư mục giao diện đã dựng. Chạy "npx vite build" rồi khởi động lại cổng.');
      return;
    }
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname); } catch {
      problem(res, 400, 'GATEWAY_BAD_PATH', 'Đường dẫn không hợp lệ', 'Đường dẫn chứa ký tự không giải mã được.');
      return;
    }
    if (pathname.includes('\0')) { problem(res, 400, 'GATEWAY_BAD_PATH', 'Đường dẫn không hợp lệ', 'Đường dẫn chứa ký tự không hợp lệ.'); return; }

    let file = path.join(staticRoot, pathname);
    if (file !== staticRoot && !file.startsWith(`${staticRoot}${path.sep}`)) {
      problem(res, 403, 'GATEWAY_BAD_PATH', 'Đường dẫn không hợp lệ', 'Đường dẫn trỏ ra ngoài thư mục giao diện.');
      return;
    }
    let stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) { file = path.join(file, 'index.html'); stat = fs.statSync(file, { throwIfNoEntry: false }); }
    if (!stat?.isFile()) {
      // Địa chỉ có phần mở rộng là tệp thật bị thiếu; địa chỉ còn lại là màn hình của ứng dụng.
      if (path.extname(pathname)) { problem(res, 404, 'GATEWAY_FILE_NOT_FOUND', 'Không tìm thấy tệp', 'Tệp này không có trong bản giao diện đã dựng.'); return; }
      file = path.join(staticRoot, 'index.html');
      stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) { problem(res, 404, 'GATEWAY_NO_UI', 'Chưa có giao diện', 'Thiếu index.html. Chạy "npx vite build" rồi khởi động lại cổng.'); return; }
    }
    // Đánh dấu trang ứng dụng để giao diện biết đang chạy qua cổng và hiện liên kết cài đặt.
    if (settingsHandler && file === path.join(staticRoot, 'index.html')) {
      const page = Buffer.from(fs.readFileSync(file, 'utf8').replace('</head>', '<meta name="audit-bgs-gateway" content="settings"></head>'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': page.length, 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
      res.end(page);
      return;
    }
    const extension = path.extname(file).toLowerCase();
    const hashed = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, {
      'Content-Type': MIME[extension] ?? 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY_HEADERS,
    });
    fs.createReadStream(file).pipe(res);
  };

  /** Có thể ném ProxySetupError khi cấu hình proxy sai; trang trạng thái đổi lỗi đó thành câu chữ. */
  const describeNetwork = async (): Promise<string> => describeRoutes(await chooseRoutes(remote, proxySettings(), proxyDeps));

  const settingsHandler = options.configStore && createSettingsHandler({
    remote, store: options.configStore, network: describeNetwork, makeDeps, timeoutMs,
    onChange: () => { proxyDeps = makeDeps(); },
  });

  const handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    // Chặn tên miền lạ trỏ về máy này (DNS rebinding): cổng chỉ nhận lời gọi tới localhost.
    if (!LOCAL_HOST.test(req.headers.host ?? '')) {
      problem(res, 421, 'GATEWAY_HOST_REJECTED', 'Địa chỉ truy cập không hợp lệ', 'Cổng nội bộ chỉ nhận truy cập qua localhost.');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/_gateway/status') {
      void describeNetwork().catch(error => (error instanceof Error ? error.message : 'không rõ')).then(network => {
        sendJson(res, { remote: remote.origin, network, offlineCache: Boolean(options.cache) });
      });
      return;
    }
    if (url.pathname.startsWith('/_gateway/')) {
      if (settingsHandler) settingsHandler(req, res, url);
      else problem(res, 404, 'GATEWAY_NOT_FOUND', 'Không tìm thấy', 'Cổng nội bộ không có địa chỉ này.');
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      void forwardApi(req, res, url).catch(() => problem(res, 502, 'REMOTE_UNREACHABLE', 'Không kết nối được bản web', 'Có lỗi không rõ khi chuyển yêu cầu.'));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      problem(res, 405, 'GATEWAY_METHOD_NOT_ALLOWED', 'Phương thức không được phép', 'Phần giao diện chỉ nhận GET.');
      return;
    }
    serveStatic(res, url);
  };

  const server = http.createServer(handle);
  return {
    server,
    remote,
    network: describeNetwork,
    start: port => new Promise((resolve, reject) => {
      server.once('error', reject);
      // Chỉ nghe trên máy này: cổng giữ phiên đăng nhập của người dùng, không được mở ra mạng.
      server.listen(port, '127.0.0.1', () => resolve(server.address() as AddressInfo));
    }),
    stop: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
