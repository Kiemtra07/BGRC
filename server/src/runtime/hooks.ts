/**
 * Móc vòng đời yêu cầu của API: tiêu đề bảo mật, xác thực, xử lý lỗi, nhả khoá Idempotency-Key và
 * cổng dựng lại trạng thái theo từng request. Thứ tự đăng ký giữ đúng như cũ vì Fastify chạy các móc
 * cùng loại theo thứ tự đăng ký, nên app.ts gọi ba hàm dưới đây đúng tại những chỗ trước đây khai báo móc.
 */
import { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { UserProfile } from '../../../shared/contracts';
import { PostgresStateRepository } from '../repositories/postgres-state';
import { RuntimeStateGate, requestCarriesCredentials, shouldHydrateRuntimeStatePerRequest } from '../state/runtime-request-lock';
import { HttpProblem, normalizeProblem, sendProblem } from '../http/problem';
import { resolveLocalUser } from '../security/access-control';
import { appState } from './state';
import type { SecurityEvent } from './types';
import { requestUsers } from './access';
import { stateRepository } from './repositories';
import { resolveRequestSession, supabaseAuthAdapter } from './auth-session';
import { supabaseAccessToken } from './auth-cookies';
import { findingsStorage, idempotencyStore, securityEventLedger, workflowEventLedger } from './ledgers';
import { refreshFindingsFromRecords } from './finding-storage';
import {
  SECURITY_EVENT_RETENTION,
  currentLocalState,
  durableState,
  persistedLocalState,
  restoreDurableLocalState,
} from './persistence';
import { idempotencyRequests } from './idempotency';
import {
  API_CONTENT_SECURITY_POLICY,
  allowedOrigins,
  assertTrustedOriginForCookieWrite,
  recordRequestMeasurement,
  releaseRuntimeRequest,
  requestStartedAt,
  runtimeRequestReleases,
} from './request-security';

const isEvidenceScanCallbackPath = (path: string): boolean => /^\/api\/v1\/internal\/evidence-scans\/[^/]+\/complete$/.test(path);

/** Bổ sung CORS, tải tệp, đo yêu cầu, tiêu đề bảo mật, xác thực và bộ xử lý lỗi chung. */
export function registerRequestPipeline(app: FastifyInstance, publicPaths: ReadonlySet<string>): void {
  app.register(cors, { origin: allowedOrigins, credentials: true });

  app.addHook('onRequest', async request => {
    requestStartedAt.set(request.id, Date.now());
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
    reply.header('Content-Security-Policy', API_CONTENT_SECURITY_POLICY);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=()');
    // Dữ liệu hồ sơ và minh chứng không được nằm lại trong cache dùng chung.
    reply.header('Cache-Control', 'no-store');
    if (process.env.NODE_ENV === 'production') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  });
  app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } }); // 25MB max

  app.addHook('preHandler', async (request) => {
    assertTrustedOriginForCookieWrite(request);

    const requestPath = request.url.split('?')[0];
    if (publicPaths.has(requestPath) || isEvidenceScanCallbackPath(requestPath)) return;
    if (process.env.AUTH_MODE === 'supabase') {
      const accessToken = supabaseAccessToken(request);
      const authUser = accessToken && supabaseAuthAdapter ? await supabaseAuthAdapter.verifyAccessToken(accessToken) : null;
      const sessionUser = authUser
        ? appState.appUsers.find(item => item.isActive && (item.authUserId === authUser.id || item.email.toLocaleLowerCase('en-US') === authUser.email?.toLocaleLowerCase('en-US')))
        : undefined;
      if (!sessionUser) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Vui lòng đăng nhập để tiếp tục.');
      requestUsers.set(request, sessionUser);
      return;
    }
    const allowTestUserHeader = process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_USER_HEADER !== 'false';
    let user: UserProfile;
    if (allowTestUserHeader && request.headers['x-user-id']) {
      user = resolveLocalUser(request.headers['x-user-id'], appState.appUsers);
    } else {
      const session = await resolveRequestSession(request);
      const sessionUser = session ? appState.appUsers.find(item => item.id === session.userId && item.isActive) : undefined;
      if (!sessionUser) {
        throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Vui lòng đăng nhập để tiếp tục.');
      }
      user = sessionUser;
    }
    requestUsers.set(request, user);
  });

  app.setErrorHandler((error, request, reply) => {
    const problem = normalizeProblem(error);
    if (problem.status >= 500) request.log.error(error);
    return sendProblem(reply, problem, request);
  });
}

/** Nhả khoá Idempotency-Key khi request lỗi trước khi lưu phản hồi, để lần thử lại không bị chặn. */
export function registerIdempotencyReleaseHook(app: FastifyInstance): void {
  app.addHook('onError', async (request) => {
    const context = idempotencyRequests.get(request);
    if (!context?.claimed) return;
    context.claimed = false;
    try {
      await idempotencyStore.release(context.cacheKey, context.requestHash, context.claimToken);
    } catch (error) {
      request.log.error({ err: error }, 'Không thể giải phóng Idempotency-Key sau khi request lỗi.');
    }
  });
}

/** Cổng dựng lại trạng thái theo request, cùng các móc nhả suất khi request kết thúc hoặc lỗi. */
export function registerRuntimeStateHooks(app: FastifyInstance, publicPaths: ReadonlySet<string>): void {
  const runtimeStateGate = new RuntimeStateGate({
    hydrate: async () => {
      // Chỉ dựng lại state khi snapshot thực sự đổi. Phần lớn request GET đến ngay sau một request
      // GET khác mà không có lần ghi nào xen giữa: khi đó `loadIfChanged` trả `undefined` và cả
      // việc tải payload lẫn việc chiếu lại toàn bộ mảng trong bộ nhớ đều được bỏ qua.
      const latest = stateRepository instanceof PostgresStateRepository
        ? await stateRepository.loadIfChanged()
        : await stateRepository.load(currentLocalState());
      if (!latest) return;
      restoreDurableLocalState(latest);
      if (findingsStorage === 'records') {
        await refreshFindingsFromRecords(stateRepository instanceof PostgresStateRepository ? stateRepository.currentVersion() : undefined);
      }
      if (workflowEventLedger) appState.workflowEvents = await workflowEventLedger.loadAll();
      // Sổ cố tình không ràng buộc theo union SecurityEventType: nhật ký bất biến có thể còn giữ
      // những loại sự kiện mà mã nguồn hôm nay đã bỏ, và đọc lên vẫn phải đọc được.
      if (securityEventLedger) appState.securityEvents = await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION) as SecurityEvent[];
      durableState.hydrate(persistedLocalState());
    },
  });

  app.addHook('onRequest', async (request) => {
    const hydrationNeeded = shouldHydrateRuntimeStatePerRequest(process.env, request.url, request.method, {
      requiresAuth: !publicPaths.has(request.url.split('?')[0]),
      carriesCredentials: requestCarriesCredentials(process.env, request.headers),
    });
    if (!hydrationNeeded) return;
    // `enter` dựng lại state rồi mới ghi danh request. Một lần dựng hỏng thì chưa có suất nào được
    // cấp, nên cứ để lỗi nổi lên: không còn gì phải nhả.
    const release = await runtimeStateGate.enter();
    runtimeRequestReleases.set(request, release);
    // Fastify không chạy `onResponse` lẫn `onError` khi client ngắt kết nối giữa chừng: chuyện xảy ra
    // liên tục trên di động: chuyển sóng, khoá màn hình, kéo làm mới, bấm sang màn khác. Thiếu móc
    // này thì suất không bao giờ được nhả, và vì lần dựng state kế tiếp phải chờ nhóm hiện tại rút
    // hết nên *mọi* GET sau đó trên cùng instance chờ vô hạn: nút Tìm kiếm quay mãi không ra kết quả,
    // còn trang đăng nhập đứng ở "Đang đăng nhập..." vì `/api/v1/me` không bao giờ trả lời.
    request.raw.on('close', () => releaseRuntimeRequest(request));
    // Kết nối có thể đã đóng ngay trong lúc request này còn chờ ở cổng. Khi đó sự kiện `close` đã
    // phát xong trước khi người nghe ở trên kịp gắn, nên phải tự kiểm tra một lần.
    if (request.raw.destroyed) releaseRuntimeRequest(request);
  });

  app.addHook('onResponse', async (request, reply) => {
    recordRequestMeasurement(request, reply.statusCode);
    releaseRuntimeRequest(request);
  });

  app.addHook('onError', async (request) => {
    requestStartedAt.delete(request.id);
    releaseRuntimeRequest(request);
  });
}
