/**
 * Bảo vệ yêu cầu HTTP: nguồn gốc được phép, chặn ghi bằng cookie từ nguồn lạ, CSP của API, đo thời gian yêu cầu, giữ chỗ khoá trạng thái trong lúc xử lý, và xác thực cron.
 */
import { FastifyRequest } from 'fastify';
import { requestMeasurements } from './metrics';
import { cookieValue, resolveRequestSession } from './auth-session';
import { HttpProblem } from '../http/problem';
import { CSRF_COOKIE } from './auth-cookies';
import crypto from 'node:crypto';
import { UserProfile } from '../../../shared/contracts';
import { appState } from './state';

/** Hai đường dẫn cron của Vercel. Khai báo một chỗ để `publicPaths` ở app.ts và route dùng chung. */
export const internalSlaPath = '/api/v1/internal/sla/run';
export const internalOutboxPath = '/api/v1/internal/outbox/run';

// Register plugins
export const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);

/**
 * Header bảo mật cho mọi phản hồi của API.
 *
 * Lưu ý về phạm vi: trên Vercel, tài liệu SPA được phục vụ tĩnh qua rewrite `/(.*) -> /index.html`
 * và KHÔNG đi qua Fastify, nên bộ header tương ứng cho trang web nằm ở `vercel.json`. Hook này lo
 * phần API: đáng kể nhất là luồng minh chứng và tệp HTML báo cáo, hai nơi nội dung do người dùng
 * cấp được trả về từ chính origin của ứng dụng.
 */
export const API_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // Tệp HTML báo cáo tự chứa toàn bộ CSS trong thẻ <style> nội tuyến và không nạp gì từ bên ngoài.
  "img-src 'self' data:",
  "style-src 'unsafe-inline'",
].join('; ');

export const requestStartedAt = new Map<string, number>();

export const REQUEST_MEASUREMENT_LIMIT = 500;

export function recordRequestMeasurement(request: FastifyRequest, statusCode: number): void {
  const startedAt = requestStartedAt.get(request.id);
  requestStartedAt.delete(request.id);
  if (!startedAt || !request.url.startsWith('/api/')) return;
  requestMeasurements.push({ durationMs: Math.max(0, Date.now() - startedAt), statusCode, path: request.url.split('?')[0] });
  if (requestMeasurements.length > REQUEST_MEASUREMENT_LIMIT) requestMeasurements.splice(0, requestMeasurements.length - REQUEST_MEASUREMENT_LIMIT);
}

export const unsafeHttpMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const CSRF_HEADER = 'x-csrf-token';

export function hasBrowserSessionCookie(request: FastifyRequest): boolean {
  return Boolean(
    cookieValue(request, 'audit_bgs_session')
    || cookieValue(request, 'audit_bgs_supabase_access')
    || cookieValue(request, 'audit_bgs_supabase_refresh'),
  );
}

/**
 * Trên Vercel giao diện và API dùng chung một tên miền (`/api/*` được rewrite về function) và mỗi
 * bản preview lại mang một tên miền khác. Nếu chỉ đối chiếu với CORS_ALLOWED_ORIGINS thì chỉ cần
 * biến môi trường thiếu đúng tên miền đang chạy là mọi thao tác ghi từ trình duyệt bị chặn 403,
 * kể cả khi yêu cầu xuất phát từ chính trang web đó. Một Origin trùng host của chính yêu cầu là
 * same-origin nên không thể là nguồn CSRF: trình duyệt không cho trang khác giả mạo Origin, còn
 * host chỉ lấy theo x-forwarded-host khi trustProxy đã bật (Vercel/TRUST_PROXY).
 */
export function isTrustedWriteOrigin(request: FastifyRequest, origin: string): boolean {
  if (allowedOrigins.includes(origin)) return true;
  return origin === `${request.protocol}://${request.host}`;
}

export function assertTrustedOriginForCookieWrite(request: FastifyRequest): void {
  if (!unsafeHttpMethods.has(request.method) || !hasBrowserSessionCookie(request)) return;

  const origin = request.headers.origin;
  if (typeof origin !== 'string' || !isTrustedWriteOrigin(request, origin)) {
    throw new HttpProblem(
      403,
      'CSRF_ORIGIN_REJECTED',
      'Nguồn yêu cầu không hợp lệ',
      'Yêu cầu thay đổi dữ liệu từ phiên trình duyệt phải đến từ ứng dụng đã được cấu hình.',
    );
  }

  const cookieToken = cookieValue(request, CSRF_COOKIE);
  const requestToken = request.headers[CSRF_HEADER];
  if (typeof requestToken !== 'string' || !cookieToken) {
    throw new HttpProblem(403, 'CSRF_TOKEN_REQUIRED', 'Thiếu mã bảo vệ yêu cầu', 'Hãy tải lại trang rồi thử lại thao tác.');
  }

  const expected = Buffer.from(cookieToken, 'utf8');
  const received = Buffer.from(requestToken, 'utf8');
  if (expected.length === 0 || expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    throw new HttpProblem(403, 'CSRF_TOKEN_INVALID', 'Mã bảo vệ yêu cầu không hợp lệ', 'Hãy tải lại trang rồi thử lại thao tác.');
  }
}

export const runtimeRequestReleases = new WeakMap<FastifyRequest, () => void>();

export function releaseRuntimeRequest(request: FastifyRequest): void {
  const release = runtimeRequestReleases.get(request);
  runtimeRequestReleases.delete(request);
  release?.();
}

/** Xác định người gọi có phải quản trị viên đã đăng nhập không, mà không ném lỗi khi chưa đăng nhập. */
export async function optionalAdminViewer(request: FastifyRequest): Promise<UserProfile | undefined> {
  const session = await resolveRequestSession(request);
  if (!session) return undefined;
  const user = appState.appUsers.find(item => item.id === session.userId && item.isActive);
  return user?.roles.includes('ADMIN') ? user : undefined;
}

export function requireCronAuthorization(request: FastifyRequest): void {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    throw new HttpProblem(503, 'CRON_NOT_CONFIGURED', 'Cron SLA chưa được cấu hình', 'Máy chủ chưa có CRON_SECRET.');
  }

  const expected = Buffer.from(`Bearer ${secret}`, 'utf8');
  const received = Buffer.from(request.headers.authorization ?? '', 'utf8');
  const authorized = expected.length === received.length && crypto.timingSafeEqual(expected, received);
  if (!authorized) {
    throw new HttpProblem(401, 'CRON_AUTH_REQUIRED', 'Không thể xác thực cron', 'Authorization Bearer không hợp lệ.');
  }
}

