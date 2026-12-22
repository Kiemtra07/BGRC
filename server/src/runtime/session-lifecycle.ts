/**
 * Mở phiên đăng nhập: tạo phiên ở backend đang dùng, đặt cookie phiên và CSRF, ghi lại thay đổi phiên theo đúng nơi phiên đang nằm.
 */
import { UserProfile } from '../../../shared/contracts';
import type { CookieReply } from './types';
import { appState } from './state';
import { csrfCookieValue, csrfCookie, CSRF_TOKEN_TTL_SECONDS } from './auth-cookies';
import { usesSessionTable } from './ledgers';
import { flushSecurityEvents, persistLocalState } from './persistence';

export async function createAuthenticatedSession(user: UserProfile, reply: CookieReply): Promise<string> {
  const session = await appState.sessionBackend.create(user.id);
  await persistSessionChange();
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const csrfToken = csrfCookieValue();
  reply.header('set-cookie', [
    `audit_bgs_session=${encodeURIComponent(session.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}`,
    csrfCookie(csrfToken, CSRF_TOKEN_TTL_SECONDS),
  ]);
  return session.record.expiresAt;
}

/** Quá ngần này phút không thao tác thì phiên bị đóng; SESSION_IDLE_MINUTES=0 tắt hạn nhàn rỗi. */
export function sessionIdleMs(): number {
  const minutes = Number(process.env.SESSION_IDLE_MINUTES ?? '30');
  return Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) * 60_000 : 0;
}

/** Đổi phiên chỉ cần ghi dấu vết an ninh đang chờ khi phiên nằm trong bảng riêng, không ghi lại cả snapshot. */
export async function persistSessionChange(): Promise<void> {
  if (usesSessionTable) await flushSecurityEvents();
  else await persistLocalState();
}

