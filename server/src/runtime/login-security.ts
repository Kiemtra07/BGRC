/**
 * Khoá tạm thời khi sai mật khẩu, giới hạn lần thử, và chống phát lại mã TOTP hay mã khôi phục.
 */
import { HttpProblem } from '../http/problem';
import { LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_MS, LOGIN_LOCKOUT_MS } from './login-limits';
import { appState } from './state';
import { FastifyRequest } from 'fastify';
import { matchingTotpCounter } from '../security/totp';
import { normalizeRecoveryCode } from './credentials';
import { verifyPassword } from '../security/password';
import { postgresAuthSecurityState } from './ledgers';
import { persistLocalState, recordSecurityEvent } from './persistence';

/** Ném 429 khi tên đăng nhập đang bị khoá tạm thời. Trả về phút còn lại để thông báo cho người dùng. */
export async function assertLoginNotLocked(usernameKey: string, nowMs: number): Promise<void> {
  if (postgresAuthSecurityState) {
    const lockedUntil = await postgresAuthSecurityState.lockedUntil(usernameKey, nowMs);
    if (!lockedUntil) return;
    const remainingMs = Date.parse(lockedUntil) - nowMs;
    const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
    throw new HttpProblem(
      429,
      'LOGIN_TEMPORARILY_LOCKED',
      'Tài khoản tạm khoá',
      `Đã nhập sai mật khẩu quá ${LOGIN_FAILURE_LIMIT} lần. Hãy thử lại sau khoảng ${minutes} phút hoặc liên hệ quản trị viên để đặt lại mật khẩu.`,
    );
  }
  const record = appState.loginAttempts.find(item => item.key === usernameKey);
  if (!record?.lockedUntil) return;
  const remainingMs = Date.parse(record.lockedUntil) - nowMs;
  if (remainingMs <= 0) return;
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  throw new HttpProblem(
    429,
    'LOGIN_TEMPORARILY_LOCKED',
    'Tài khoản tạm khoá',
    `Đã nhập sai mật khẩu quá ${LOGIN_FAILURE_LIMIT} lần. Hãy thử lại sau khoảng ${minutes} phút hoặc liên hệ quản trị viên để đặt lại mật khẩu.`,
  );
}

export async function recordLoginFailure(usernameKey: string, nowMs: number): Promise<{ locked: boolean }> {
  if (postgresAuthSecurityState) {
    return postgresAuthSecurityState.recordLoginFailure(
      usernameKey,
      nowMs,
      LOGIN_FAILURE_LIMIT,
      LOGIN_FAILURE_WINDOW_MS,
      LOGIN_LOCKOUT_MS,
    );
  }
  const now = new Date(nowMs).toISOString();
  let record = appState.loginAttempts.find(item => item.key === usernameKey);
  if (!record || nowMs - Date.parse(record.firstFailedAt) > LOGIN_FAILURE_WINDOW_MS) {
    record = { key: usernameKey, failedCount: 0, firstFailedAt: now, lastFailedAt: now };
    appState.loginAttempts = [...appState.loginAttempts.filter(item => item.key !== usernameKey), record];
  }
  record.failedCount += 1;
  record.lastFailedAt = now;
  if (record.failedCount >= LOGIN_FAILURE_LIMIT) {
    record.lockedUntil = new Date(nowMs + LOGIN_LOCKOUT_MS).toISOString();
  }
  return { locked: Boolean(record.lockedUntil) };
}

export async function clearLoginFailures(usernameKey: string): Promise<boolean> {
  if (postgresAuthSecurityState) {
    await postgresAuthSecurityState.clearLoginFailures(usernameKey);
    return true;
  }
  const before = appState.loginAttempts.length;
  appState.loginAttempts = appState.loginAttempts.filter(item => item.key !== usernameKey);
  return appState.loginAttempts.length !== before;
}

export async function assertAttemptsAllowed(req: FastifyRequest, key: string, subject: string, detail: string): Promise<void> {
  try {
    await assertLoginNotLocked(key, Date.now());
  } catch (error) {
    recordSecurityEvent({ type: 'AUTH_LOGIN_THROTTLED', outcome: 'FAILURE', subject, detail, ipAddress: req.ip });
    await persistLocalState();
    throw error;
  }
}

export async function recordAttemptFailure(
  req: FastifyRequest,
  key: string,
  subject: string,
  type: 'AUTH_LOGIN_FAILED' | 'AUTH_MFA_FAILED',
  detail: string,
): Promise<void> {
  const { locked } = await recordLoginFailure(key, Date.now());
  recordSecurityEvent({ type, outcome: 'FAILURE', subject, detail: locked ? `${detail} Đã khóa tạm thời.` : detail, ipAddress: req.ip });
  await persistLocalState();
}

export const TOTP_REPLAY_RETENTION_STEPS = 3;

export async function consumeTotpCode(userId: string, secret: string, submittedCode: string, nowMs: number): Promise<boolean> {
  const counter = matchingTotpCounter(secret, submittedCode, nowMs);
  if (counter === undefined) return false;
  if (postgresAuthSecurityState) {
    return postgresAuthSecurityState.consumeTotpCounter(userId, counter, nowMs, TOTP_REPLAY_RETENTION_STEPS);
  }
  const oldestCounter = Math.floor(nowMs / 30_000) - TOTP_REPLAY_RETENTION_STEPS;
  appState.usedTotpCounters = appState.usedTotpCounters.filter(record => record.counter >= oldestCounter);
  if (appState.usedTotpCounters.some(record => record.userId === userId && record.counter === counter)) return false;
  appState.usedTotpCounters.push({ userId, counter, usedAt: new Date(nowMs).toISOString() });
  return true;
}

export async function consumeRecoveryCode(userId: string, submittedCode: string): Promise<boolean> {
  const set = appState.recoveryCodeSets.find(item => item.userId === userId);
  if (!set) return false;
  const normalized = normalizeRecoveryCode(submittedCode);
  for (const hash of set.codeHashes) {
    if (!await verifyPassword(normalized, hash)) continue;
    set.codeHashes = set.codeHashes.filter(item => item !== hash);
    if (set.codeHashes.length === 0) appState.recoveryCodeSets = appState.recoveryCodeSets.filter(item => item !== set);
    return true;
  }
  return false;
}

export async function consumeMfaCode(userId: string, secret: string, submittedCode: string, nowMs: number): Promise<boolean> {
  return /^\d{6}$/.test(submittedCode)
    ? await consumeTotpCode(userId, secret, submittedCode, nowMs)
    : consumeRecoveryCode(userId, submittedCode);
}

