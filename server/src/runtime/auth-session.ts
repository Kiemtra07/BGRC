/**
 * Phiên đăng nhập của yêu cầu, cookie và yêu cầu xác thực lại gần đây (step-up).
 */
import { FastifyRequest } from 'fastify';
import { AuthSessionRecord } from '../../../shared/contracts';
import { appState } from './state';
import { SupabaseAuthAdapter, createSupabaseAuthAdapter } from '../auth/supabase-auth';
import { HttpProblem } from '../http/problem';

export const requestSessions = new WeakMap<FastifyRequest, Promise<AuthSessionRecord | undefined>>();

/** Phiên của yêu cầu, tra một lần: các bước sau (xác thực lại, chẩn đoán) dùng lại kết quả thay vì hỏi nơi lưu thêm. */
export function resolveRequestSession(request: FastifyRequest): Promise<AuthSessionRecord | undefined> {
  let pending = requestSessions.get(request);
  if (!pending) {
    pending = appState.sessionBackend.resolve(cookieValue(request, 'audit_bgs_session') ?? '');
    requestSessions.set(request, pending);
  }
  return pending;
}

export const supabaseAuthAdapter: SupabaseAuthAdapter | undefined = process.env.AUTH_MODE === 'supabase'
  && process.env.SUPABASE_URL
  && (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY)
  ? createSupabaseAuthAdapter({
      url: process.env.SUPABASE_URL,
      publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY ?? '',
      secretKey: process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY,
    })
  : undefined;

export function cookieValue(request: FastifyRequest, name: string): string | undefined {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      try { return decodeURIComponent(part.slice(separator + 1).trim()); }
      catch { return undefined; }
    }
  }
  return undefined;
}

export const STEP_UP_TTL_MS = 10 * 60 * 1_000;

/** Sensitive admin mutations require a recent password/MFA confirmation for this exact session. */
export async function requireRecentStepUp(req: FastifyRequest): Promise<void> {
  if (process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_USER_HEADER !== 'false' && typeof req.headers['x-user-id'] === 'string') return;
  const session = await resolveRequestSession(req);
  const steppedUpAt = session?.stepUpAt ? Date.parse(session.stepUpAt) : Number.NaN;
  if (!session || !Number.isFinite(steppedUpAt) || Date.now() - steppedUpAt > STEP_UP_TTL_MS) {
    throw new HttpProblem(403, 'STEP_UP_REQUIRED', 'Cần xác thực lại', 'Nhập lại mật khẩu hiện tại trước khi thay đổi cấu hình bảo mật.');
  }
}

