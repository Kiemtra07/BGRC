import { FastifyRequest, FastifyInstance } from 'fastify';
import { HttpProblem } from '../http/problem';
import { createAuthorizationUrl, exchangeCode } from '../security/google-oidc-client';
import { appState } from '../runtime/state';
import { supabaseAuthAdapter, cookieValue, resolveRequestSession } from '../runtime/auth-session';
import {
  LoginSchema,
  StepUpSchema,
  ChangePasswordSchema,
  UserProfile,
  mfaPolicyCovers,
} from '../../../shared/contracts';
import { SupabaseAuthAdapter } from '../auth/supabase-auth';
import { isAuthenticatorConfirmed, authenticatorEncryptionKey } from '../runtime/credentials';
import { decryptTotpSecret } from '../security/totp';
import { verifyPassword, hashPassword } from '../security/password';
import { getCurrentUser } from '../runtime/access';
import { z } from 'zod';
import crypto from 'node:crypto';
import type { CookieReply } from '../runtime/types';
import { LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_MS, LOGIN_LOCKOUT_MS } from '../runtime/login-limits';
import { CSRF_TOKEN_TTL_SECONDS, csrfCookie, csrfCookieValue, supabaseAccessToken } from '../runtime/auth-cookies';
import {
  assertAttemptsAllowed,
  assertLoginNotLocked,
  clearLoginFailures,
  consumeMfaCode,
  consumeTotpCode,
  recordAttemptFailure,
  recordLoginFailure,
} from '../runtime/login-security';
import { persistLocalState, recordSecurityEvent, recordUserSecurityEvent } from '../runtime/persistence';
import { postgresAuthSecurityState } from '../runtime/ledgers';
import { createAuthenticatedSession } from '../runtime/session-lifecycle';
import { unknownUserPasswordHash } from '../runtime/unknown-user';

const OIDC_STATE_COOKIE = 'audit_bgs_oidc_state';

const OIDC_STATE_TTL_SECONDS = 10 * 60;

function setOidcStateCookie(reply: { header(name: string, value: string): unknown }, state: string): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('set-cookie', `${OIDC_STATE_COOKIE}=${encodeURIComponent(state)}; Path=/api/v1/auth/google; HttpOnly; SameSite=Lax; Max-Age=${OIDC_STATE_TTL_SECONDS}${secure}`);
}

function clearOidcStateCookie(reply: { header(name: string, value: string): unknown }): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('set-cookie', `${OIDC_STATE_COOKIE}=; Path=/api/v1/auth/google; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function assertOidcStateBound(request: FastifyRequest, state: string): void {
  const cookie = cookieValue(request, OIDC_STATE_COOKIE);
  const expected = Buffer.from(cookie ?? '', 'utf8');
  const received = Buffer.from(state, 'utf8');
  if (!cookie || expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    throw new HttpProblem(401, 'GOOGLE_OIDC_STATE_MISMATCH', 'Phiên đăng nhập Google không hợp lệ', 'Hãy bắt đầu lại đăng nhập Google trong cùng trình duyệt.');
  }
}

function setSupabaseSessionCookies(reply: CookieReply, accessToken: string, refreshToken: string, expiresIn: number): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('set-cookie', [
    `audit_bgs_supabase_access=${encodeURIComponent(accessToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(60, Math.floor(expiresIn))}${secure}`,
    `audit_bgs_supabase_refresh=${encodeURIComponent(refreshToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`,
    csrfCookie(csrfCookieValue(), CSRF_TOKEN_TTL_SECONDS),
  ]);
}

function clearSupabaseSessionCookies(reply: CookieReply): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('set-cookie', [
    `audit_bgs_supabase_access=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    `audit_bgs_supabase_refresh=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    csrfCookie('', 0),
  ]);
}

/**
 * Does this account have to present a TOTP code? The system policy decides, and only the policy.
 *
 * Holding a secret must NOT by itself demand a code: that is the per-account MFA this system
 * deliberately moved away from, and it makes the requirement depend on the order an admin
 * happened to click rather than on a stated rule. Enrolment answers "can this person satisfy
 * the requirement", never "is there one".
 */
function mfaRequiredFor(user: UserProfile): boolean {
  return mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal);
}

/**
 * Trần thô theo tiến trình cho riêng route đăng nhập. Mỗi lần thử tốn một phép scrypt (~50–100ms
 * CPU), nên ngoài việc dò mật khẩu thì đây còn là đường làm cạn CPU của một function có hạn mức
 * 60 giây. Bộ đếm này cố tình nằm trong RAM và không theo IP: sau proxy của Vercel mọi yêu cầu
 * mang cùng một IP, đếm theo IP sẽ khoá nhầm toàn bộ người dùng thật.
 */
// Đặt rộng có chủ đích: lớp chặn dò mật khẩu chính xác là khoá theo tên đăng nhập ở trên, còn
// trần này chỉ để chặn kịch bản bắn hàng nghìn lượt/phút. Đặt sát quá sẽ khoá nhầm đợt đăng nhập
// đầu giờ của cả mạng lưới chi nhánh khi họ rơi vào cùng một instance.
const LOGIN_BURST_LIMIT = 300;

const LOGIN_BURST_WINDOW_MS = 60_000;

function assertLoginBurstAllowed(now: number): void {
  if (now - appState.loginBurstWindowStartedAt > LOGIN_BURST_WINDOW_MS) {
    appState.loginBurstWindowStartedAt = now;
    appState.loginBurstCount = 0;
  }
  appState.loginBurstCount += 1;
  if (appState.loginBurstCount > LOGIN_BURST_LIMIT) {
    throw new HttpProblem(429, 'LOGIN_RATE_LIMITED', 'Quá nhiều yêu cầu đăng nhập', 'Máy chủ đang nhận quá nhiều lượt đăng nhập. Hãy thử lại sau một phút.');
  }
}

function pruneLoginAttempts(nowMs: number): boolean {
  const before = appState.loginAttempts.length;
  appState.loginAttempts = appState.loginAttempts.filter(item => (
    (item.lockedUntil ? Date.parse(item.lockedUntil) > nowMs : false)
    || nowMs - Date.parse(item.lastFailedAt) <= LOGIN_FAILURE_WINDOW_MS
  ));
  return appState.loginAttempts.length !== before;
}

/**
 * Bộ đếm riêng cho các bước chỉ chạy sau khi đã qua mật khẩu: mã Authenticator khi đăng nhập, xác
 * thực lại trước thao tác nhạy cảm và đổi mật khẩu. Khóa theo mã tài khoản thay vì chuỗi người dùng
 * gõ, nên đổi qua lại giữa tên đăng nhập và email không nhân thêm số lần thử.
 */
const mfaAttemptKey = (user: Pick<UserProfile, 'id'>): string => `mfa:${user.id}`;

const reauthAttemptKey = (user: Pick<UserProfile, 'id'>): string => `reauth:${user.id}`;

export function registerAuthRoutes(app: FastifyInstance): void {

  app.get('/api/v1/auth/google', async (req: FastifyRequest<{ Querystring: { returnTo?: string } }>, reply) => {
    if (process.env.AUTH_MODE !== 'oidc') {
      throw new HttpProblem(404, 'OIDC_NOT_ENABLED', 'Đăng nhập Google chưa được bật', 'Máy chủ hiện không dùng Google OIDC.');
    }
    try {
      const authorizationUrl = createAuthorizationUrl({ returnTo: req.query.returnTo ?? '/' });
      const state = new URL(authorizationUrl).searchParams.get('state');
      if (!state) throw new Error('Google OIDC state is missing.');
      setOidcStateCookie(reply, state);
      return reply.redirect(authorizationUrl);
    } catch {
      throw new HttpProblem(503, 'OIDC_NOT_CONFIGURED', 'Đăng nhập Google chưa sẵn sàng', 'Quản trị viên cần hoàn tất cấu hình Google OIDC trên máy chủ.');
    }
  });

  app.get('/api/v1/auth/google/callback', async (req: FastifyRequest<{
    Querystring: { code?: string; error?: string; state?: string };
  }>, reply) => {
    if (process.env.AUTH_MODE !== 'oidc') throw new HttpProblem(404, 'OIDC_NOT_ENABLED', 'Đăng nhập Google chưa được bật', 'Máy chủ hiện không dùng Google OIDC.');
    if (req.query.error) throw new HttpProblem(401, 'GOOGLE_OIDC_DENIED', 'Đăng nhập Google bị từ chối', 'Tài khoản Google không chấp thuận yêu cầu đăng nhập.');
    if (!req.query.code || !req.query.state) throw new HttpProblem(422, 'GOOGLE_OIDC_CALLBACK_INVALID', 'Callback Google không hợp lệ', 'Google không trả authorization code hoặc state.');
    assertOidcStateBound(req, req.query.state);

    let oidc: Awaited<ReturnType<typeof exchangeCode>>;
    try {
      oidc = await exchangeCode({ code: req.query.code, state: req.query.state });
    } catch {
      throw new HttpProblem(401, 'GOOGLE_OIDC_INVALID', 'Không thể xác thực Google', 'Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn.');
    }
    const email = oidc.identity.email;
    const user = appState.appUsers.find(candidate => candidate.isActive && [candidate.email, candidate.googleWorkspaceEmail]
      .some(candidateEmail => candidateEmail?.toLocaleLowerCase('en-US') === email));
    if (!user) {
      recordSecurityEvent({
        type: 'AUTH_OIDC_LOGIN_REJECTED',
        outcome: 'FAILURE',
        subject: email,
        detail: 'Email Google đã xác thực nhưng chưa được cấp tài khoản trong hệ thống.',
        ipAddress: req.ip,
      });
      await persistLocalState();
      throw new HttpProblem(403, 'GOOGLE_OIDC_USER_NOT_PROVISIONED', 'Tài khoản Google chưa được cấp quyền', 'Quản trị viên cần tạo user và gán role cho email Google này trước.');
    }
    if (mfaRequiredFor(user)) {
      throw new HttpProblem(401, 'MFA_REQUIRED', 'Cần mã Authenticator', 'Tài khoản này yêu cầu Google Authenticator. Hãy dùng luồng đăng nhập hỗ trợ MFA hoặc tắt yêu cầu MFA cho đăng nhập Google.');
    }
    recordUserSecurityEvent(req, user, {
      type: 'AUTH_OIDC_LOGIN_SUCCEEDED',
      outcome: 'SUCCESS',
      subject: email,
      detail: 'Đăng nhập bằng Google OIDC.',
    });
    clearOidcStateCookie(reply);
    await createAuthenticatedSession(user, reply);
    return reply.redirect(oidc.returnTo);
  });

  // Auth: Me
  app.post('/api/v1/auth/login', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    if (process.env.AUTH_MODE === 'oidc') {
      throw new HttpProblem(405, 'OIDC_LOGIN_REQUIRED', 'Hãy đăng nhập bằng Google', 'Môi trường này chỉ chấp nhận Google OIDC.');
    }
    if (process.env.AUTH_MODE === 'supabase') {
      if (!supabaseAuthAdapter) throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_CONFIGURED', 'Supabase Auth chưa sẵn sàng', 'Quản trị viên cần cấu hình SUPABASE_URL và SUPABASE_PUBLISHABLE_KEY.');
      const nowMs = Date.now();
      assertLoginBurstAllowed(nowMs);
      const credentials = LoginSchema.parse(req.body);
      const email = credentials.username.trim().toLocaleLowerCase('en-US');
      if (!postgresAuthSecurityState) pruneLoginAttempts(nowMs);
      try {
        await assertLoginNotLocked(email, nowMs);
      } catch (error) {
        recordSecurityEvent({
          type: 'AUTH_LOGIN_THROTTLED',
          outcome: 'FAILURE',
          subject: email,
          detail: 'Từ chối đăng nhập Supabase vì tên đăng nhập đang bị khoá tạm thời.',
          ipAddress: req.ip,
        });
        await persistLocalState();
        throw error;
      }
      const user = appState.appUsers.find(item => item.isActive && item.email.toLocaleLowerCase('en-US') === email);
      if (!user) {
        const { locked } = await recordLoginFailure(email, nowMs);
        recordSecurityEvent({
          type: 'AUTH_LOGIN_FAILED',
          outcome: 'FAILURE',
          subject: email,
          detail: locked ? 'Sai thông tin đăng nhập; đã khoá tạm thời.' : 'Tài khoản hoặc mật khẩu không đúng.',
          ipAddress: req.ip,
        });
        await persistLocalState();
        throw new HttpProblem(401, 'INVALID_CREDENTIALS', 'Đăng nhập không thành công', 'Tài khoản hoặc mật khẩu không đúng.');
      }
      if (mfaRequiredFor(user)) {
        await assertAttemptsAllowed(req, mfaAttemptKey(user), email, 'Từ chối đăng nhập Supabase vì mã Authenticator sai quá nhiều lần.');
      }
      let session: Awaited<ReturnType<SupabaseAuthAdapter['signInWithPassword']>>;
      try {
        session = await supabaseAuthAdapter.signInWithPassword(email, credentials.password);
      } catch {
        const { locked } = await recordLoginFailure(email, nowMs);
        recordSecurityEvent({
          type: 'AUTH_LOGIN_FAILED',
          outcome: 'FAILURE',
          subject: email,
          detail: locked ? 'Sai thông tin đăng nhập; đã khoá tạm thời.' : 'Tài khoản hoặc mật khẩu không đúng.',
          ipAddress: req.ip,
        });
        await persistLocalState();
        throw new HttpProblem(401, 'INVALID_CREDENTIALS', 'Đăng nhập không thành công', 'Tài khoản hoặc mật khẩu không đúng.');
      }
      if (session.user.id !== user.authUserId) {
        user.authUserId = session.user.id;
        await persistLocalState();
      }
      if (mfaRequiredFor(user)) {
        const credential = appState.authenticatorCredentials.find(item => item.userId === user.id && isAuthenticatorConfirmed(item));
        let valid = false;
        if (credential && credentials.mfaCode) {
          try { valid = await consumeMfaCode(user.id, decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey()), credentials.mfaCode, Date.now()); }
          catch { valid = false; }
        }
        // Chỉ thu hồi phiên Supabase khi mã sai; mã đúng thì phiên này chính là phiên sẽ đặt vào cookie.
        if (!valid) {
          await supabaseAuthAdapter.signOut(session.accessToken).catch(() => undefined);
          if (credentials.mfaCode) {
            await recordAttemptFailure(req, mfaAttemptKey(user), email, 'AUTH_MFA_FAILED', 'Từ chối đăng nhập Supabase vì mã Authenticator không đúng.');
          }
          throw new HttpProblem(401, 'MFA_REQUIRED', 'Cần mã Authenticator', 'Nhập mã 6 chữ số đang hiển thị trong Google Authenticator.');
        }
        await persistLocalState();
        await clearLoginFailures(mfaAttemptKey(user));
      }
      await clearLoginFailures(email);
      recordUserSecurityEvent(req, user, {
        type: 'AUTH_LOGIN_SUCCEEDED',
        outcome: 'SUCCESS',
        subject: email,
        detail: 'Đăng nhập bằng Supabase Auth.',
      });
      setSupabaseSessionCookies(reply, session.accessToken, session.refreshToken, session.expiresIn);
      return { user, expiresAt: new Date(Date.now() + session.expiresIn * 1000).toISOString() };
    }
    const nowMs = Date.now();
    assertLoginBurstAllowed(nowMs);
    const credentials = LoginSchema.parse(req.body);
    const normalizedUsername = credentials.username.toLocaleLowerCase('vi-VN');

    // Khoá được tra cứu trước khi chạm tới credentialDirectory, và đếm cho mọi tên đăng nhập kể cả
    // tên không tồn tại: nếu chỉ khoá tài khoản có thật thì 429 sẽ tố cáo tài khoản nào tồn tại.
    if (!postgresAuthSecurityState) pruneLoginAttempts(nowMs);
    try {
      await assertLoginNotLocked(normalizedUsername, nowMs);
    } catch (error) {
      recordSecurityEvent({
        type: 'AUTH_LOGIN_THROTTLED',
        outcome: 'FAILURE',
        subject: normalizedUsername,
        detail: 'Từ chối đăng nhập vì tên đăng nhập đang bị khoá tạm thời.',
        ipAddress: req.ip,
      });
      await persistLocalState();
      throw error;
    }

    const emailOwner = appState.appUsers.find(item => item.isActive && item.email.toLocaleLowerCase('vi-VN') === normalizedUsername);
    const directoryEntry = appState.credentialDirectory.find(item => item.username === normalizedUsername || item.userId === emailOwner?.id);
    // Always verify a hash, even for an unknown username, so timing does not disclose existence.
    const candidate = directoryEntry ? appState.appUsers.find(item => item.id === directoryEntry.userId && item.isActive) : undefined;
    // Kiểm khóa MFA trước khi chạm mật khẩu để 429 không tiết lộ mật khẩu đã đúng hay chưa.
    if (candidate && mfaRequiredFor(candidate)) {
      await assertAttemptsAllowed(req, mfaAttemptKey(candidate), normalizedUsername, 'Từ chối đăng nhập vì mã Authenticator sai quá nhiều lần.');
    }
    const passwordValid = await verifyPassword(credentials.password, directoryEntry?.passwordHash ?? unknownUserPasswordHash);
    const user = candidate;
    if (!passwordValid || !user) {
      const { locked } = await recordLoginFailure(normalizedUsername, nowMs);
      recordSecurityEvent({
        type: 'AUTH_LOGIN_FAILED',
        outcome: 'FAILURE',
        subject: normalizedUsername,
        detail: locked
          ? `Sai mật khẩu; đã khoá tạm thời ${LOGIN_LOCKOUT_MS / 60_000} phút sau ${LOGIN_FAILURE_LIMIT} lần sai.`
          : 'Tài khoản hoặc mật khẩu không đúng.',
        ipAddress: req.ip,
      });
      await persistLocalState();
      throw new HttpProblem(401, 'INVALID_CREDENTIALS', 'Đăng nhập không thành công', 'Tài khoản hoặc mật khẩu không đúng.');
    }

    if (mfaRequiredFor(user)) {
      const credential = appState.authenticatorCredentials.find(item => item.userId === user.id && isAuthenticatorConfirmed(item));
      if (!credential) {
        throw new HttpProblem(503, 'MFA_SETUP_REQUIRED', 'Chưa hoàn tất Authenticator', 'Quản trị viên cần cấp mã thiết lập Google Authenticator cho tài khoản này.');
      }
      let secret: string;
      try {
        secret = decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey());
      } catch {
        throw new HttpProblem(503, 'MFA_CREDENTIAL_INVALID', 'Authenticator chưa sẵn sàng', 'Không thể đọc cấu hình Google Authenticator của tài khoản.');
      }
      if (!credentials.mfaCode || !await consumeMfaCode(user.id, secret, credentials.mfaCode, nowMs)) {
        // Chưa nhập mã là bước hỏi mã bình thường của giao diện, chỉ mã đã nhập mà sai mới tính lần thử.
        if (credentials.mfaCode) {
          await recordAttemptFailure(req, mfaAttemptKey(user), normalizedUsername, 'AUTH_MFA_FAILED', 'Từ chối đăng nhập vì mã Google Authenticator không đúng hoặc đã hết hạn.');
        } else {
          recordSecurityEvent({
            type: 'AUTH_MFA_FAILED',
            outcome: 'FAILURE',
            subject: normalizedUsername,
            detail: 'Từ chối đăng nhập vì chưa nhập mã Google Authenticator.',
            ipAddress: req.ip,
          });
          await persistLocalState();
        }
        throw new HttpProblem(401, 'MFA_REQUIRED', 'Cần mã Authenticator', 'Nhập mã 6 chữ số đang hiển thị trong Google Authenticator.');
      }
      recordSecurityEvent({
        type: 'AUTH_MFA_SUCCEEDED',
        outcome: 'SUCCESS',
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        subject: normalizedUsername,
        detail: 'Xác thực Google Authenticator thành công.',
        ipAddress: req.ip,
      });
    }

    // Đăng nhập đúng xoá bộ đếm sai; createAuthenticatedSession bên dưới ghi state ngay sau đó.
    await clearLoginFailures(normalizedUsername);
    await clearLoginFailures(mfaAttemptKey(user));
    recordSecurityEvent({
      type: 'AUTH_LOGIN_SUCCEEDED',
      outcome: 'SUCCESS',
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      subject: normalizedUsername,
      detail: 'Đăng nhập bằng tên đăng nhập và mật khẩu.',
      ipAddress: req.ip,
    });

    const expiresAt = await createAuthenticatedSession(user, reply);
    return { user, expiresAt };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    if (process.env.AUTH_MODE === 'supabase') {
      const accessToken = supabaseAccessToken(req);
      if (accessToken && supabaseAuthAdapter) await supabaseAuthAdapter.signOut(accessToken).catch(() => undefined);
      clearSupabaseSessionCookies(reply);
      return reply.code(204).send();
    }
    const token = cookieValue(req, 'audit_bgs_session');
    const endingSession = token ? await appState.sessionBackend.resolve(token) : undefined;
    if (token) await appState.sessionBackend.revoke(token);
    if (endingSession) {
      const owner = appState.appUsers.find(item => item.id === endingSession.userId);
      recordSecurityEvent({
        type: 'AUTH_LOGOUT',
        outcome: 'SUCCESS',
        actorUserId: endingSession.userId,
        actorName: owner?.fullName,
        actorRole: owner?.primaryRole,
        detail: 'Kết thúc phiên đăng nhập.',
        ipAddress: req.ip,
      });
    }
    await persistLocalState();
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    reply.header('set-cookie', [
      `audit_bgs_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
      csrfCookie('', 0),
    ]);
    return reply.code(204).send();
  });

  /** Re-authenticate a browser session before an administrator performs a sensitive change. */
  app.post('/api/v1/auth/step-up', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    const body = StepUpSchema.parse(req.body);
    const token = cookieValue(req, 'audit_bgs_session');
    const session = await resolveRequestSession(req);
    if (!session || session.userId !== user.id) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Vui lòng đăng nhập lại để xác thực lại.');
    if (process.env.AUTH_MODE === 'supabase') throw new HttpProblem(501, 'STEP_UP_NOT_SUPPORTED', 'Chưa hỗ trợ xác thực lại', 'Cấu hình Supabase cần luồng xác thực lại riêng trước khi cho phép thay đổi bảo mật.');

    const attemptKey = reauthAttemptKey(user);
    await assertAttemptsAllowed(req, attemptKey, user.username, 'Từ chối xác thực lại vì nhập sai quá nhiều lần.');
    const credential = appState.credentialDirectory.find(item => item.userId === user.id);
    const passwordValid = await verifyPassword(body.password, credential?.passwordHash ?? unknownUserPasswordHash);
    if (!credential || !passwordValid) {
      await recordAttemptFailure(req, attemptKey, user.username, 'AUTH_LOGIN_FAILED', 'Xác thực lại không thành công: mật khẩu hiện tại không đúng.');
      throw new HttpProblem(401, 'STEP_UP_INVALID', 'Xác thực lại không thành công', 'Mật khẩu hiện tại không đúng.');
    }
    if (mfaRequiredFor(user)) {
      const authenticator = appState.authenticatorCredentials.find(item => item.userId === user.id && isAuthenticatorConfirmed(item));
      const validMfa = authenticator && body.mfaCode
        ? await consumeTotpCode(user.id, decryptTotpSecret(authenticator.encryptedSecret, authenticatorEncryptionKey()), body.mfaCode, Date.now())
        : false;
      if (!validMfa) {
        if (body.mfaCode) await recordAttemptFailure(req, attemptKey, user.username, 'AUTH_MFA_FAILED', 'Xác thực lại không thành công: mã Authenticator không đúng.');
        throw new HttpProblem(401, 'MFA_REQUIRED', 'Cần mã Authenticator', 'Nhập mã 6 chữ số đang hiển thị trong Google Authenticator để xác thực lại.');
      }
    }
    await clearLoginFailures(attemptKey);
    if (!await appState.sessionBackend.markStepUp(token ?? '')) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Phiên đăng nhập đã hết hạn.');
    recordUserSecurityEvent(req, user, { type: 'AUTH_STEP_UP_SUCCEEDED', outcome: 'SUCCESS', detail: 'Xác thực lại phiên trước thao tác nhạy cảm.' });
    await persistLocalState();
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/refresh', async (req, reply) => {
    if (process.env.AUTH_MODE !== 'supabase' || !supabaseAuthAdapter) {
      throw new HttpProblem(404, 'SUPABASE_AUTH_NOT_ENABLED', 'Làm mới phiên chưa được bật', 'Máy chủ hiện không dùng Supabase Auth.');
    }
    const refreshToken = cookieValue(req, 'audit_bgs_supabase_refresh');
    if (!refreshToken) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Phiên đăng nhập đã hết hạn', 'Vui lòng đăng nhập lại.');
    let session: Awaited<ReturnType<SupabaseAuthAdapter['refreshSession']>>;
    try {
      session = await supabaseAuthAdapter.refreshSession(refreshToken);
    } catch {
      clearSupabaseSessionCookies(reply);
      throw new HttpProblem(401, 'AUTH_REQUIRED', 'Phiên đăng nhập đã hết hạn', 'Vui lòng đăng nhập lại.');
    }
    const user = appState.appUsers.find(item => item.isActive && (item.authUserId === session.user.id
      || item.email.toLocaleLowerCase('en-US') === session.user.email?.toLocaleLowerCase('en-US')));
    if (!user) {
      await supabaseAuthAdapter.signOut(session.accessToken).catch(() => undefined);
      clearSupabaseSessionCookies(reply);
      throw new HttpProblem(401, 'AUTH_REQUIRED', 'Tài khoản không còn hoạt động', 'Vui lòng liên hệ quản trị viên.');
    }
    if (user.authUserId !== session.user.id) {
      user.authUserId = session.user.id;
      await persistLocalState();
    }
    setSupabaseSessionCookies(reply, session.accessToken, session.refreshToken, session.expiresIn);
    return { user, expiresAt: new Date(Date.now() + session.expiresIn * 1000).toISOString() };
  });

  app.post('/api/v1/auth/forgot-password', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const body = z.object({ email: z.string().email(), redirectTo: z.string().url().optional() }).parse(req.body);
    assertLoginBurstAllowed(Date.now());
    if (process.env.AUTH_MODE !== 'supabase' || !supabaseAuthAdapter) {
      // Do not disclose whether an account exists in legacy mode.
      return reply.code(204).send();
    }
    const baseUrl = process.env.APP_BASE_URL?.trim() || `${req.protocol}://${req.headers.host ?? 'localhost'}`;
    const defaultRedirect = `${baseUrl.replace(/\/$/, '')}/reset-password`;
    let redirectTo = defaultRedirect;
    if (body.redirectTo) {
      try {
        const requested = new URL(body.redirectTo);
        const allowed = new URL(defaultRedirect);
        if (requested.origin !== allowed.origin || requested.pathname !== allowed.pathname) throw new Error('unsafe redirect');
        redirectTo = requested.toString();
      } catch {
        throw new HttpProblem(422, 'PASSWORD_RESET_REDIRECT_INVALID', 'Địa chỉ khôi phục không hợp lệ', 'Liên kết khôi phục phải trỏ về trang reset của ứng dụng.');
      }
    }
    // Giới hạn thư theo địa chỉ: nếu không thì ai cũng dội được hộp thư của người khác bằng chính chức năng này.
    // Vượt ngưỡng vẫn trả 204 và không gửi, để phản hồi không cho biết địa chỉ nào tồn tại hay đang bị chặn.
    const recipient = body.email.toLocaleLowerCase('en-US');
    const resetKey = `reset:${recipient}`;
    const nowMs = Date.now();
    try {
      await assertLoginNotLocked(resetKey, nowMs);
    } catch {
      return reply.code(204).send();
    }
    await recordLoginFailure(resetKey, nowMs);
    await supabaseAuthAdapter.sendPasswordReset(recipient, redirectTo);
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/password', async (req: FastifyRequest<{ Body: unknown }>) => {
    const user = getCurrentUser(req);
    const body = ChangePasswordSchema.parse(req.body);
    if (process.env.AUTH_MODE === 'supabase') {
      const accessToken = supabaseAccessToken(req);
      if (!accessToken || !supabaseAuthAdapter) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Vui lòng đăng nhập lại để đổi mật khẩu.');
      await supabaseAuthAdapter.changePassword(accessToken, body.password);
      recordUserSecurityEvent(req, user, { type: 'AUTH_PASSWORD_CHANGED', outcome: 'SUCCESS', detail: 'Người dùng tự đổi mật khẩu bằng Supabase Auth.' });
      return { user };
    }
    const attemptKey = reauthAttemptKey(user);
    await assertAttemptsAllowed(req, attemptKey, user.username, 'Từ chối đổi mật khẩu vì nhập sai mật khẩu hiện tại quá nhiều lần.');
    const credential = appState.credentialDirectory.find(item => item.userId === user.id);
    if (!credential || !body.currentPassword || !(await verifyPassword(body.currentPassword, credential.passwordHash))) {
      await recordAttemptFailure(req, attemptKey, user.username, 'AUTH_LOGIN_FAILED', 'Đổi mật khẩu không thành công: mật khẩu hiện tại không đúng.');
      throw new HttpProblem(422, 'CURRENT_PASSWORD_INVALID', 'Mật khẩu hiện tại không đúng', 'Nhập đúng mật khẩu hiện tại để tiếp tục.');
    }
    await clearLoginFailures(attemptKey);
    credential.passwordHash = await hashPassword(body.password);
    const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
    recordUserSecurityEvent(req, user, { type: 'AUTH_PASSWORD_CHANGED', outcome: 'SUCCESS', detail: `Người dùng tự đổi mật khẩu; thu hồi ${revokedSessions} phiên.` });
    await persistLocalState();
    return { user };
  });
}
