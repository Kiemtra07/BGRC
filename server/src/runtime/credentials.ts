/**
 * Mật khẩu tạm, mã khôi phục, khoá mã hoá của xác thực hai lớp và của kết nối Google Drive.
 */
import crypto from 'node:crypto';
import { appState } from './state';
import { mfaPolicyCovers } from '../../../shared/contracts';
import { HttpProblem } from '../http/problem';
import type { AuthenticatorCredential } from './types';

/**
 * Mật khẩu tạm cấp cho tài khoản mới. Bỏ các ký tự dễ đọc nhầm (0/O, 1/l/I) vì mật khẩu này
 * thường được đọc hoặc chép tay cho người dùng.
 */
export function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(20);
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

export function applyAuthenticatorProjection(): void {
  const configured = new Set(appState.authenticatorCredentials.filter(isAuthenticatorConfirmed).map(item => item.userId));
  appState.appUsers = appState.appUsers.map(user => ({
    ...user,
    // Derived from the system policy, never from a per-account flag, so the profile the UI
    // reads and the check the login performs can never disagree.
    authenticatorRequired: mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal),
    authenticatorConfigured: configured.has(user.id),
  }));
}

export function googleOAuthEncryptionKey(): string {
  const key = process.env.GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY;
  if (!key) throw new HttpProblem(503, 'GOOGLE_OAUTH_NOT_CONFIGURED', 'OAuth Google Drive chưa được cấu hình', 'Thiếu GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY trên máy chủ.');
  return key;
}

export function authenticatorEncryptionKey(): string {
  const configured = process.env.AUTHENTICATOR_ENCRYPTION_KEY?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new HttpProblem(503, 'AUTHENTICATOR_NOT_CONFIGURED', 'Authenticator chưa được cấu hình', 'Thiếu AUTHENTICATOR_ENCRYPTION_KEY trên máy chủ.');
  }
  // Development/test fallback is deterministic for local JSON restart, but production must use a
  // secret managed outside the process environment file.
  return crypto.createHash('sha256').update(`auditbgs-local-authenticator:${process.cwd()}`).digest('base64');
}

export function isAuthenticatorConfirmed(credential: AuthenticatorCredential): boolean {
  return Boolean(credential.confirmedAt ?? credential.configuredAt);
}

export function normalizeRecoveryCode(code: string): string {
  return code.replace(/-/g, '').toUpperCase();
}

