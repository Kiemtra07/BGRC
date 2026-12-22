import type http from 'node:http';
import { UpstreamError } from './errors';
import type { ProxyConfigStore } from './proxy-config';
import { ProxySetupError, chooseRoutes, describeRoutes, type ProxyDeps, type ProxySettings } from './proxy-settings';
import { SECURITY_HEADERS, problem, sendJson } from './responses';
import { SETTINGS_PAGE, SETTINGS_SCRIPT } from './settings-page';
import { requestUpstream } from './upstream';

/**
 * Trang cài đặt proxy và API của nó, nằm dưới `/_gateway/`. Cổng tự phục vụ nên vẫn mở được khi proxy
 * sai và chưa đăng nhập. Mọi lệnh ghi phải đến từ chính trang này: trang web khác trong cùng trình
 * duyệt không được đổi đường ra mạng của cổng.
 */
export interface SettingsContext {
  remote: URL;
  store: ProxyConfigStore;
  /** Một dòng cho biết cổng đang đi ra mạng bằng cách nào. */
  network: () => Promise<string>;
  /** Gọi sau khi cấu hình đổi, để bỏ tệp PAC và kết quả tự dò đã nhớ. */
  onChange: () => void;
  makeDeps: () => ProxyDeps;
  timeoutMs: number;
}

const MAX_BODY = 16 * 1024;

function sendText(res: http.ServerResponse, contentType: string, body: string): void {
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(body);
}

const forbidden = (res: http.ServerResponse) => problem(res, 403, 'GATEWAY_ORIGIN_REJECTED', 'Nguồn yêu cầu không hợp lệ', 'Chỉ trang cài đặt của chính cổng này được gọi vào đây.');

/** Đọc thân JSON. Trả `undefined` sau khi đã tự báo lỗi. */
function readJson(req: http.IncomingMessage, res: http.ServerResponse): Promise<unknown> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.once('error', () => resolve(undefined));
    req.once('end', () => {
      if (size > MAX_BODY) {
        problem(res, 413, 'GATEWAY_BODY_TOO_LARGE', 'Nội dung quá lớn', 'Cấu hình gửi lên lớn hơn 16 KB.');
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        problem(res, 400, 'PROXY_FORM_INVALID', 'Cấu hình chưa hợp lệ', 'Nội dung gửi lên không phải JSON.');
        resolve(undefined);
      }
    });
  });
}

export function createSettingsHandler(context: SettingsContext) {
  const { remote, store } = context;

  const view = async (res: http.ServerResponse): Promise<void> => {
    const network = await context.network().catch(error => (error instanceof Error ? error.message : 'không rõ'));
    sendJson(res, { remote: remote.origin, network, ...store.view() });
  };

  /** Gọi thử đường kiểm tra sức khỏe của bản web bằng cấu hình đang nhập, không lưu. */
  const test = async (settings: ProxySettings) => {
    const started = Date.now();
    try {
      const target = new URL('/api/v1/health', remote);
      const routes = await chooseRoutes(target, settings, context.makeDeps());
      const reply = await requestUpstream(target, { method: 'GET', headers: { accept: 'application/json' } }, routes, Math.min(context.timeoutMs, 15_000));
      reply.resume();
      const status = reply.statusCode ?? 0;
      return { ok: status === 200, status, network: describeRoutes(routes), ms: Date.now() - started };
    } catch (error) {
      if (error instanceof ProxySetupError || error instanceof UpstreamError) return { ok: false, code: error.code, message: error.message };
      return { ok: false, code: 'REMOTE_UNREACHABLE', message: 'Có lỗi không rõ khi thử kết nối.' };
    }
  };

  const route = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> => {
    const method = req.method ?? 'GET';
    const reading = method === 'GET' || method === 'HEAD';

    if (url.pathname === '/_gateway/settings' && reading) return sendText(res, 'text/html; charset=utf-8', SETTINGS_PAGE);
    if (url.pathname === '/_gateway/settings.js' && reading) return sendText(res, 'text/javascript; charset=utf-8', SETTINGS_SCRIPT);

    const testing = url.pathname === '/_gateway/api/proxy/test';
    if (!testing && url.pathname !== '/_gateway/api/proxy') {
      return problem(res, 404, 'GATEWAY_NOT_FOUND', 'Không tìm thấy', 'Cổng nội bộ không có địa chỉ này.');
    }

    const ownOrigin = `http://${req.headers.host}`;
    const fetchSite = req.headers['sec-fetch-site'];
    if (reading && !testing) {
      if (fetchSite === 'cross-site' || (req.headers.origin !== undefined && req.headers.origin !== ownOrigin)) return forbidden(res);
      return view(res);
    }
    const allowed = testing ? ['POST'] : ['PUT', 'DELETE'];
    if (!allowed.includes(method)) return problem(res, 405, 'GATEWAY_METHOD_NOT_ALLOWED', 'Phương thức không được phép', 'Địa chỉ này không nhận phương thức đó.');
    // Trình duyệt luôn gửi Origin với lệnh ghi; thiếu hoặc khác nghĩa là không phải trang của cổng.
    if (req.headers.origin !== ownOrigin || (fetchSite !== undefined && fetchSite !== 'same-origin')) return forbidden(res);

    if (method === 'DELETE') {
      store.reset();
      context.onChange();
      return view(res);
    }
    // Bắt buộc JSON: biểu mẫu HTML của trang khác không gửi được kiểu này mà không hỏi trước.
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
      return problem(res, 415, 'GATEWAY_JSON_REQUIRED', 'Kiểu nội dung không hợp lệ', 'Cấu hình phải gửi dạng JSON.');
    }
    const body = await readJson(req, res);
    if (body === undefined) return;
    try {
      if (testing) return sendJson(res, await test(store.resolve(body).settings));
      store.save(body);
    } catch (error) {
      if (error instanceof ProxySetupError) return problem(res, 400, error.code, 'Cấu hình chưa hợp lệ', error.message);
      throw error;
    }
    context.onChange();
    return view(res);
  };

  return (req: http.IncomingMessage, res: http.ServerResponse, url: URL): void => {
    void route(req, res, url).catch(error => {
      problem(res, 500, 'GATEWAY_SETTINGS_FAILED', 'Không lưu được cài đặt', error instanceof Error ? error.message : 'Có lỗi không rõ.');
    });
  };
}
