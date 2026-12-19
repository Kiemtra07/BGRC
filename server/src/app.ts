import './business-timezone';
import crypto from 'node:crypto';
import path from 'node:path';
import fastify, { FastifyInstance, FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import { 
  UserProfile, 
  Finding, 
  ReportChannel, 
  OrgUnit, 
  ImportBatch, 
  StagingRow,
  EvidenceObject, 
  RevokeEvidenceSchema,
  CreateEvidenceUploadSessionSchema,
  CompleteEvidenceDirectUploadSchema,
  CompleteEvidenceScanSchema,
  canManageEvidenceAtBranch,
  WorkflowEvent,
  SlaExtensionRequest,
  DashboardSummary,
  BranchControlApproveCommandSchema,
  BranchControlRejectCommandSchema,
  BranchLeaderApproveCommandSchema,
  BranchLeaderRejectCommandSchema,
  BulkFindingImportSchema,
  StageFindingImportSchema,
  CommitStagedFindingImportSchema,
  ScheduleStagedFindingImportSchema,
  buildFindingBusinessKey,
  CreateOrgUnitSchema,
  BulkOrgUnitImportSchema,
  BulkOrgUnitImportResult,
  UpdateOrgUnitSchema,
  CreateUserSchema,
  CreateUserDTO,
  CreatedUserResponse,
  BulkUserImportSchema,
  BulkUserImportResult,
  ResetUserPasswordSchema,
  InternalRejectCommandSchema,
  InternalWaiveCommandSchema,
  PaginationQuerySchema,
  SubmitBranchCommandSchema,
  SetFindingSpecialCaseSchema,
  ReassignApprovalRouteSchema,
  ApprovalAssignmentStage,
  FindingApprovalRoute,
  WebFormFindingSchema,
  WebFormFindingDTO,
  ReportSummary,
  ReportDefinition,
  DashboardDefinition,
  ReportFilterQuery,
  ReportFilterSchema,
  CreateReportDefinitionSchema,
  UpdateReportDefinitionSchema,
  CreateDashboardDefinitionSchema,
  inferCoPlusRole,
  businessLineLabels,
  riskLevelLabels,
  REPORT_FIELD_CATALOG,
  REPORT_METRIC_CATALOG,
  isHiddenForRoles,
  UserRole,
  formatReportMetricValue,
  reportHighlightTone,
  REPORT_OPERATOR_CATALOG,
  ReportCatalog,
  ReportCatalogConfiguration,
  ReportFieldKey,
  ReportFilterRule,
  ReportMetricKey,
  FindingApprovalRouteView,
  NextApprovalRecipients,
  ApproverSelectionsDTO,
  SubmitRouteOptions,
  SubmitRouteStep,
  ExecuteHandoverSchema,
  HANDOVER_MAX_ITEMS,
  HandoverRecipientOption,
  HandoverResult,
  HandoverSkippedItem,
  OpenApprovalItem,
  UserOpenItems,
  FindingApprovalStep,
  WorkflowStatus,
  ReportDrillRequest,
  ReportDrillRequestSchema,
  ReportDrillResult,
  ReportRunRequest,
  ReportRunRequestSchema,
  ReportRunResult,
  ReportExportRequestSchema,
  UpdateReportCatalogConfigurationSchema,
  AuditLogEntry,
  AuditLogPage,
  CreateFindingSubItemSchema,
  ReviewFindingSubItemsSchema,
  WorkspaceTarget,
  WorkspaceTargetCommandDTO,
  WorkspaceTargetCommandSchema,
  CreateReportChannelSchema,
  UpdateReportChannelSchema,
  CreateReportSpreadsheetSchema,
  ReportChannelVersion,
  LoginSchema,
  ChangePasswordSchema,
  UpdateUserSchema,
  UpdateUserDTO,
  AuthSessionRecord,
  UpdateAuthenticatorSchema,
  UpdateAuthenticatorResponse,
  ConfirmAuthenticatorEnrollmentSchema,
  ConfirmAuthenticatorEnrollmentResponse,
  StepUpSchema,
  SecuritySettings,
  SecuritySettingsResponse,
  SecuritySettingsSchema,
  mfaPolicyCovers,
  mfaPolicyLabels,
  SetWorkspacePrioritySchema,
  AuditCampaign,
  CreateAuditCampaignSchema,
  UpdateAuditCampaignSchema,
  APP_CAPABILITY_ROLES,
  hasAppCapability,
} from '../../shared/contracts';
import { fileNameDate, formatDate, formatDateTime, formatFilterBound } from '../../shared/date-format';
import { workflowService } from './modules/workflow/workflow-service';
import {
  approvalStageForStatus,
  approvalStagesHeldBy,
  eligibleRecipientsForStage,
  pinnedApproverForStage,
  pinStageApprover,
  reassignApprovalStage,
  addableStagesFor,
  resolveApprovalRoute,
  routeStagesFor,
  strictestWorkflowType,
  submitWorkflowType,
} from './modules/workflow/approval-assignment';
import { insertApprovalAssignmentHistory, type ApprovalAssignmentHistoryWrite } from './repositories/approval-assignment-history';
import { EvidenceStorageStatus, googleDriveService } from './adapters/google-drive';
import { appsScriptDriveGateway } from './adapters/apps-script-drive';
import { pool } from './adapters/postgres';
import {
  createStateRepository,
  StateRepositoryStatus,
} from './repositories/state-repository';
import { PostgresStateRepository } from './repositories/postgres-state';
import type { PostgresPoolLike } from './repositories/postgres-state';
import { PostgresWorkflowEventLedger } from './repositories/workflow-event-ledger';
import { PostgresSecurityEventLedger } from './repositories/security-event-ledger';
import { decodeFindingListCursor, encodeFindingListCursor, PostgresFindingRecords } from './repositories/finding-records';
import { PostgresAuthSecurityState } from './repositories/auth-security-state';
import {
  DRAFT_LIMITS, DRAFT_SCOPES, DraftStoreUnavailableError, FileUserDraftStore, PostgresUserDrafts, UnavailableUserDraftStore,
  type DraftChange, type UserDraftStore,
} from './repositories/user-drafts';
import { insertOutboxEvents, type EnqueueOutboxEvent, PostgresOutbox } from './repositories/outbox';
import { createStagedImportCheckpointEvent } from './modules/ingestion/staged-import-background';
import { initialEvidenceScanDisposition } from './security/evidence-scan-policy';
import { flushPendingEventIds } from './state/security-event-queue';
import { cascadeOrgUnitChange } from './modules/org-unit-cascade';
import {
  IdempotencyRecord,
  IdempotencyStore,
  MemoryIdempotencyStore,
  PostgresIdempotencyStore,
  completeIdempotencyClaim,
} from './repositories/idempotency-store';
import { DurableStateCoordinator } from './state/durable-state-coordinator';
import { StateMergeConflictError, threeWayMergeState } from './state/three-way-state-merge';
import { RuntimeStateGate, requestCarriesCredentials, shouldHydrateRuntimeStatePerRequest } from './state/runtime-request-lock';
import { addSlaDays, calendarDate, runSlaEvaluation, slaDaysRemaining, slaWorker, toCalendarDateString } from './worker/sla-worker';
import { shouldStartEmbeddedSlaRuntime, startDailySlaRuntime } from './worker/sla-scheduler';
import { HttpProblem, normalizeProblem, sendProblem, workflowErrorToProblem } from './http/problem';
import {
  buildAttachmentContentDisposition,
  buildInlineContentDisposition,
  isInlineSafeMimeType,
} from './http/content-disposition';
import { FullReportExport, ReportExportTone, renderReportHtml, renderReportXlsx } from './report-export';
import { metricNumberFormat } from './report-xlsx';
import {
  branchScopeTypeForRole,
  hasFindingAccess,
  requireAdmin,
  requireRoles,
  resolveLocalUser,
} from './security/access-control';
import { hashPassword, verifyPassword } from './security/password';
import { AuthSessionStore } from './security/session-store';
import { PostgresAuthSessions } from './repositories/auth-sessions';
import { SnapshotSessionBackend, TableSessionBackend, type SessionBackend } from './security/session-backend';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
  matchingTotpCounter,
} from './security/totp';
import { validateEvidenceContent } from './security/evidence-content';
import {
  createGoogleDriveOAuthState,
  decryptGoogleDriveRefreshToken,
  encryptGoogleDriveRefreshToken,
  verifyGoogleDriveOAuthState,
} from './security/google-drive-oauth-state';
import { createAuthorizationUrl, exchangeCode } from './security/google-oidc-client';
import { sortWatchTargets } from './modules/workspace/workspace-priority';
import { canAccessCampaign, validateCampaignTransition } from './modules/campaigns/campaign-service';
import { CampaignDocumentImportError, extractCampaignImportDraft } from './modules/campaigns/campaign-document-import';
import { FindingDocumentImportError, parseFindingDocx, parseFindingPdf } from './modules/ingestion/finding-document-import';
import { createSupabaseAuthAdapter, SupabaseAuthAdapter } from './auth/supabase-auth';

export const app: FastifyInstance = fastify({
  logger: process.env.NODE_ENV !== 'test',
  // Trên Vercel mọi yêu cầu đi qua edge proxy, nên nếu không tin x-forwarded-for thì req.ip luôn
  // là IP của proxy và nhật ký an ninh sẽ ghi cùng một địa chỉ cho tất cả mọi người. Bật ở đây
  // chỉ ảnh hưởng tới việc ghi nhật ký — không có quyết định phân quyền nào dựa trên IP.
  trustProxy: process.env.TRUST_PROXY === 'true' || process.env.VERCEL === '1',
});

// Register plugins
const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);
app.register(cors, { origin: allowedOrigins, credentials: true });

/**
 * Header bảo mật cho mọi phản hồi của API.
 *
 * Lưu ý về phạm vi: trên Vercel, tài liệu SPA được phục vụ tĩnh qua rewrite `/(.*) -> /index.html`
 * và KHÔNG đi qua Fastify, nên bộ header tương ứng cho trang web nằm ở `vercel.json`. Hook này lo
 * phần API — đáng kể nhất là luồng minh chứng và tệp HTML báo cáo, hai nơi nội dung do người dùng
 * cấp được trả về từ chính origin của ứng dụng.
 */
const API_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // Tệp HTML báo cáo tự chứa toàn bộ CSS trong thẻ <style> nội tuyến và không nạp gì từ bên ngoài.
  "img-src 'self' data:",
  "style-src 'unsafe-inline'",
].join('; ');

interface RequestMeasurement { durationMs: number; statusCode: number; path: string; }
const requestStartedAt = new Map<string, number>();
const requestMeasurements: RequestMeasurement[] = [];
const REQUEST_MEASUREMENT_LIMIT = 500;
let lastSuccessfulSlaRunAt: string | null = null;

function recordRequestMeasurement(request: FastifyRequest, statusCode: number): void {
  const startedAt = requestStartedAt.get(request.id);
  requestStartedAt.delete(request.id);
  if (!startedAt || !request.url.startsWith('/api/')) return;
  requestMeasurements.push({ durationMs: Math.max(0, Date.now() - startedAt), statusCode, path: request.url.split('?')[0] });
  if (requestMeasurements.length > REQUEST_MEASUREMENT_LIMIT) requestMeasurements.splice(0, requestMeasurements.length - REQUEST_MEASUREMENT_LIMIT);
}

function percentile(values: number[], percentileValue: number): number {
  if (!values.length) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * percentileValue) - 1)];
}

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

const internalSlaPath = '/api/v1/internal/sla/run';
const internalOutboxPath = '/api/v1/internal/outbox/run';
const evidenceScanCallbackPrefix = '/api/v1/internal/evidence-scans/';
const isEvidenceScanCallbackPath = (path: string): boolean => /^\/api\/v1\/internal\/evidence-scans\/[^/]+\/complete$/.test(path);
const publicPaths = new Set([
  '/api/v1/health',
  '/api/v1/ready',
  '/api/v1/auth/login',
  '/api/v1/auth/logout',
  '/api/v1/auth/refresh',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/google',
  '/api/v1/auth/google/callback',
  internalSlaPath,
  internalOutboxPath,
]);
const requestUsers = new WeakMap<FastifyRequest, UserProfile>();
const requestSessions = new WeakMap<FastifyRequest, Promise<AuthSessionRecord | undefined>>();

/** Phiên của yêu cầu, tra một lần: các bước sau (xác thực lại, chẩn đoán) dùng lại kết quả thay vì hỏi nơi lưu thêm. */
function resolveRequestSession(request: FastifyRequest): Promise<AuthSessionRecord | undefined> {
  let pending = requestSessions.get(request);
  if (!pending) {
    pending = sessionBackend.resolve(cookieValue(request, 'audit_bgs_session') ?? '');
    requestSessions.set(request, pending);
  }
  return pending;
}
const idempotencyRequests = new WeakMap<FastifyRequest, { cacheKey: string; requestHash: string; claimToken?: string; claimed: boolean }>();
let authSessionStore: AuthSessionStore;
let sessionBackend: SessionBackend;
const supabaseAuthAdapter: SupabaseAuthAdapter | undefined = process.env.AUTH_MODE === 'supabase'
  && process.env.SUPABASE_URL
  && (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY)
  ? createSupabaseAuthAdapter({
      url: process.env.SUPABASE_URL,
      publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY ?? '',
      secretKey: process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY,
    })
  : undefined;

function cookieValue(request: FastifyRequest, name: string): string | undefined {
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

const unsafeHttpMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSRF_COOKIE = 'audit_bgs_csrf';
const CSRF_HEADER = 'x-csrf-token';
const CSRF_TOKEN_TTL_SECONDS = 8 * 60 * 60;
const STEP_UP_TTL_MS = 10 * 60 * 1_000;

type CookieReply = { header(name: string, value: string | string[]): unknown };

function csrfCookieValue(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function csrfCookie(token: string, maxAge: number): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function hasBrowserSessionCookie(request: FastifyRequest): boolean {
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
function isTrustedWriteOrigin(request: FastifyRequest, origin: string): boolean {
  if (allowedOrigins.includes(origin)) return true;
  return origin === `${request.protocol}://${request.host}`;
}

function assertTrustedOriginForCookieWrite(request: FastifyRequest): void {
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

async function createAuthenticatedSession(user: UserProfile, reply: CookieReply): Promise<string> {
  const session = await sessionBackend.create(user.id);
  await persistSessionChange();
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const csrfToken = csrfCookieValue();
  reply.header('set-cookie', [
    `audit_bgs_session=${encodeURIComponent(session.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}`,
    csrfCookie(csrfToken, CSRF_TOKEN_TTL_SECONDS),
  ]);
  return session.record.expiresAt;
}

function supabaseAccessToken(request: FastifyRequest): string | undefined {
  const cookie = cookieValue(request, 'audit_bgs_supabase_access');
  if (cookie) return cookie;
  const authorization = request.headers.authorization;
  return authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : undefined;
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

app.addHook('preHandler', async (request) => {
  assertTrustedOriginForCookieWrite(request);

  const requestPath = request.url.split('?')[0];
  if (publicPaths.has(requestPath) || isEvidenceScanCallbackPath(requestPath)) return;
  if (process.env.AUTH_MODE === 'supabase') {
    const accessToken = supabaseAccessToken(request);
    const authUser = accessToken && supabaseAuthAdapter ? await supabaseAuthAdapter.verifyAccessToken(accessToken) : null;
    const sessionUser = authUser
      ? appUsers.find(item => item.isActive && (item.authUserId === authUser.id || item.email.toLocaleLowerCase('en-US') === authUser.email?.toLocaleLowerCase('en-US')))
      : undefined;
    if (!sessionUser) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Vui lòng đăng nhập để tiếp tục.');
    requestUsers.set(request, sessionUser);
    return;
  }
  const allowTestUserHeader = process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_USER_HEADER !== 'false';
  let user: UserProfile;
  if (allowTestUserHeader && request.headers['x-user-id']) {
    user = resolveLocalUser(request.headers['x-user-id'], appUsers);
  } else {
    const session = await resolveRequestSession(request);
    const sessionUser = session ? appUsers.find(item => item.id === session.userId && item.isActive) : undefined;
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

// ----------------------------------------------------
// STATE REPOSITORY (In-memory seeded state synced with schema)
// ----------------------------------------------------

/**
 * The head office is the non-demo root of the organization tree. Production deliberately starts
 * without fabricated branches/users/findings, but the admin organization form still needs a stable
 * parent before a real cluster can be created. Keep this root deterministic so an empty Postgres
 * snapshot can bootstrap the real organization tree without re-enabling demo data.
 */
function createHeadOfficeOrgUnit(): OrgUnit {
  const now = new Date().toISOString();
  return {
    id: 'org-ho',
    code: 'HO_AUDIT',
    name: 'Ban Kiểm Toán Nội Bộ & Hội Sở',
    type: 'HEAD_OFFICE',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

export function ensureHeadOfficeOrgUnit(units: OrgUnit[]): OrgUnit[] {
  return units.some(unit => unit.type === 'HEAD_OFFICE')
    ? units
    : [createHeadOfficeOrgUnit(), ...units];
}

let orgUnits: OrgUnit[] = [
  createHeadOfficeOrgUnit(),
  { id: 'org-team-credit-audit', code: 'TEAM_CREDIT_AUDIT_01', name: 'Nhóm Kiểm toán Tín dụng 01', type: 'INTERNAL_TEAM', parentId: 'org-ho', leaderUserId: 'user-internal-supervisor', leaderName: 'Trần Lãnh Đạo (Giám Đốc Ban Kiểm Toán)', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-team-compliance', code: 'TEAM_COMPLIANCE_01', name: 'Nhóm Giám sát Tuân thủ 01', type: 'INTERNAL_TEAM', parentId: 'org-ho', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-cluster-tn', code: 'CUM_TAY_NGUYEN', name: 'Cụm Tây Nguyên', type: 'CLUSTER', parentId: 'org-ho', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-cluster-hcm', code: 'CUM_TPHCM', name: 'Cụm TP. Hồ Chí Minh', type: 'CLUSTER', parentId: 'org-ho', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-cluster-mb', code: 'CUM_MIEN_BAC', name: 'Cụm Miền Bắc', type: 'CLUSTER', parentId: 'org-ho', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-br-635', code: '635', name: 'Chi nhánh Nam Buôn Hồ', type: 'BRANCH', parentId: 'org-cluster-tn', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-br-428', code: '428', name: 'Chi nhánh Bình Tây Sài Gòn', type: 'BRANCH', parentId: 'org-cluster-hcm', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-br-102', code: '102', name: 'Chi nhánh Hà Nội', type: 'BRANCH', parentId: 'org-cluster-mb', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-dept-635-qlkh1', code: '635-QLKH1', name: 'Phòng QLKH 1', type: 'DEPARTMENT', parentId: 'org-br-635', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-dept-635-pgd1', code: '635-PGD-NBH1', name: 'PGD Nam Buôn Hồ 1', type: 'DEPARTMENT', parentId: 'org-br-635', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-dept-635-control', code: '635-KSCN', name: 'Phòng Kiểm soát chi nhánh', type: 'DEPARTMENT', parentId: 'org-br-635', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-dept-428-control', code: '428-KSCN', name: 'Phòng Kiểm soát chi nhánh', type: 'DEPARTMENT', parentId: 'org-br-428', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  // Demo hồ sơ find-002 / find-003 name these phòng; without the org units they describe a
  // department that does not exist, which department-level scoping cannot resolve.
  { id: 'org-dept-428-qlkh2', code: '428-QLKH2', name: 'Phòng QLKH 2', type: 'DEPARTMENT', parentId: 'org-br-428', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-dept-102-control', code: '102-KSCN', name: 'Phòng Kiểm soát chi nhánh', type: 'DEPARTMENT', parentId: 'org-br-102', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'org-dept-102-qlkh1', code: '102-QLKH1', name: 'Phòng QLKH 1', type: 'DEPARTMENT', parentId: 'org-br-102', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
];

/**
 * Demo directory. Names, usernames and role codes follow the CoPlus handbook so an account that
 * signs the Tiểu biên bản upstream is recognisably the same account that tracks its remediation
 * here. `roles` stays the capability set the workflow engine authorises against; `coplusRole` is
 * the code those capabilities are granted through.
 */
let appUsers: UserProfile[] = [
  {
    id: 'user-admin',
    username: 'admin.hethong',
    email: 'admin.hethong@bidv.com.vn',
    googleWorkspaceEmail: 'admin.hethong@bidv.com.vn',
    fullName: 'Quản trị hệ thống',
    portal: 'INTERNAL',
    roles: ['ADMIN'],
    primaryRole: 'ADMIN',
    coplusRole: 'ADMIN_HT',
    isActive: true,
    scopes: [{ scopeType: 'ALL' }],
  },
  {
    id: 'user-internal-supervisor',
    username: 'linhlbk',
    email: 'linhlbk@bidv.com.vn',
    googleWorkspaceEmail: 'linhlbk@bidv.com.vn',
    fullName: 'Lê Bá Khánh Linh',
    portal: 'INTERNAL',
    roles: ['SUPERVISOR', 'INTERNAL_APPROVER'],
    primaryRole: 'SUPERVISOR',
    coplusRole: 'GD_KTGSTT',
    orgUnitId: 'org-team-credit-audit',
    internalTeamId: 'org-team-credit-audit',
    internalTeamName: 'Nhóm Kiểm toán Tín dụng 01',
    teamRole: 'LEAD',
    isActive: true,
    scopes: [{ scopeType: 'ALL' }],
  },
  {
    id: 'user-internal-officer',
    username: 'bachtd',
    email: 'bachtd@bidv.com.vn',
    googleWorkspaceEmail: 'bachtd@bidv.com.vn',
    fullName: 'Trần Đức Bách',
    portal: 'INTERNAL',
    roles: ['INTERNAL_OFFICER'],
    primaryRole: 'INTERNAL_OFFICER',
    coplusRole: 'CB1_KTGSTT',
    orgUnitId: 'org-team-credit-audit',
    internalTeamId: 'org-team-credit-audit',
    internalTeamName: 'Nhóm Kiểm toán Tín dụng 01',
    teamRole: 'MEMBER',
    isActive: true,
    scopes: [{ scopeType: 'ALL' }],
  },
  {
    id: 'user-branch-controller-635',
    username: 'lyltk1',
    email: 'lyltk1@bidv.com.vn',
    googleWorkspaceEmail: 'lyltk1@bidv.com.vn',
    fullName: 'Lê Trần Khánh Ly',
    portal: 'BRANCH',
    roles: ['BRANCH_CONTROLLER'],
    primaryRole: 'BRANCH_CONTROLLER',
    coplusRole: 'CB_GSKT_TH',
    clusterName: 'Cụm Tây Nguyên',
    branchCode: '635',
    branchName: 'Chi nhánh Nam Buôn Hồ',
    department: 'Phòng Kiểm soát chi nhánh',
    orgUnitId: 'org-dept-635-control',
    isActive: true,
    scopes: [{ scopeType: 'BRANCH', orgUnitCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', departmentName: 'Phòng Kiểm soát chi nhánh' }],
  },
  {
    id: 'user-branch-635',
    username: 'cbht635',
    email: 'cbht635@bidv.com.vn',
    googleWorkspaceEmail: 'cbht635@bidv.com.vn',
    fullName: 'Cán bộ hỗ trợ Chi nhánh 635',
    portal: 'BRANCH',
    roles: ['BRANCH_INPUT'],
    primaryRole: 'BRANCH_INPUT',
    coplusRole: 'CBHT_CN',
    clusterName: 'Cụm Tây Nguyên',
    branchCode: '635',
    branchName: 'Chi nhánh Nam Buôn Hồ',
    department: 'Phòng QLKH 1',
    orgUnitId: 'org-dept-635-qlkh1',
    isActive: true,
    scopes: [{ scopeType: 'BRANCH', orgUnitCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', departmentName: 'Phòng QLKH 1' }],
  },
];

// Password hashes are salt$digest of the password alone, so renaming an account keeps its password.
const localCredentialDirectory = [
  { userId: 'user-admin', username: 'admin.hethong', passwordHash: 'scrypt$Iz-9-bO6hiTIOLX98U_7eA$EVcAruaxiY8MajQHWtmaspzx4cYKGqHQZ0FRYT3t8w2mRXhmv89aFfhTA6Y0FXTllT_AEz-5jPN4JLhg1xfORw' },
  { userId: 'user-internal-supervisor', username: 'linhlbk', passwordHash: 'scrypt$zAXoKo_uSEcAI8Dvpv8hRw$UJzSMH8-o7huRxrV6WFS_d_GMTCmGGbhk5HyIKGuMkZj7R5s__dIHpQyAGMyKWkbdTIwijGhdGYoUOTKzNc7QA' },
  { userId: 'user-internal-officer', username: 'bachtd', passwordHash: 'scrypt$lVdTI3PuwA54RehGTQZBxQ$IGT21IRWsvZrqmdrQ-zUJXRkaDq0YXAWN13QHvp_EcYWMcS4z6DHoTDTmJT0xT54dBLUR6Fl4C5gWOSvwTBKcw' },
  { userId: 'user-branch-635', username: 'cbht635', passwordHash: 'scrypt$UXll5zvffNMvKlxnna_zug$BtNbTsIRF1lwmfw_v6XMmUp6QlIUYNflrLcWv-za0kWtFhWN_U37jvUnqLWp_NY3jKC17qBD4Ww4cRlp5EhlrA' },
  { userId: 'user-branch-controller-635', username: 'lyltk1', passwordHash: 'scrypt$nvyImPhtUF9nPkzkyy23Mg$420xPsZvvCZdtmQphbG8SyekPNOhR4rR_BOk-LX5eLydqrAj6HnagKgple4hUgZ6IFBPMamSKwqcJj6l3Xx9xw' },
] as const;

/**
 * Snapshot of the demo directory as written in code, taken before persisted state is hydrated over
 * `appUsers`. The five demo personas are defined here, not by an administrator, so this stays the
 * source of truth for their identity and CoPlus role code across restarts.
 */
const seedUserDirectory: UserProfile[] = appUsers.map(user => structuredClone(user));

let auditCampaigns: AuditCampaign[] = [{
  id: 'campaign-regular-2026', code: 'TX-2026', name: 'Kiểm tra thường xuyên 2026',
  decisionNo: 'QĐ-KTNB-2026', startDate: '2026-01-01', endDate: '2026-12-31', status: 'ACTIVE',
  leadUserId: 'user-internal-supervisor',
  members: [
    { userId: 'user-internal-supervisor', memberRole: 'LEAD', assignedBranchCodes: ['635', '428', '102'] },
    { userId: 'user-internal-officer', memberRole: 'MEMBER', assignedBranchCodes: ['635', '428', '102'] },
  ],
  branchCodes: ['635', '428', '102'], reportChannelIds: ['chan-audit-bgs'], driveProvisionStatus: 'NOT_CONFIGURED',
  version: 1, createdByUserId: 'user-admin', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}];

const defaultSlaConfig = () => ({
  defaultDays: 15,
  highRiskDays: 7,
  mediumRiskDays: 15,
  lowRiskDays: 30,
  escalationAfterDaysOverdue: 1,
  reminderDaysBefore: [3, 1],
  businessDaysOnly: false,
  holidayDates: [],
});

/** Accepts a stored value only when it is a whole number at or above `minimum`. */
const wholeNumberAtLeast = (value: unknown, minimum: number): number | undefined =>
  Number.isInteger(value) && (value as number) >= minimum ? value as number : undefined;

function normalizedSlaConfig(config?: ReportChannel['slaConfig']) {
  const fallback = defaultSlaConfig();
  return {
    defaultDays: wholeNumberAtLeast(config?.defaultDays, 1) ?? fallback.defaultDays,
    highRiskDays: wholeNumberAtLeast(config?.highRiskDays, 1) ?? fallback.highRiskDays,
    mediumRiskDays: wholeNumberAtLeast(config?.mediumRiskDays, 1) ?? fallback.mediumRiskDays,
    lowRiskDays: wholeNumberAtLeast(config?.lowRiskDays, 1) ?? fallback.lowRiskDays,
    escalationAfterDaysOverdue: wholeNumberAtLeast(config?.escalationAfterDaysOverdue, 0) ?? fallback.escalationAfterDaysOverdue,
    reminderDaysBefore: Array.isArray(config?.reminderDaysBefore) && config.reminderDaysBefore.every(day => Number.isInteger(day) && day >= 0)
      ? config.reminderDaysBefore : fallback.reminderDaysBefore,
    businessDaysOnly: config?.businessDaysOnly === true,
    holidayDates: Array.isArray(config?.holidayDates)
      ? [...new Set(config.holidayDates.filter(date => {
        try { calendarDate(date); return true; } catch { return false; }
      }))].sort()
      : fallback.holidayDates,
  };
}

function defaultSchemaConfig(channelCode = 'report_type'): NonNullable<ReportChannel['schemaConfig']> {
  return {
    tableName: channelCode.toLowerCase(),
    fields: [],
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    formTemplate: {
      name: 'Mẫu nhập báo cáo',
      source: 'MANUAL',
      presentationMode: 'CASE_REVIEW',
      allowEvidenceAttachments: true,
      blocks: [{ id: 'section_default', type: 'SECTION', title: 'Thông tin báo cáo', width: 'FULL' }],
    },
  };
}

function defaultWorkflowConfig(channelId = '', workflowType: 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' = 'TWO_TIER'): NonNullable<ReportChannel['workflowConfig']> {
  const branchStage = {
    stageId: 'branch-remediation',
    stageName: 'Chi nhánh khắc phục',
    statusCode: 'PENDING' as const,
    allowedRoles: ['BRANCH_INPUT' as const],
    availableButtons: [],
  };
  const branchControlStage = {
    stageId: 'branch-control',
    stageName: 'Kiểm soát chi nhánh',
    statusCode: 'SUBMITTED_BRANCH' as const,
    allowedRoles: ['BRANCH_CONTROLLER' as const],
    availableButtons: [],
  };
  const headOfficeStage = {
    stageId: 'head-office-approval',
    stageName: 'Phê duyệt HT',
    statusCode: 'SUBMITTED_INTERNAL' as const,
    allowedRoles: ['INTERNAL_APPROVER' as const, 'SUPERVISOR' as const],
    availableButtons: [],
  };
  const branchLeaderStage = {
    stageId: 'branch-leader',
    stageName: 'Lãnh đạo chi nhánh',
    statusCode: 'SUBMITTED_BRANCH_LEADER' as const,
    allowedRoles: ['BRANCH_LEADER' as const],
    availableButtons: [],
  };
  return {
    id: `workflow-${channelId || 'draft'}`,
    channelId,
    workflowType,
    stages: workflowType === 'ONE_TIER'
      ? [branchStage, headOfficeStage]
      : workflowType === 'THREE_TIER'
        ? [branchStage, branchControlStage, branchLeaderStage, headOfficeStage]
        : [branchStage, branchControlStage, headOfficeStage],
  };
}

function defaultIntegrationConfig(): NonNullable<ReportChannel['integrationConfig']> {
  return {
    googleSheets: {
      enabled: false,
      sheetName: 'AuditBGS',
      syncMode: 'APPEND',
    },
    email: {
      enabled: false,
      sendOnSubmission: true,
      sendBeforeDeadline: true,
      sendWhenOverdue: true,
      sendTime: '08:00',
      recipientRoles: ['INTERNAL_APPROVER'],
      additionalRecipients: [],
      subjectTemplate: '[Audit BGS] {{reportName}} - {{status}}',
    },
  };
}

function normalizedReportChannel(channel: ReportChannel): ReportChannel {
  const configVersion = Number.isInteger(channel.configVersion) && channel.configVersion > 0 ? channel.configVersion : 1;
  const currentVersionId = channel.currentVersionId || `${channel.id}-v${configVersion}`;
  const workflowType = channel.workflowConfig?.workflowType === 'ONE_TIER'
    ? 'ONE_TIER'
    : channel.workflowConfig?.workflowType === 'THREE_TIER' ? 'THREE_TIER' : 'TWO_TIER';
  return {
    ...channel,
    configVersion,
    currentVersionId,
    schemaConfig: channel.schemaConfig ?? defaultSchemaConfig(channel.code),
    workflowConfig: channel.workflowConfig
      ? { ...channel.workflowConfig, id: `${currentVersionId}-workflow`, channelId: channel.id, workflowType }
      : { ...defaultWorkflowConfig(channel.id, workflowType), id: `${currentVersionId}-workflow` },
    slaConfig: normalizedSlaConfig(channel.slaConfig),
    integrationConfig: channel.integrationConfig ?? defaultIntegrationConfig(),
  };
}

let reportChannels: ReportChannel[] = [
  {
    id: 'chan-audit-bgs',
    code: 'AUDIT_BGS',
    name: 'Kiểm toán Tín dụng & Sai sót BGS Thường xuyên',
    description: 'Kênh báo cáo kiểm toán thường xuyên theo Quyết định định kỳ toàn quốc.',
    category: 'REGULAR_AUDIT',
    icon: 'ShieldAlert',
    badgeColor: 'blue',
    inputMethods: ['EXCEL_IMPORT', 'WEB_FORM'],
    issuingDepartment: 'Ban Kiểm toán Nội bộ',
    slaConfig: defaultSlaConfig(),
    isActive: true,
    configVersion: 1,
    currentVersionId: 'chan-audit-bgs-v1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'chan-aml',
    code: 'COMPLIANCE_AML',
    name: 'Giám sát Tuân thủ & Phòng chống Rửa tiền (AML)',
    description: 'Theo dõi các sự vụ phát sinh từ hệ thống lọc giao dịch đáng ngờ.',
    category: 'COMPLIANCE_AML',
    icon: 'FileSpreadsheet',
    badgeColor: 'emerald',
    inputMethods: ['EXCEL_IMPORT', 'WEB_FORM'],
    issuingDepartment: 'Khối Giám sát & Tuân thủ',
    slaConfig: defaultSlaConfig(),
    isActive: true,
    configVersion: 1,
    currentVersionId: 'chan-aml-v1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'chan-op-risk',
    code: 'OPERATIONAL_RISK',
    name: 'Báo cáo Rủi ro Vận hành & Sự vụ Chi nhánh',
    description: 'Kênh tiếp nhận các sự cố vận hành phát sinh đột xuất.',
    category: 'OPERATIONAL_RISK',
    icon: 'Flame',
    badgeColor: 'purple',
    inputMethods: ['WEB_FORM'],
    issuingDepartment: 'Khối Quản trị Rủi ro',
    slaConfig: defaultSlaConfig(),
    isActive: true,
    configVersion: 1,
    currentVersionId: 'chan-oprisk-v1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

let findings: Finding[] = [
  {
    id: 'find-001',
    channelId: 'chan-audit-bgs',
    channelCode: 'AUDIT_BGS',
    channelName: 'Kiểm toán Tín dụng & Sai sót BGS Thường xuyên',
    channelVersionId: 'v1',
    workflowVersionId: 'wf-v1',
    slaPolicyVersionId: 'sla-v1',
    cif: '10482910',
    customerName: 'Công ty TNHH Cà Phê Tây Nguyên Xanh',
    clusterName: 'Cụm Tây Nguyên',
    branchCode: '635',
    branchName: 'Chi nhánh Nam Buôn Hồ',
    department: 'Phòng QLKH 1',
    decisionNo: 'QĐ-KTNB-2026/08',
    auditDate: '2026-08-15',
    inspectorName: 'Lê Cán Bộ Kiểm Tra',
    creditBalance: 14500,
    loanGroup: 'Nhóm 1',
    collateralValue: 22000,
    loanPurpose: 'Bổ sung vốn lưu động thu mua cà phê vụ mùa 2026',
    officerName: 'Phạm Cán Bộ QLKH',
    deptHeadName: 'Trần Trưởng Phòng',
    errorCode: 'TD01.01',
    inspectionTeamCode: '635.2026.1',
    sourceRecordCode: '635.TBBTD.2026.1',
    businessLine: 'TIN_DUNG',
    riskLevel: 'CAO',
    penaltyProposalCode: '1.1.2',
    referenceDocument: 'QĐ 1234/QĐ-BIDV về cấp tín dụng',
    errorGroup: 'TD01',
    errorTitle: 'Chưa thu thập đầy đủ chứng từ giải ngân mục đích sử dụng vốn',
    description: 'Khách hàng chưa cung cấp hóa đơn GTGT điện tử đợt giải ngân ngày 10/05/2026 trị giá 3.5 tỷ VNĐ theo cam kết hợp đồng tín dụng.',
    quantity: 1,
    exposureAmount: 3500,
    workflowStatus: 'PENDING',
    slaStatus: 'DUE_SOON',
    version: 1,
    deadlineDate: '2026-08-30',
    isOverdue: false,
    evidenceCount: 0,
    createdAt: '2026-08-15T08:00:00.000Z',
    updatedAt: '2026-08-15T08:00:00.000Z',
  },
  {
    id: 'find-002',
    channelId: 'chan-audit-bgs',
    channelCode: 'AUDIT_BGS',
    channelName: 'Kiểm toán Tín dụng & Sai sót BGS Thường xuyên',
    channelVersionId: 'v1',
    workflowVersionId: 'wf-v1',
    slaPolicyVersionId: 'sla-v1',
    cif: '10849201',
    customerName: 'Doanh nghiệp Tư nhân Vận tải Hoàng Long',
    clusterName: 'Cụm TP. Hồ Chí Minh',
    branchCode: '428',
    branchName: 'Chi nhánh Bình Tây Sài Gòn',
    department: 'Phòng QLKH 2',
    decisionNo: 'QĐ-KTNB-2026/08',
    auditDate: '2026-08-15',
    inspectorName: 'Lê Cán Bộ Kiểm Tra',
    creditBalance: 8200,
    loanGroup: 'Nhóm 1',
    collateralValue: 15000,
    loanPurpose: 'Mua xe đầu kéo vận tải container',
    officerName: 'Nguyễn Văn Minh',
    deptHeadName: 'Lê Quốc Bảo',
    errorCode: 'TD02.05',
    inspectionTeamCode: '428.2026.1',
    sourceRecordCode: '428.TBBTD.2026.1',
    businessLine: 'TIN_DUNG',
    riskLevel: 'TRUNG_BINH',
    penaltyProposalCode: '5.3.2',
    referenceDocument: 'QĐ 1234/QĐ-BIDV về hồ sơ pháp lý',
    errorGroup: 'TD02',
    errorTitle: 'Chưa hoàn tất đăng ký biến động giao dịch bảo đảm tài sản',
    description: 'Hồ sơ thế chấp quyền sử dụng đất số AB123456 chưa có dấu xác nhận của Văn phòng Đăng ký đất đai chi nhánh Quận 6.',
    quantity: 1,
    exposureAmount: 4200,
    workflowStatus: 'SUBMITTED_BRANCH',
    slaStatus: 'ON_TRACK',
    version: 2,
    deadlineDate: '2026-09-10',
    isOverdue: false,
    resolutionNotes: 'Chi nhánh đã nộp hồ sơ xin cấp sổ và bổ sung phiếu hẹn của VP Đăng ký đất đai.',
    evidenceCount: 1,
    createdAt: '2026-08-15T08:00:00.000Z',
    updatedAt: '2026-08-20T10:30:00.000Z',
  },
  {
    id: 'find-003',
    channelId: 'chan-audit-bgs',
    channelCode: 'AUDIT_BGS',
    channelName: 'Kiểm toán Tín dụng & Sai sót BGS Thường xuyên',
    channelVersionId: 'v1',
    workflowVersionId: 'wf-v1',
    slaPolicyVersionId: 'sla-v1',
    cif: '10993821',
    customerName: 'Công ty CP May Xuất Khẩu Hà Nội',
    clusterName: 'Cụm Miền Bắc',
    branchCode: '102',
    branchName: 'Chi nhánh Hà Nội',
    department: 'Phòng QLKH 1',
    decisionNo: 'QĐ-KTNB-2026/07',
    auditDate: '2026-07-20',
    inspectorName: 'Vũ Kiểm Toán Viên',
    creditBalance: 25000,
    loanGroup: 'Nhóm 1',
    collateralValue: 40000,
    errorCode: 'TD03.02',
    inspectionTeamCode: '102.2026.1',
    sourceRecordCode: '102.TBBTD.2026.1',
    businessLine: 'TIN_DUNG',
    riskLevel: 'CAO',
    penaltyProposalCode: '7.4',
    referenceDocument: 'QĐ 5678/QĐ-BIDV về mục đích vay vốn',
    errorGroup: 'TD03',
    errorTitle: 'Biên bản kiểm tra thực địa sau vay vượt quá 90 ngày',
    description: 'Chưa thực hiện kiểm tra tình hình hoạt động kho xưởng định kỳ Quý 2/2026.',
    quantity: 1,
    exposureAmount: 6000,
    workflowStatus: 'SUBMITTED_INTERNAL',
    slaStatus: 'ON_TRACK',
    version: 3,
    deadlineDate: '2026-08-28',
    isOverdue: false,
    resolutionNotes: 'Cán bộ đã lập biên bản kiểm tra thực tế kho xưởng ngày 18/08/2026, đính kèm đầy đủ ảnh chụp và hóa đơn xuất nhập kho.',
    evidenceCount: 2,
    createdAt: '2026-07-20T08:00:00.000Z',
    updatedAt: '2026-08-22T14:15:00.000Z',
  },
  {
    id: 'find-004',
    channelId: 'chan-audit-bgs',
    channelCode: 'AUDIT_BGS',
    channelName: 'Kiểm toán Tín dụng & Sai sót BGS Thường xuyên',
    channelVersionId: 'v1',
    workflowVersionId: 'wf-v1',
    slaPolicyVersionId: 'sla-v1',
    cif: '10482910',
    customerName: 'Công ty TNHH Cà Phê Tây Nguyên Xanh',
    clusterName: 'Cụm Tây Nguyên',
    branchCode: '635',
    branchName: 'Chi nhánh Nam Buôn Hồ',
    department: 'Phòng QLKH 1',
    decisionNo: 'QĐ-KTNB-2026/08',
    auditDate: '2026-08-15',
    inspectorName: 'Lê Cán Bộ Kiểm Tra',
    creditBalance: 14500,
    loanGroup: 'Nhóm 1',
    collateralValue: 22000,
    loanPurpose: 'Bổ sung vốn lưu động thu mua cà phê vụ mùa 2026',
    officerName: 'Phạm Cán Bộ QLKH',
    deptHeadName: 'Trần Trưởng Phòng',
    errorCode: 'TD05.05',
    inspectionTeamCode: '635.2026.1',
    sourceRecordCode: '635.TBBTD.2026.2',
    businessLine: 'PHI_TIN_DUNG',
    riskLevel: 'THAP',
    penaltyProposalCode: '9.1.4',
    referenceDocument: 'QĐ 5678/QĐ-BIDV về kiểm tra sau vay',
    errorGroup: 'TD05',
    errorTitle: 'Chưa rà soát đầy đủ điều kiện giải ngân',
    description: 'Hồ sơ giải ngân chưa có biên bản đối chiếu điều kiện cấp tín dụng theo danh mục kiểm tra bắt buộc.',
    quantity: 1,
    exposureAmount: 2100,
    workflowStatus: 'SUBMITTED_BRANCH',
    slaStatus: 'ON_TRACK',
    version: 2,
    deadlineDate: '2026-09-05',
    isOverdue: false,
    resolutionNotes: 'Chi nhánh đã bổ sung biên bản đối chiếu và gửi Kiểm soát chi nhánh xem xét.',
    evidenceCount: 0,
    createdAt: '2026-08-15T08:05:00.000Z',
    updatedAt: '2026-08-23T09:10:00.000Z',
  }
];

let workflowEvents: WorkflowEvent[] = [
  {
    id: 'evt-001',
    findingId: 'find-002',
    command: 'SUBMIT_BRANCH',
    fromStatus: 'PENDING',
    toStatus: 'SUBMITTED_BRANCH',
    actorUserId: 'user-branch-428',
    actorName: 'Nguyễn Văn Minh',
    actorRole: 'BRANCH_INPUT',
    notes: 'Chi nhánh đã nộp hồ sơ xin cấp sổ và bổ sung phiếu hẹn của VP Đăng ký đất đai.',
    createdAt: '2026-08-20T10:30:00.000Z',
  },
  {
    id: 'evt-002',
    findingId: 'find-003',
    command: 'SUBMIT_BRANCH',
    fromStatus: 'PENDING',
    toStatus: 'SUBMITTED_BRANCH',
    actorUserId: 'user-branch-102',
    actorName: 'Trần Văn Cán Bộ',
    actorRole: 'BRANCH_INPUT',
    notes: 'Đã hoàn thành kiểm tra kho xưởng thực tế.',
    createdAt: '2026-08-21T09:00:00.000Z',
  },
  {
    id: 'evt-003',
    findingId: 'find-003',
    command: 'BRANCH_CONTROL_APPROVE',
    fromStatus: 'SUBMITTED_BRANCH',
    toStatus: 'SUBMITTED_INTERNAL',
    actorUserId: 'user-branch-controller-102',
    actorName: 'Kiểm soát Chi nhánh Hà Nội',
    actorRole: 'BRANCH_CONTROLLER',
    notes: 'Kiểm soát chi nhánh đã thẩm tra hồ sơ đầy đủ, chuyển Khối Nội Bộ phê duyệt bỏ lỗi.',
    createdAt: '2026-08-22T14:15:00.000Z',
  }
];
let pendingWorkflowEvents: WorkflowEvent[] = [];

let evidences: EvidenceObject[] = [
  {
    id: 'evi-001',
    findingId: 'find-002',
    fileName: 'Phieu_hen_dang_ky_bien_dong_dat_dai.pdf',
    fileSize: 1048576,
    mimeType: 'application/pdf',
    driveFileId: 'drive_mock_001',
    driveUrl: '/api/v1/evidence/drive_mock_001/content',
    sha256Checksum: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    status: 'AVAILABLE',
    uploadedByUserId: 'user-branch-428',
    uploadedByName: 'Nguyễn Văn Minh',
    uploadedByRole: 'BRANCH_INPUT',
    versionNumber: 1,
    notes: 'Bản scan phiếu hẹn có dấu đỏ của cơ quan nhà nước.',
    createdAt: '2026-08-20T10:28:00.000Z',
    updatedAt: '2026-08-20T10:28:00.000Z',
  },
  {
    id: 'evi-002',
    findingId: 'find-003',
    fileName: 'Bien_ban_kiem_tra_kho_xuong_thuc_dia.pdf',
    fileSize: 2097152,
    mimeType: 'application/pdf',
    driveFileId: 'drive_mock_002',
    driveUrl: '/api/v1/evidence/drive_mock_002/content',
    sha256Checksum: 'a591a6d40bf420404a011733cfb7b190d62c65bf0bcda32b57b277d9ad9f146e',
    status: 'AVAILABLE',
    uploadedByUserId: 'user-branch-102',
    uploadedByName: 'Trần Văn Cán Bộ',
    uploadedByRole: 'BRANCH_INPUT',
    versionNumber: 1,
    notes: 'Biên bản kiểm tra có chữ ký đại diện doanh nghiệp và ảnh chụp tài sản.',
    createdAt: '2026-08-21T08:50:00.000Z',
    updatedAt: '2026-08-21T08:50:00.000Z',
  }
];

let importBatches: ImportBatch[] = [];
let stagingRows: StagingRow[] = [];
interface PendingEvidenceUpload {
  id: string;
  findingId: string;
  driveFileId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  sha256Checksum: string;
  uploadedByUserId: string;
  createdAt: string;
  expiresAt: string;
}
let pendingEvidenceUploads: PendingEvidenceUpload[] = [];
let slaExtensions: SlaExtensionRequest[] = [];
let reportDefinitions: ReportDefinition[] = [];
let dashboardDefinitions: DashboardDefinition[] = [];

/** Tunable per deployment: raise it where the runtime allows a bigger response than Vercel's. */
const REPORT_EXPORT_MAX_ROWS = Math.max(1, Number(process.env.REPORT_EXPORT_MAX_ROWS) || 10_000);

const DEFAULT_REPORT_EXPORT_FIELDS = new Set<ReportFieldKey>([
  'dimension.campaign', 'dimension.campaign_decision', 'dimension.cif', 'dimension.customer', 'dimension.cluster', 'dimension.branch', 'dimension.department',
  'dimension.officer', 'dimension.error_code', 'dimension.workflow_status', 'measure.credit_balance', 'measure.exposure', 'date.deadline',
]);
// Keep every existing report rule usable after the filter-setting upgrade. Administrators can
// narrow this list in the report catalog without invalidating legacy report templates on upgrade.
const DEFAULT_REPORT_FILTER_FIELDS = new Set<ReportFieldKey>(REPORT_FIELD_CATALOG.map(field => field.key));
// Every metric in the catalogue is derived from fields the finding already carries, so there is no
// cost to offering all of them. Keeping the built-in report presets runnable out of the box matters
// more than a conservative default; an administrator can still switch any of them off.
const DEFAULT_REPORT_METRICS = new Set<ReportMetricKey>(REPORT_METRIC_CATALOG.map(metric => metric.key));

/**
 * A stored catalogue no administrator has ever saved is just a snapshot of the defaults of the day
 * it was written, so it must not freeze a deployment on an older default set — that is what hides
 * the built-in report presets after the metric defaults widen. A configuration carrying
 * `updatedByUserId` is a real human choice and is always kept as it is.
 */
function hydrateReportCatalogConfiguration(stored?: ReportCatalogConfiguration): ReportCatalogConfiguration {
  if (!stored) return createDefaultReportCatalogConfiguration();
  return stored.updatedByUserId ? stored : createDefaultReportCatalogConfiguration();
}

function createDefaultReportCatalogConfiguration(): ReportCatalogConfiguration {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    fields: REPORT_FIELD_CATALOG.map((field, index) => ({
      ...field,
      isActive: true,
      filterable: DEFAULT_REPORT_FILTER_FIELDS.has(field.key),
      defaultExport: DEFAULT_REPORT_EXPORT_FIELDS.has(field.key),
      sortOrder: index,
      hiddenForRoles: [],
    })),
    metrics: REPORT_METRIC_CATALOG.map((metric, index) => ({
      ...metric,
      isActive: DEFAULT_REPORT_METRICS.has(metric.key),
      sortOrder: index,
      hiddenForRoles: [],
    })),
  };
}

let reportCatalogConfiguration = createDefaultReportCatalogConfiguration();

/**
 * System-wide security policy. MFA is deliberately not a per-account preference: the account
 * that opts out is the one an attacker picks. Enrolment stays per user because TOTP needs one
 * secret per person, but the requirement is decided here.
 */
function createDefaultSecuritySettings(): SecuritySettings {
  return { mfaPolicy: 'DISABLED', updatedAt: new Date(0).toISOString() };
}
let securitySettings: SecuritySettings = createDefaultSecuritySettings();

interface IdempotencyEntry {
  requestHash: string;
  response: unknown;
  /** Thời điểm ghi, để dọn theo hạn. Bản ghi từ phiên bản cũ không có trường này. */
  storedAt?: string;
}

let idempotencyRecords: Record<string, IdempotencyEntry> = {};

interface FindingFollow {
  userId: string;
  findingId: string;
  createdAt: string;
}

let findingFollows: FindingFollow[] = [];

interface WorkspaceTargetRecord extends WorkspaceTargetCommandDTO {
  id: string;
  userId: string;
  createdAt: string;
  isPriority?: boolean;
  prioritizedAt?: string;
}

let workspaceAccepted: WorkspaceTargetRecord[] = [];
let workspaceWatchTargets: WorkspaceTargetRecord[] = [];
let reportChannelVersions: ReportChannelVersion[] = [];
let authSessions: AuthSessionRecord[] = [];

interface AuthenticatorCredential {
  userId: string;
  encryptedSecret: string;
  /** `configuredAt` is retained to treat secrets written before two-step enrolment as confirmed. */
  configuredAt?: string;
  issuedAt?: string;
  confirmedAt?: string;
}

let authenticatorCredentials: AuthenticatorCredential[] = [];

interface GoogleDriveOAuthCredential {
  encryptedRefreshToken: string;
  connectedByUserId: string;
  connectedAt: string;
}

let googleDriveOAuthCredential: GoogleDriveOAuthCredential | undefined;

/**
 * Nhật ký an ninh, tách khỏi workflowEvents.
 *
 * workflowEvents chỉ ghi việc hồ sơ đi qua các bước duyệt. Những hành vi có sức phá hoại lớn nhất
 * lại nằm ngoài đó: đăng nhập, cấp tài khoản, đặt lại mật khẩu, đấu nối Google Drive, và đặc biệt
 * là **xuất dữ liệu** — một tài khoản phạm vi ALL có thể tải toàn bộ hồ sơ mà trước đây không để
 * lại dấu vết nào. Với hệ thống kiểm toán nội bộ ngân hàng đó là khoảng trống tuân thủ.
 */
type SecurityEventType =
  | 'AUTH_LOGIN_SUCCEEDED'
  | 'AUTH_LOGIN_FAILED'
  | 'AUTH_LOGIN_THROTTLED'
  | 'AUTH_MFA_FAILED'
  | 'AUTH_MFA_SUCCEEDED'
  | 'AUTH_STEP_UP_SUCCEEDED'
  | 'AUTH_LOGOUT'
  | 'AUTH_OIDC_LOGIN_SUCCEEDED'
  | 'AUTH_OIDC_LOGIN_REJECTED'
  | 'AUTH_PASSWORD_CHANGED'
  | 'ADMIN_USER_CREATED'
  | 'ADMIN_ORG_IMPORT_COMMITTED'
  | 'ADMIN_USER_UPDATED'
  | 'ADMIN_USER_DISABLED'
  | 'ADMIN_USER_DELETED'
  | 'ADMIN_USER_IMPORT_COMMITTED'
  | 'ADMIN_HANDOVER_EXECUTED'
  | 'ADMIN_USER_PASSWORD_RESET'
  | 'ADMIN_USER_PASSWORD_RESET_EMAIL_SENT'
  | 'ADMIN_AUTHENTICATOR_TOGGLED'
  | 'ADMIN_AUTHENTICATOR_ENROLLED'
  | 'ADMIN_AUTHENTICATOR_RECOVERY_CODES_ISSUED'
  | 'ADMIN_MFA_POLICY_CHANGED'
  | 'ADMIN_GOOGLE_DRIVE_CONNECTED'
  | 'DATA_REPORT_EXPORTED'
  | 'DATA_EVIDENCE_DOWNLOADED';

interface SecurityEvent {
  id: string;
  type: SecurityEventType;
  occurredAt: string;
  outcome: 'SUCCESS' | 'FAILURE';
  detail: string;
  actorUserId?: string;
  actorName?: string;
  actorRole?: string;
  subject?: string;
  ipAddress?: string;
}

let securityEvents: SecurityEvent[] = [];

/** Sự kiện an ninh chưa kịp ghi sổ. Cùng vai trò với `pendingWorkflowEvents`. */
let pendingSecurityEvents: SecurityEvent[] = [];

/**
 * Giữ lại bao nhiêu bản ghi an ninh gần nhất trong bộ nhớ. Mảng này là bản chiếu cho màn hình
 * Nhật ký, nên nó phải có trần: không giới hạn thì mỗi lần dựng lại state là một lần nạp toàn bộ
 * lịch sử. Toàn bộ nhật ký vẫn nằm nguyên trong `security_event_ledger` và tra được bằng SQL.
 */
const SECURITY_EVENT_RETENTION = 5_000;

/**
 * Đếm số lần đăng nhập sai theo **tên đăng nhập đã chuẩn hoá, bất kể tài khoản có tồn tại hay
 * không** — nếu chỉ đếm cho tài khoản có thật thì phản hồi 429 sẽ trở thành máy dò xem username
 * nào tồn tại. Bộ đếm nằm trong state bền vững nên khoá vẫn có hiệu lực khi Vercel dựng instance
 * mới; đây là lý do không dùng bộ đếm trong RAM cho lớp bảo vệ này.
 */
interface LoginAttemptRecord {
  key: string;
  failedCount: number;
  firstFailedAt: string;
  lastFailedAt: string;
  lockedUntil?: string;
}

let loginAttempts: LoginAttemptRecord[] = [];

/** A successfully used OTP must not be accepted a second time during its validity window. */
interface UsedTotpCounterRecord {
  userId: string;
  counter: number;
  usedAt: string;
}

let usedTotpCounters: UsedTotpCounterRecord[] = [];

interface RecoveryCodeSet {
  userId: string;
  codeHashes: string[];
  issuedAt: string;
}
let recoveryCodeSets: RecoveryCodeSet[] = [];

interface LocalAppState {
  orgUnits: OrgUnit[];
  appUsers: UserProfile[];
  reportChannels: ReportChannel[];
  reportChannelVersions: ReportChannelVersion[];
  findings: Finding[];
  workflowEvents: WorkflowEvent[];
  evidences: EvidenceObject[];
  importBatches: ImportBatch[];
  stagingRows?: StagingRow[];
  pendingEvidenceUploads?: PendingEvidenceUpload[];
  slaExtensions: SlaExtensionRequest[];
  reportDefinitions: ReportDefinition[];
  dashboardDefinitions: DashboardDefinition[];
  reportCatalogConfiguration: ReportCatalogConfiguration;
  securitySettings?: SecuritySettings;
  idempotencyRecords: Record<string, IdempotencyEntry>;
  findingFollows: FindingFollow[];
  workspaceAccepted: WorkspaceTargetRecord[];
  workspaceWatchTargets: WorkspaceTargetRecord[];
  authSessions?: AuthSessionRecord[];
  authenticatorCredentials?: AuthenticatorCredential[];
  auditCampaigns?: AuditCampaign[];
  credentials?: CredentialEntry[];
  googleDriveOAuthCredential?: GoogleDriveOAuthCredential;
  securityEvents?: SecurityEvent[];
  loginAttempts?: LoginAttemptRecord[];
  usedTotpCounters?: UsedTotpCounterRecord[];
  recoveryCodeSets?: RecoveryCodeSet[];
}

function normalizeReportDefinition(definition: ReportDefinition): ReportDefinition {
  return {
    ...definition,
    visibility: definition.visibility ?? 'PRIVATE',
    sharedWithRoles: definition.sharedWithRoles ?? [],
  };
}

function normalizeDashboardDefinition(definition: DashboardDefinition): DashboardDefinition {
  return {
    ...definition,
    visibility: definition.visibility ?? 'PRIVATE',
    sharedWithRoles: definition.sharedWithRoles ?? [],
  };
}

function canAccessReportDefinition(user: UserProfile, definition: ReportDefinition): boolean {
  return user.roles.includes('ADMIN')
    || definition.createdByUserId === user.id
    || (definition.visibility === 'ROLE_SHARED' && definition.sharedWithRoles.some(role => user.roles.includes(role)));
}

function canAccessDashboardDefinition(user: UserProfile, definition: DashboardDefinition): boolean {
  return user.roles.includes('ADMIN')
    || definition.createdByUserId === user.id
    || (definition.visibility === 'ROLE_SHARED' && definition.sharedWithRoles.some(role => user.roles.includes(role)));
}

/**
 * Demo seeding.
 *
 * Everything above this point is sample business data — five personas with published passwords,
 * fabricated customers, a fabricated đoàn kiểm tra. It exists so the app is explorable locally and
 * so the test suite has fixtures. It must never reach an environment holding real audit records,
 * so it is opt-in and refused outright in production by assertSafeRuntimeConfiguration.
 *
 * Report channel configuration is deliberately not treated as demo data: those are the product's
 * default report types, not fabricated records.
 */
const DEMO_SEED_ENABLED = process.env.NODE_ENV === 'production'
  ? false
  : process.env.SEED_DEMO_DATA !== 'false';

/** Ids of the records this file seeds, so they can be listed and purged later without guessing. */
export const DEMO_SEED_IDS = {
  users: appUsers.map(user => user.id),
  orgUnits: orgUnits.map(unit => unit.id),
  campaigns: auditCampaigns.map(campaign => campaign.id),
  findings: findings.map(finding => finding.id),
} as const;

interface CredentialEntry { userId: string; username: string; passwordHash: string }

/**
 * Mật khẩu tạm cấp cho tài khoản mới. Bỏ các ký tự dễ đọc nhầm (0/O, 1/l/I) vì mật khẩu này
 * thường được đọc hoặc chép tay cho người dùng.
 */
function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(20);
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

/** Live credential list. Starts from the demo directory only when demo seeding is on. */
let credentialDirectory: CredentialEntry[] = [...localCredentialDirectory];

/**
 * Compared against when the submitted username is unknown, so a failed login costs the same time
 * whether or not the account exists. Derived from a random secret at boot: it can never match.
 */
const unknownUserPasswordHash = await hashPassword(crypto.randomUUID());

if (!DEMO_SEED_ENABLED) {
  appUsers = [];
  // Keep the structural root while excluding all fabricated production/demo units.
  orgUnits = [createHeadOfficeOrgUnit()];
  auditCampaigns = [];
  findings = [];
  workflowEvents = [];
  evidences = [];
  credentialDirectory = [];
}

const stateRepository = createStateRepository<LocalAppState>({
  filePath: process.env.LOCAL_STATE_FILE ?? path.join(process.cwd(), 'data', 'local-state.json'),
  dataStoreMode: process.env.DATA_STORE_MODE,
  persistenceEnabled: process.env.NODE_ENV !== 'test',
  snapshotId: process.env.STATE_SNAPSHOT_ID
    ?? (process.env.NODE_ENV === 'test' ? `test-${process.pid}-${crypto.randomUUID().slice(0, 8)}` : undefined),
});

const workflowEventLedger = stateRepository instanceof PostgresStateRepository
  ? new PostgresWorkflowEventLedger({ pool: pool as unknown as PostgresPoolLike })
  : undefined;

const securityEventLedger = stateRepository instanceof PostgresStateRepository
  ? new PostgresSecurityEventLedger({ pool: pool as unknown as PostgresPoolLike })
  : undefined;

// Login lockout and TOTP replay need a row-level database boundary when serverless instances
// scale horizontally. Local JSON/memory retains the development fallback below.
const postgresAuthSecurityState = stateRepository instanceof PostgresStateRepository
  ? new PostgresAuthSecurityState(pool as unknown as PostgresPoolLike)
  : undefined;

// Phiên đăng nhập ở PostgreSQL nằm trong bảng riêng: đăng nhập, đăng xuất, xác thực lại và thu hồi
// không còn đọc rồi ghi lại cả snapshot. Local JSON và bộ nhớ vẫn giữ phiên trong snapshot.
// Triển khai mã trước khi chạy migration 0132 thì chưa có bảng; khi đó giữ phiên trong snapshot thay vì
// làm hỏng mọi lượt đăng nhập, và lần khởi động sau migration sẽ tự chuyển sang bảng riêng.
async function authSessionsTableExists(poolLike: PostgresPoolLike): Promise<boolean> {
  const client = await poolLike.connect();
  try {
    const result = await client.query("SELECT to_regclass('public.auth_sessions') IS NOT NULL AS present");
    return result.rows[0]?.present === true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}

const postgresAuthSessions = stateRepository instanceof PostgresStateRepository
  && await authSessionsTableExists(pool as unknown as PostgresPoolLike)
  ? new PostgresAuthSessions(pool as unknown as PostgresPoolLike)
  : undefined;
const usesSessionTable = Boolean(postgresAuthSessions);
if (stateRepository instanceof PostgresStateRepository && !usesSessionTable) {
  app.log.warn('Chưa có bảng auth_sessions (migration 0132): phiên đăng nhập tạm thời nằm trong snapshot.');
}

/** Quá ngần này phút không thao tác thì phiên bị đóng; SESSION_IDLE_MINUTES=0 tắt hạn nhàn rỗi. */
function sessionIdleMs(): number {
  const minutes = Number(process.env.SESSION_IDLE_MINUTES ?? '30');
  return Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) * 60_000 : 0;
}

sessionBackend = postgresAuthSessions
  ? new TableSessionBackend(postgresAuthSessions, { idleMs: sessionIdleMs() })
  : new SnapshotSessionBackend(() => authSessionStore, records => { authSessions = records; });

/** Đổi phiên chỉ cần ghi dấu vết an ninh đang chờ khi phiên nằm trong bảng riêng, không ghi lại cả snapshot. */
async function persistSessionChange(): Promise<void> {
  if (usesSessionTable) await flushSecurityEvents();
  else await persistLocalState();
}

const postgresOutbox = stateRepository instanceof PostgresStateRepository
  ? new PostgresOutbox(pool as unknown as PostgresPoolLike)
  : undefined;

/**
 * Bảng `idempotency_keys` có sẵn từ 0003 và có `expires_at`; ở chế độ postgres, bộ nhớ chống lặp
 * chuyển hẳn sang đó. Snapshot vì thế không còn lớn dần theo số lệnh ghi — trước đây mỗi lệnh để
 * lại vĩnh viễn một bản sao toàn bộ phản hồi ngay trong blob mà mọi request đều phải đọc và ghi.
 */
/**
 * Chiếu hồ sơ sang bảng `finding_records` để Postgres lọc theo phạm vi thay cho `Array.filter`.
 *
 * Cờ `FINDINGS_READ_PATH` quyết định danh sách hồ sơ đọc từ đâu; mặc định vẫn là `memory`, tức
 * hành vi không đổi cho tới khi có người bật. Việc *ghi* chiếu thì luôn chạy khi có Postgres, nên
 * lúc bật cờ thì bảng đã sẵn dữ liệu chứ không phải bắt đầu từ rỗng.
 */
const findingRecords = stateRepository instanceof PostgresStateRepository
  ? new PostgresFindingRecords({ pool: pool as unknown as PostgresPoolLike })
  : undefined;
const findingsReadPath = process.env.FINDINGS_READ_PATH === 'sql' && findingRecords ? 'sql' : 'memory';
if (findingsReadPath === 'sql' && findingRecords) await findingRecords.assertReady();

const usesPostgresIdempotency = stateRepository instanceof PostgresStateRepository;
const idempotencyStore: IdempotencyStore = usesPostgresIdempotency
  ? new PostgresIdempotencyStore(pool as unknown as PostgresPoolLike)
  : new MemoryIdempotencyStore(() => idempotencyRecords as Record<string, IdempotencyRecord>);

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

const hydratedState = await stateRepository.load({
  orgUnits, appUsers, reportChannels, reportChannelVersions, findings, workflowEvents, evidences,
  importBatches, slaExtensions, reportDefinitions, dashboardDefinitions, reportCatalogConfiguration, securitySettings, idempotencyRecords, findingFollows,
  workspaceAccepted, workspaceWatchTargets, authSessions, auditCampaigns,
  credentials: credentialDirectory,
  authenticatorCredentials,
  googleDriveOAuthCredential, securityEvents, loginAttempts, usedTotpCounters, recoveryCodeSets,
});
if (!Array.isArray(hydratedState.workflowEvents)) hydratedState.workflowEvents = [];
if (workflowEventLedger) {
  const snapshotEvents = hydratedState.workflowEvents;
  const ledgerEvents = await workflowEventLedger.loadAll();
  // A completely new database has no ledger yet and may still be booting from the in-code demo
  // seed. Preserve that seed until the first successful write can append it transactionally.
  hydratedState.workflowEvents = ledgerEvents.length > 0 || snapshotEvents.length === 0
    ? ledgerEvents
    : snapshotEvents;
  if (ledgerEvents.length === 0 && snapshotEvents.length > 0) {
    pendingWorkflowEvents = structuredClone(snapshotEvents);
  }
}
if (securityEventLedger) {
  const snapshotEvents = hydratedState.securityEvents ?? [];
  const ledgerEvents = await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION);
  // Database mới chưa có sổ nhưng snapshot cũ có thể còn nhật ký. Giữ lại phần đó cho tới khi
  // lần ghi đầu tiên chuyển được nó sang sổ, thay vì đánh rơi dấu vết an ninh đã có.
  hydratedState.securityEvents = ledgerEvents.length > 0 || snapshotEvents.length === 0
    ? ledgerEvents as SecurityEvent[]
    : snapshotEvents;
  if (ledgerEvents.length === 0 && snapshotEvents.length > 0) {
    pendingSecurityEvents = structuredClone(snapshotEvents);
  }
}
// Keep the exact repository snapshot as the merge base. Startup compatibility projections below
// may remove demo records or restore structural fields before DurableStateCoordinator is created;
// using that already-projected state as the merge base would make the first startup backfill look
// like a concurrent edit and crash a serverless module during initialization.
let repositoryHydrationBaseline: LocalAppState | undefined = structuredClone(hydratedState);
repositoryHydrationBaseline = withoutLedgerArrays(repositoryHydrationBaseline);
// A production process can be started against an older local snapshot that still contains
// records from the opt-in demo seed. Never rehydrate those fabricated identities or business
// records when demo seeding is disabled; the structural head-office root is kept separately.
if (!DEMO_SEED_ENABLED) {
  const demoUserIds = new Set(DEMO_SEED_IDS.users);
  const demoOrgUnitIds = new Set(DEMO_SEED_IDS.orgUnits.filter(id => id !== 'org-ho'));
  const demoCampaignIds = new Set(DEMO_SEED_IDS.campaigns);
  const demoFindingIds = new Set(DEMO_SEED_IDS.findings);
  hydratedState.appUsers = hydratedState.appUsers.filter(user => !demoUserIds.has(user.id));
  hydratedState.orgUnits = hydratedState.orgUnits.filter(unit => !demoOrgUnitIds.has(unit.id));
  hydratedState.auditCampaigns = (hydratedState.auditCampaigns ?? []).filter(campaign => !demoCampaignIds.has(campaign.id));
  hydratedState.findings = hydratedState.findings.filter(finding => !demoFindingIds.has(finding.id));
  hydratedState.credentials = (hydratedState.credentials ?? []).filter(entry => !demoUserIds.has(entry.userId));
  hydratedState.authenticatorCredentials = (hydratedState.authenticatorCredentials ?? []).filter(entry => !demoUserIds.has(entry.userId));
  hydratedState.authSessions = (hydratedState.authSessions ?? []).filter(session => !demoUserIds.has(session.userId));
  hydratedState.securityEvents = (hydratedState.securityEvents ?? []).filter(event => !event.actorUserId || !demoUserIds.has(event.actorUserId));
  hydratedState.workflowEvents = hydratedState.workflowEvents.filter(event => !demoFindingIds.has(event.findingId));
  hydratedState.evidences = hydratedState.evidences.filter(evidence => !demoFindingIds.has(evidence.findingId));
}
orgUnits = ensureHeadOfficeOrgUnit(hydratedState.orgUnits);
// Older production snapshots may predate the organization baseline and contain no root at all.
// Restore only the structural head office; real admins can then add clusters, branches and
// departments in order without silently restoring any demo records.
appUsers = hydratedState.appUsers;
// Mật khẩu đã lưu thắng danh sách seed: tài khoản do quản trị viên tạo phải sống qua restart.
// Nếu state còn dữ liệu demo cũ thì nó quay lại cùng tài khoản demo — dùng npm run demo:purge để xoá hẳn.
if (hydratedState.credentials?.length) credentialDirectory = hydratedState.credentials;
reportChannels = hydratedState.reportChannels.map(normalizedReportChannel);
reportChannelVersions = hydratedState.reportChannelVersions ?? [];
if (!reportChannelVersions.length) {
  reportChannelVersions = reportChannels.map(channel => ({
    id: channel.currentVersionId!,
    channelId: channel.id,
    versionNumber: channel.configVersion,
    snapshot: structuredClone(channel),
    createdByUserId: 'system',
    createdAt: channel.updatedAt,
  }));
}
const channelSlaBackfilled = (() => {
  let changed = false;
  reportChannels = reportChannels.map(channel => {
    const slaConfig = normalizedSlaConfig(channel.slaConfig);
    if (JSON.stringify(channel.slaConfig) === JSON.stringify(slaConfig)) return channel;
    changed = true;
    return { ...channel, slaConfig };
  });
  return changed;
})();
findings = hydratedState.findings;
findings = findings.map(ensureFindingSubItems);
workflowEvents = hydratedState.workflowEvents;

function recordWorkflowEvent(event: WorkflowEvent): void {
  workflowEvents.push(event);
  if (workflowEventLedger) pendingWorkflowEvents.push(structuredClone(event));
}

evidences = hydratedState.evidences;
if (findingsReadPath === 'sql' && findingRecords) {
  const evidenceCountById = new Map<string, number>();
  for (const evidence of evidences) {
    if (evidence.status !== 'AVAILABLE') continue;
    evidenceCountById.set(evidence.findingId, (evidenceCountById.get(evidence.findingId) ?? 0) + 1);
  }
  // Không phục vụ danh sách từ một bảng chiếu thiếu dữ liệu: thiếu một phần hồ sơ là sai nghiệp vụ,
  // không phải một kết quả rỗng hợp lệ. Lệnh backfill riêng có dry-run để đối chiếu trước khi bật cờ.
  await findingRecords.assertCoverage(findings, evidenceCountById);
}
importBatches = hydratedState.importBatches;
stagingRows = hydratedState.stagingRows ?? [];
pendingEvidenceUploads = hydratedState.pendingEvidenceUploads ?? [];
slaExtensions = hydratedState.slaExtensions;
reportDefinitions = hydratedState.reportDefinitions.map(normalizeReportDefinition);
dashboardDefinitions = (hydratedState.dashboardDefinitions ?? []).map(normalizeDashboardDefinition);
reportCatalogConfiguration = hydrateReportCatalogConfiguration(hydratedState.reportCatalogConfiguration);
securitySettings = hydratedState.securitySettings ?? createDefaultSecuritySettings();
idempotencyRecords = hydratedState.idempotencyRecords ?? {};
findingFollows = hydratedState.findingFollows ?? [];
workspaceAccepted = hydratedState.workspaceAccepted ?? [];
workspaceWatchTargets = hydratedState.workspaceWatchTargets ?? [];
authSessions = usesSessionTable ? [] : hydratedState.authSessions ?? [];
authenticatorCredentials = hydratedState.authenticatorCredentials ?? [];
securityEvents = hydratedState.securityEvents ?? [];
loginAttempts = hydratedState.loginAttempts ?? [];
usedTotpCounters = hydratedState.usedTotpCounters ?? [];
recoveryCodeSets = hydratedState.recoveryCodeSets ?? [];
authSessionStore = new AuthSessionStore({ records: authSessions });
auditCampaigns = hydratedState.auditCampaigns?.length ? hydratedState.auditCampaigns : auditCampaigns;
googleDriveOAuthCredential = hydratedState.googleDriveOAuthCredential;

function applyAuthenticatorProjection(): void {
  const configured = new Set(authenticatorCredentials.filter(isAuthenticatorConfirmed).map(item => item.userId));
  appUsers = appUsers.map(user => ({
    ...user,
    // Derived from the system policy, never from a per-account flag, so the profile the UI
    // reads and the check the login performs can never disagree.
    authenticatorRequired: mfaPolicyCovers(securitySettings.mfaPolicy, user.portal),
    authenticatorConfigured: configured.has(user.id),
  }));
}

/**
 * Branch scope is derived from the role, every boot.
 *
 * Accounts created before department scoping existed were all stored as `BRANCH`, which let a
 * cán bộ of one phòng read every phòng in the branch. Deriving instead of migrating once keeps
 * the stored data and the rule from drifting apart, and no UI sets scopeType by hand for it to
 * overwrite.
 */
function applyBranchScopeProjection(): void {
  appUsers = appUsers.map(user => {
    // Older snapshots may contain an account created before scopes were persisted. Treat that
    // shape as no access instead of allowing boot-time projection to crash the whole API.
    const hasPersistedScopes = Array.isArray(user.scopes);
    const scopes = hasPersistedScopes ? user.scopes : [];
    if (user.portal !== 'BRANCH') return hasPersistedScopes ? user : { ...user, scopes };
    const expected = branchScopeTypeForRole(user.primaryRole);
    const needsChange = scopes.some(scope => {
      if (scope.scopeType !== 'BRANCH' && scope.scopeType !== 'DEPARTMENT') return false;
      const partialBranchScope = scope.scopeType === 'BRANCH' && !scope.departmentName && !user.department;
      return scope.scopeType !== (partialBranchScope ? 'BRANCH' : expected);
    }) || !hasPersistedScopes;
    if (!needsChange) return user;
    return {
      ...user,
      scopes: scopes.map(scope => (
        scope.scopeType === 'BRANCH' || scope.scopeType === 'DEPARTMENT'
          ? {
            ...scope,
            scopeType: scope.scopeType === 'BRANCH' && !scope.departmentName && !user.department ? 'BRANCH' : expected,
            departmentName: scope.departmentName ?? user.department,
          }
          : scope
      )),
    };
  });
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
  return mfaPolicyCovers(securitySettings.mfaPolicy, user.portal);
}

applyAuthenticatorProjection();
applyBranchScopeProjection();

function googleOAuthStateSecret(): string {
  const secret = process.env.GOOGLE_OAUTH_STATE_SECRET;
  if (!secret || secret.length < 16) throw new HttpProblem(503, 'GOOGLE_OAUTH_NOT_CONFIGURED', 'OAuth Google Drive chưa được cấu hình', 'Thiếu GOOGLE_OAUTH_STATE_SECRET trên máy chủ.');
  return secret;
}

function googleOAuthEncryptionKey(): string {
  const key = process.env.GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY;
  if (!key) throw new HttpProblem(503, 'GOOGLE_OAUTH_NOT_CONFIGURED', 'OAuth Google Drive chưa được cấu hình', 'Thiếu GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY trên máy chủ.');
  return key;
}

function authenticatorEncryptionKey(): string {
  const configured = process.env.AUTHENTICATOR_ENCRYPTION_KEY?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new HttpProblem(503, 'AUTHENTICATOR_NOT_CONFIGURED', 'Authenticator chưa được cấu hình', 'Thiếu AUTHENTICATOR_ENCRYPTION_KEY trên máy chủ.');
  }
  // Development/test fallback is deterministic for local JSON restart, but production must use a
  // secret managed outside the process environment file.
  return crypto.createHash('sha256').update(`auditbgs-local-authenticator:${process.cwd()}`).digest('base64');
}

function hydrateGoogleDriveOAuthCredential(credential: GoogleDriveOAuthCredential | undefined): void {
  googleDriveOAuthCredential = credential;
  if (!credential) return;
  try { googleDriveService.setOAuthRefreshToken(decryptGoogleDriveRefreshToken(credential.encryptedRefreshToken, googleOAuthEncryptionKey())); }
  catch { googleDriveService.setOAuthRefreshToken(undefined); }
}

hydrateGoogleDriveOAuthCredential(googleDriveOAuthCredential);
/**
 * Backfill the CoPlus provenance that can be derived with certainty from data already on record:
 * the đoàn code from the campaign, and the business line from the sai sót code prefix (TD… is a
 * mã sai sót tín dụng). Risk grade, penalty and reference are judgements the đoàn kiểm tra makes,
 * so they stay blank rather than being invented here.
 *
 * Returns whether anything changed; the caller persists so the startup SLA pass, which reloads
 * findings from disk, does not discard the derived values.
 */
/**
 * Reconcile persisted accounts with the CoPlus directory. The demo personas take their identity
 * from code, so a renamed persona reaches an install that already has state; every other account
 * only gets its CoPlus code filled in, leaving administrator-entered details untouched.
 */
function backfillUserCoPlusIdentity(): boolean {
  let changed = false;
  const seedById = new Map(seedUserDirectory.map(user => [user.id, user]));
  appUsers = appUsers.map(user => {
    const seed = seedById.get(user.id);
    const next: UserProfile = seed
      ? { ...user, username: seed.username, fullName: seed.fullName, email: seed.email, googleWorkspaceEmail: seed.googleWorkspaceEmail, coplusRole: seed.coplusRole }
      : { ...user, coplusRole: user.coplusRole ?? inferCoPlusRole(user.roles) };
    if (JSON.stringify(next) === JSON.stringify(user)) return user;
    changed = true;
    return next;
  });
  return changed;
}

/**
 * Starter form templates for channels that were created without one. AML is an evidence-backed case
 * review; operational risk is a tabular log that a branch fills in and pushes through without
 * attachments — together they exercise both capture flows.
 */
const STARTER_FORM_TEMPLATES: Record<string, NonNullable<ReportChannel['schemaConfig']>> = {
  COMPLIANCE_AML: {
    tableName: 'compliance_aml',
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    fields: [
      { fieldKey: 'ma_giao_dich', label: 'Mã giao dịch', dataType: 'string', isRequired: true, excelHeaderAliases: ['Mã giao dịch'], displayOrder: 1, showInTableGrid: true },
      { fieldKey: 'loai_canh_bao', label: 'Loại cảnh báo', dataType: 'select', isRequired: true, excelHeaderAliases: ['Loại cảnh báo'], displayOrder: 2, showInTableGrid: true, dropdownOptions: [
        { label: 'Giao dịch đáng ngờ', value: 'giao_dich_dang_ngo' },
        { label: 'Vượt ngưỡng báo cáo', value: 'vuot_nguong_bao_cao' },
        { label: 'Trùng danh sách cấm vận', value: 'trung_danh_sach_cam_van' },
      ] },
      { fieldKey: 'ngay_canh_bao', label: 'Ngày cảnh báo', dataType: 'date', isRequired: false, excelHeaderAliases: ['Ngày cảnh báo'], displayOrder: 3, showInTableGrid: true },
      { fieldKey: 'gia_tri_giao_dich', label: 'Giá trị giao dịch (triệu đồng)', dataType: 'currency', isRequired: false, excelHeaderAliases: ['Giá trị giao dịch'], displayOrder: 4, showInTableGrid: true },
      { fieldKey: 'ket_luan_ra_soat', label: 'Kết luận rà soát', dataType: 'textarea', isRequired: false, excelHeaderAliases: ['Kết luận rà soát'], displayOrder: 5, showInTableGrid: false },
    ],
    formTemplate: {
      name: 'Mẫu rà soát cảnh báo AML', source: 'MANUAL', presentationMode: 'CASE_REVIEW', allowEvidenceAttachments: true,
      blocks: [
        { id: 'aml_section_1', type: 'SECTION', title: 'NỘI DUNG RÀ SOÁT', width: 'FULL' },
        { id: 'aml_sub_1', type: 'SUBSECTION', title: 'Thông tin cảnh báo', width: 'FULL' },
        { id: 'aml_f_1', type: 'FIELD', fieldKey: 'ma_giao_dich', width: 'THIRD' },
        { id: 'aml_f_2', type: 'FIELD', fieldKey: 'loai_canh_bao', width: 'THIRD' },
        { id: 'aml_f_3', type: 'FIELD', fieldKey: 'ngay_canh_bao', width: 'THIRD' },
        { id: 'aml_f_4', type: 'FIELD', fieldKey: 'gia_tri_giao_dich', width: 'THIRD' },
        { id: 'aml_sub_2', type: 'SUBSECTION', title: 'Kết luận', width: 'FULL' },
        { id: 'aml_f_5', type: 'FIELD', fieldKey: 'ket_luan_ra_soat', width: 'FULL' },
      ],
    },
  },
  OPERATIONAL_RISK: {
    tableName: 'operational_risk',
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    fields: [
      { fieldKey: 'su_kien_rui_ro', label: 'Sự kiện rủi ro', dataType: 'string', isRequired: true, excelHeaderAliases: ['Sự kiện rủi ro'], displayOrder: 1, showInTableGrid: true },
      { fieldKey: 'bo_phan_phat_sinh', label: 'Bộ phận phát sinh', dataType: 'string', isRequired: false, excelHeaderAliases: ['Bộ phận phát sinh'], displayOrder: 2, showInTableGrid: true },
      { fieldKey: 'ngay_phat_sinh', label: 'Ngày phát sinh', dataType: 'date', isRequired: false, excelHeaderAliases: ['Ngày phát sinh'], displayOrder: 3, showInTableGrid: true },
      { fieldKey: 'ton_that_uoc_tinh', label: 'Tổn thất ước tính (triệu đồng)', dataType: 'currency', isRequired: false, excelHeaderAliases: ['Tổn thất ước tính'], displayOrder: 4, showInTableGrid: true },
      { fieldKey: 'bien_phap_xu_ly', label: 'Biện pháp xử lý', dataType: 'string', isRequired: false, excelHeaderAliases: ['Biện pháp xử lý'], displayOrder: 5, showInTableGrid: true },
    ],
    formTemplate: {
      name: 'Bảng ghi nhận sự vụ rủi ro vận hành', source: 'MANUAL', presentationMode: 'EXCEL_GRID', allowEvidenceAttachments: false,
      blocks: [
        { id: 'opr_section_1', type: 'SECTION', title: 'SỰ VỤ RỦI RO VẬN HÀNH', width: 'FULL' },
        { id: 'opr_f_1', type: 'FIELD', fieldKey: 'su_kien_rui_ro', width: 'THIRD' },
        { id: 'opr_f_2', type: 'FIELD', fieldKey: 'bo_phan_phat_sinh', width: 'THIRD' },
        { id: 'opr_f_3', type: 'FIELD', fieldKey: 'ngay_phat_sinh', width: 'THIRD' },
        { id: 'opr_f_4', type: 'FIELD', fieldKey: 'ton_that_uoc_tinh', width: 'THIRD' },
        { id: 'opr_f_5', type: 'FIELD', fieldKey: 'bien_phap_xu_ly', width: 'THIRD' },
      ],
    },
  },
};

/** Only fills channels that carry no template at all; an administrator's own config is untouched. */
function backfillChannelFormTemplates(): boolean {
  let changed = false;
  const starterChannelIds = new Set<string>();
  reportChannels = reportChannels.map(channel => {
    const starter = STARTER_FORM_TEMPLATES[channel.code.toUpperCase()];
    if (!starter) return channel;
    starterChannelIds.add(channel.id);
    const hasTemplate = (channel.schemaConfig?.formTemplate?.blocks.length ?? 0) > 0
      || (channel.schemaConfig?.fields.length ?? 0) > 0;
    if (hasTemplate) return channel;
    changed = true;
    return { ...channel, schemaConfig: structuredClone(starter) };
  });

  // A finding resolves its form from the channel version it is pinned to, so a snapshot left
  // without a template would keep serving the old case-review defaults. Patching it in place is
  // correct here rather than cutting a new version: version pinning protects a finding from a later
  // policy change, and these channels had no configuration to change — this fills a gap.
  reportChannelVersions = reportChannelVersions.map(version => {
    if (!starterChannelIds.has(version.channelId)) return version;
    if ((version.snapshot.schemaConfig?.formTemplate?.blocks.length ?? 0) > 0) return version;
    const channel = reportChannels.find(item => item.id === version.channelId);
    if (!channel?.schemaConfig?.formTemplate) return version;
    changed = true;
    return { ...version, snapshot: { ...version.snapshot, schemaConfig: structuredClone(channel.schemaConfig) } };
  });
  return changed;
}

function backfillFindingProvenance(): boolean {
  let changed = false;
  findings = findings.map(finding => {
    const campaignId = finding.campaignId ?? 'campaign-regular-2026';
    const inspectionTeamCode = finding.inspectionTeamCode
      ?? auditCampaigns.find(campaign => campaign.id === campaignId)?.code;
    const businessLine = finding.businessLine
      ?? (finding.errorCode.toUpperCase().startsWith('TD') ? 'TIN_DUNG' as const : undefined);
    if (campaignId === finding.campaignId
      && inspectionTeamCode === finding.inspectionTeamCode
      && businessLine === finding.businessLine) return finding;
    changed = true;
    return { ...finding, campaignId, inspectionTeamCode, businessLine };
  });
  return changed;
}

/** Hồ sơ cũ chỉ có cờ `approvalRoute.requiresBranchLeaderApproval`; chuyển cờ đó sang dấu sao `isSpecialCase` cho hồ sơ chưa có. */
function normalizeFindingSpecialCase(finding: Finding): Finding {
  if (typeof finding.isSpecialCase === 'boolean') return finding;
  return { ...finding, isSpecialCase: Boolean(finding.approvalRoute?.requiresBranchLeaderApproval) };
}

function backfillFindingSpecialCase(): boolean {
  let changed = false;
  findings = findings.map(finding => {
    const normalized = normalizeFindingSpecialCase(finding);
    if (normalized !== finding) changed = true;
    return normalized;
  });
  return changed;
}

function currentLocalState(): LocalAppState {
  return {
    orgUnits, appUsers, reportChannels, reportChannelVersions, findings, workflowEvents, evidences,
    importBatches, stagingRows, pendingEvidenceUploads, slaExtensions, reportDefinitions, dashboardDefinitions, reportCatalogConfiguration, securitySettings, idempotencyRecords, findingFollows,
    workspaceAccepted, workspaceWatchTargets, authSessions, auditCampaigns,
    credentials: credentialDirectory,
    authenticatorCredentials,
    googleDriveOAuthCredential, securityEvents, loginAttempts, usedTotpCounters, recoveryCodeSets,
  };
}

/**
 * Bỏ khỏi snapshot những mảng đã có sổ append-only riêng.
 *
 * Cả ba nơi dùng — mốc gộp lúc khởi động, ảnh chụp đem đi ghi, và bản `latest` đọc lên để gộp —
 * bắt buộc bỏ đúng cùng một tập. Nếu một bên còn mảng còn bên kia đã bỏ, phép gộp ba chiều sẽ thấy
 * "một bên xoá, một bên sửa" và ném STATE_MERGE_CONFLICT cho một thao tác hoàn toàn bình thường.
 */
function withoutLedgerArrays(state: LocalAppState): LocalAppState {
  const persisted = structuredClone(state) as Partial<LocalAppState>;
  if (workflowEventLedger) delete persisted.workflowEvents;
  if (securityEventLedger) delete persisted.securityEvents;
  if (usesPostgresIdempotency) delete persisted.idempotencyRecords;
  return persisted as LocalAppState;
}

function persistedLocalState(): LocalAppState {
  return withoutLedgerArrays(currentLocalState());
}

const durableState = new DurableStateCoordinator<LocalAppState>(persistedLocalState());

function restoreDurableLocalState(restored: LocalAppState, workflowEventsOverride?: WorkflowEvent[]): void {
  orgUnits = restored.orgUnits;
  appUsers = restored.appUsers;
  reportChannels = restored.reportChannels;
  reportChannelVersions = restored.reportChannelVersions ?? [];
  findings = restored.findings.map(finding => ensureFindingSubItems(normalizeFindingSpecialCase(finding)));
  workflowEvents = workflowEventsOverride ?? restored.workflowEvents ?? [];
  evidences = restored.evidences;
  importBatches = restored.importBatches;
  stagingRows = restored.stagingRows ?? [];
  pendingEvidenceUploads = restored.pendingEvidenceUploads ?? [];
  slaExtensions = restored.slaExtensions;
  reportDefinitions = restored.reportDefinitions.map(normalizeReportDefinition);
  dashboardDefinitions = (restored.dashboardDefinitions ?? []).map(normalizeDashboardDefinition);
  reportCatalogConfiguration = hydrateReportCatalogConfiguration(restored.reportCatalogConfiguration);
  securitySettings = restored.securitySettings ?? createDefaultSecuritySettings();
  // Ở chế độ postgres, snapshot không mang bộ nhớ chống lặp nữa; bảng riêng mới là nguồn thật.
  idempotencyRecords = usesPostgresIdempotency ? {} : (restored.idempotencyRecords ?? {});
  findingFollows = restored.findingFollows ?? [];
  workspaceAccepted = restored.workspaceAccepted ?? [];
  workspaceWatchTargets = restored.workspaceWatchTargets ?? [];
  authSessions = usesSessionTable ? [] : restored.authSessions ?? [];
  authenticatorCredentials = restored.authenticatorCredentials ?? [];
  // Khi sổ an ninh đang hoạt động, snapshot không mang mảng này nữa — lấy theo `restored` sẽ xoá
  // sạch bản chiếu trong bộ nhớ và làm màn hình Nhật ký trống sau mỗi lần ghi.
  securityEvents = securityEventLedger ? securityEvents : (restored.securityEvents ?? []);
  loginAttempts = restored.loginAttempts ?? [];
  usedTotpCounters = restored.usedTotpCounters ?? [];
  recoveryCodeSets = restored.recoveryCodeSets ?? [];
  authSessionStore = new AuthSessionStore({ records: authSessions });
  auditCampaigns = restored.auditCampaigns?.length ? restored.auditCampaigns : auditCampaigns;
  if (restored.credentials?.length) credentialDirectory = restored.credentials;
  applyAuthenticatorProjection();
  applyBranchScopeProjection();
  hydrateGoogleDriveOAuthCredential(restored.googleDriveOAuthCredential);
}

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
    if (workflowEventLedger) workflowEvents = await workflowEventLedger.loadAll();
    // Sổ cố tình không ràng buộc theo union SecurityEventType: nhật ký bất biến có thể còn giữ
    // những loại sự kiện mà mã nguồn hôm nay đã bỏ, và đọc lên vẫn phải đọc được.
    if (securityEventLedger) securityEvents = await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION) as SecurityEvent[];
    durableState.hydrate(persistedLocalState());
  },
});
const runtimeRequestReleases = new WeakMap<FastifyRequest, () => void>();

function releaseRuntimeRequest(request: FastifyRequest): void {
  const release = runtimeRequestReleases.get(request);
  runtimeRequestReleases.delete(request);
  release?.();
}

app.addHook('onRequest', async (request) => {
  const hydrationNeeded = shouldHydrateRuntimeStatePerRequest(process.env, request.url, request.method, {
    requiresAuth: !publicPaths.has(request.url.split('?')[0]),
    carriesCredentials: requestCarriesCredentials(process.env, request.headers),
  });
  if (!hydrationNeeded) return;
  // `enter` dựng lại state rồi mới ghi danh request. Một lần dựng hỏng thì chưa có suất nào được
  // cấp, nên cứ để lỗi nổi lên — không còn gì phải nhả.
  const release = await runtimeStateGate.enter();
  runtimeRequestReleases.set(request, release);
  // Fastify không chạy `onResponse` lẫn `onError` khi client ngắt kết nối giữa chừng — chuyện xảy ra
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

/**
 * Cập nhật bảng chiếu hồ sơ sau khi state đã ghi xong.
 *
 * Chạy sau chứ không chạy cùng transaction ghi snapshot, vì đây là bản chiếu chứ không phải nguồn
 * sự thật: chiếu lỡ nhịp một lượt thì lượt ghi sau tự bắt kịp (vân tay nội dung sẽ khác), còn để
 * nó làm hỏng lượt ghi nghiệp vụ thì người dùng mất việc vừa làm. Lỗi ở đây chỉ ghi log.
 */
async function syncFindingRecords(): Promise<void> {
  if (!findingRecords) return;
  try {
    const sourceRevision = stateRepository instanceof PostgresStateRepository
      ? stateRepository.currentVersion()
      : undefined;
    if (!sourceRevision) throw new Error('FINDING_RECORDS_SOURCE_REVISION_MISSING');
    const evidenceCountById = new Map<string, number>();
    for (const evidence of evidences) {
      if (evidence.status !== 'AVAILABLE') continue;
      evidenceCountById.set(evidence.findingId, (evidenceCountById.get(evidence.findingId) ?? 0) + 1);
    }
    await findingRecords.sync(findings, evidenceCountById, sourceRevision);
  } catch (error) {
    app.log.warn({ err: error }, 'Không cập nhật được bảng chiếu hồ sơ; lượt ghi sau sẽ bắt kịp.');
  }
}

interface PersistLocalStateOptions {
  completeIdempotency?: {
    context: IdempotencyContext<unknown>;
    response: unknown;
    status?: number;
  };
  approvalAssignmentHistory?: readonly ApprovalAssignmentHistoryWrite[];
  outboxEvents?: readonly EnqueueOutboxEvent[];
}

function isAuthenticatorConfirmed(credential: AuthenticatorCredential): boolean {
  return Boolean(credential.confirmedAt ?? credential.configuredAt);
}

async function persistLocalState(options: PersistLocalStateOptions = {}): Promise<void> {
  // Sổ an ninh độc lập với snapshot, nên ghi trước và ghi riêng. Nếu lần ghi state phía dưới hỏng,
  // dấu vết an ninh vẫn còn — với nhật ký kiểm toán thì ghi thừa an toàn hơn ghi thiếu.
  await appendPendingSecurityEvents();
  const base = durableState.snapshot();
  const completion = options.completeIdempotency;
  const approvalAssignments = options.approvalAssignmentHistory ?? [];
  const outboxEvents = options.outboxEvents ?? [];
  if (completion && !usesPostgresIdempotency) {
    await rememberIdempotentResponse(completion.context, completion.response, completion.status);
  }
  const snapshot = persistedLocalState();
  const mergeBase = repositoryHydrationBaseline ?? base;
  const events = workflowEventLedger ? structuredClone(pendingWorkflowEvents) : [];
  const eventIds = new Set(events.map(event => event.id));
  let saved: LocalAppState;
  try {
    saved = await durableState.persistAsync(
      async () => stateRepository instanceof PostgresStateRepository
        ? stateRepository.updateWithWorkflowEvents(
          snapshot,
          latest => threeWayMergeState(mergeBase, snapshot, withoutLedgerArrays(latest)),
          events,
          completion?.context.cacheKey && completion.context.requestHash || approvalAssignments.length || outboxEvents.length
            ? async client => {
              if (completion?.context.cacheKey && completion.context.requestHash) {
                await completeIdempotencyClaim(
                  client,
                  completion.context.cacheKey,
                  { requestHash: completion.context.requestHash, claimToken: completion.context.claimToken, response: completion.response },
                  {
                    method: completion.context.method,
                    path: completion.context.path,
                    status: completion.status ?? 200,
                  },
                );
              }
              await insertApprovalAssignmentHistory(client, approvalAssignments);
              await insertOutboxEvents(client, outboxEvents);
            }
            : undefined,
        )
        : stateRepository.update(snapshot, latest => threeWayMergeState(mergeBase, snapshot, latest)),
      restored => restoreDurableLocalState(
        restored,
        workflowEventLedger
          ? workflowEvents.filter(event => !eventIds.has(event.id))
          : undefined,
      ),
    );
  } catch (error) {
    if (eventIds.size > 0) pendingWorkflowEvents = pendingWorkflowEvents.filter(event => !eventIds.has(event.id));
    throw error;
  }
  repositoryHydrationBaseline = undefined;
  if (completion) completion.context.claimed = false;
  if (eventIds.size > 0) pendingWorkflowEvents = pendingWorkflowEvents.filter(event => !eventIds.has(event.id));
  restoreDurableLocalState(saved, workflowEventLedger ? workflowEvents : undefined);
  await syncFindingRecords();
}

/**
 * Backfill tương thích chạy lúc cold start không được làm chết serverless function chỉ vì một
 * instance khác vừa ghi cùng snapshot. Conflict thật trong thao tác nghiệp vụ vẫn đi qua
 * `normalizeProblem()` và trả 409; riêng cold-start backfill thì bỏ thay đổi cục bộ, đọc lại bản
 * mới nhất từ repository rồi để request tiếp theo tiếp tục phục vụ dữ liệu đó.
 */
async function recoverStartupStateMergeConflict(error: StateMergeConflictError): Promise<void> {
  const latest = await stateRepository.load(currentLocalState());
  const latestWorkflowEvents = workflowEventLedger ? await workflowEventLedger.loadAll() : undefined;
  const latestSecurityEvents = securityEventLedger
    ? await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION) as SecurityEvent[]
    : undefined;
  restoreDurableLocalState(latest, latestWorkflowEvents);
  if (latestSecurityEvents) securityEvents = latestSecurityEvents;
  // The failed compatibility projection is intentionally discarded. Treat the rehydrated state as
  // the new local base so the next request does not retry against the stale pre-conflict snapshot.
  repositoryHydrationBaseline = undefined;
  durableState.hydrate(persistedLocalState());
  app.log.warn(
    { conflictPath: error.conflictPath },
    'Bỏ qua xung đột state trong backfill cold start; đã nạp lại snapshot mới nhất.',
  );
}

async function persistStartupCompatibilityState(): Promise<void> {
  try {
    await persistLocalState();
  } catch (error) {
    if (!(error instanceof StateMergeConflictError)) throw error;
    await recoverStartupStateMergeConflict(error);
  }
}

interface SlaRunResult {
  evaluatedCount: number;
  updatedCount: number;
  overdueCount: number;
  dueSoonCount: number;
}

function dueSlaOutboxEvents(
  latestFindings: Finding[],
  channels: ReportChannel[],
  asOfDate: Date,
): EnqueueOutboxEvent[] {
  if (!postgresOutbox) return [];
  const events = latestFindings.flatMap(finding => {
    if (finding.workflowStatus === 'WAIVED_RESOLVED') return [];
    const channel = channels.find(item => item.id === finding.channelId);
    const slaConfig = normalizedSlaConfig(channel?.slaConfig);
    const daysRemaining = slaDaysRemaining(finding.deadlineDate, asOfDate, slaConfig);
    const payload = {
      findingId: finding.id,
      deadlineDate: finding.deadlineDate,
      daysRemaining,
      workflowStatus: finding.workflowStatus,
    };
    if (slaConfig.reminderDaysBefore.includes(daysRemaining)) {
      return [{
        eventType: 'SLA_REMINDER', aggregateType: 'FINDING', aggregateId: finding.id, payload,
        dedupeKey: `sla-reminder:${finding.id}:${finding.deadlineDate}:${daysRemaining}`,
      }];
    }
    const overdueDays = Math.max(0, -daysRemaining);
    if (daysRemaining < 0 && overdueDays >= slaConfig.escalationAfterDaysOverdue) {
      return [{
        eventType: 'SLA_ESCALATION', aggregateType: 'FINDING', aggregateId: finding.id, payload: { ...payload, overdueDays },
        dedupeKey: `sla-escalation:${finding.id}:${finding.deadlineDate}:${overdueDays}`,
      }];
    }
    return [];
  });
  return events;
}

async function evaluateCurrentSlaState(): Promise<SlaRunResult> {
  // Cron hằng ngày là chỗ tự nhiên để dọn khoá chống lặp đã hết hạn: nó chạy sẵn, ngoài đường đi
  // của người dùng, và lần dọn chỉ là một DELETE dùng đúng chỉ mục idx_idempotency_expires có sẵn
  // từ 0003. Bản ghi hết hạn cũng đã bị `get` lọc theo `expires_at`, nên lượt dọn chỉ thu hồi chỗ.
  try {
    await idempotencyStore.prune();
  } catch (error) {
    // Dọn rác không được phép làm hỏng lượt đánh giá SLA — đó mới là việc chính của cron này.
    app.log.warn({ err: error }, 'Không dọn được khoá chống lặp hết hạn; bỏ qua lượt này.');
  }
  let result = { updatedCount: 0, overdueCount: 0, dueSoonCount: 0 };
  const runtimeWorkflowEvents = workflowEventLedger ? workflowEvents : undefined;
  const asOfDate = new Date();
  let dueEvents: EnqueueOutboxEvent[] = [];
  const saved = await durableState.persistAsync(
    async () => stateRepository instanceof PostgresStateRepository
      ? stateRepository.updateWithWorkflowEvents(
        persistedLocalState(),
        latest => {
          result = runSlaEvaluation(latest.findings, asOfDate, finding => {
            const channel = latest.reportChannels.find(item => item.id === finding.channelId);
            const reminderDays = normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore;
            return Math.max(0, ...reminderDays);
          }, finding => normalizedSlaConfig(latest.reportChannels.find(item => item.id === finding.channelId)?.slaConfig));
          dueEvents = dueSlaOutboxEvents(latest.findings, latest.reportChannels, asOfDate);
        },
        [],
        client => insertOutboxEvents(client, dueEvents),
      )
      : stateRepository.update(persistedLocalState(), latest => {
        result = runSlaEvaluation(latest.findings, asOfDate, finding => {
          const channel = latest.reportChannels.find(item => item.id === finding.channelId);
          const reminderDays = normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore;
            return Math.max(0, ...reminderDays);
          }, finding => normalizedSlaConfig(latest.reportChannels.find(item => item.id === finding.channelId)?.slaConfig));
      }),
    restored => restoreDurableLocalState(restored, runtimeWorkflowEvents),
  );
  restoreDurableLocalState(saved, workflowEventLedger ? workflowEvents : undefined);
  lastSuccessfulSlaRunAt = new Date().toISOString();
  return { evaluatedCount: saved.findings.length, ...result };
}

function synchronizeUserDirectoryModel(): boolean {
  const now = new Date().toISOString();
  let changed = false;
  const baselineTeams: OrgUnit[] = [
    {
      id: 'org-team-credit-audit',
      code: 'TEAM_CREDIT_AUDIT_01',
      name: 'Nhóm Kiểm toán Tín dụng 01',
      type: 'INTERNAL_TEAM',
      parentId: 'org-ho',
      leaderUserId: 'user-internal-supervisor',
      leaderName: 'Trần Lãnh Đạo (Giám Đốc Ban Kiểm Toán)',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'org-team-compliance',
      code: 'TEAM_COMPLIANCE_01',
      name: 'Nhóm Giám sát Tuân thủ 01',
      type: 'INTERNAL_TEAM',
      parentId: 'org-ho',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  ];
  for (const team of baselineTeams) {
    if (!orgUnits.some(unit => unit.id === team.id || unit.code === team.code)) {
      orgUnits.push(team);
      changed = true;
    }
  }

  const creditTeam = orgUnits.find(unit => unit.id === 'org-team-credit-audit');
  for (const user of appUsers) {
    const credential = credentialDirectory.find(item => item.userId === user.id);
    if (credential && user.username !== credential.username) {
      user.username = credential.username;
      changed = true;
    }
    if (!user.googleWorkspaceEmail && user.email) {
      user.googleWorkspaceEmail = user.email;
      changed = true;
    }
    if (creditTeam && user.id === 'user-internal-supervisor' && !user.internalTeamId) {
      Object.assign(user, {
        orgUnitId: creditTeam.id,
        internalTeamId: creditTeam.id,
        internalTeamName: creditTeam.name,
        teamRole: 'LEAD' as const,
      });
      changed = true;
    }
    if (creditTeam && user.id === 'user-internal-officer' && !user.internalTeamId) {
      Object.assign(user, {
        orgUnitId: creditTeam.id,
        internalTeamId: creditTeam.id,
        internalTeamName: creditTeam.name,
        teamRole: 'MEMBER' as const,
      });
      changed = true;
    }
    if (user.portal === 'BRANCH' && user.branchCode) {
      const branch = orgUnits.find(unit => unit.type === 'BRANCH' && unit.code === user.branchCode);
      const cluster = branch ? orgUnits.find(unit => unit.type === 'CLUSTER' && unit.id === branch.parentId) : undefined;
      const department = branch
        ? orgUnits.find(unit => unit.type === 'DEPARTMENT' && unit.parentId === branch.id && unit.name === user.department)
        : undefined;
      if (branch && cluster && (user.branchName !== branch.name || user.clusterName !== cluster.name || (department && user.orgUnitId !== department.id))) {
        user.branchName = branch.name;
        user.clusterName = cluster.name;
        user.orgUnitId = department?.id ?? branch.id;
        user.scopes = [{
          scopeType: branchScopeTypeForRole(user.primaryRole),
          orgUnitId: branch.id,
          orgUnitCode: branch.code,
          clusterName: cluster.name,
          branchName: branch.name,
          departmentName: department?.name ?? user.department,
        }];
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * With demo seeding off there is no account to sign in with, so an instance holding real data is
 * opened by exactly one administrator supplied through the environment. The password is provided
 * pre-hashed: a plaintext password in an environment variable would be readable from the process
 * table and from the hosting dashboard.
 *
 * Generate the hash with:  node -e "import('./server/src/security/password.ts')"  — or the
 * `npm run auth:hash-password` helper.
 */
async function bootstrapAdministratorFromEnvironment(): Promise<boolean> {
  const username = process.env.BOOTSTRAP_ADMIN_USERNAME?.trim().toLocaleLowerCase('vi-VN');
  const passwordHash = process.env.BOOTSTRAP_ADMIN_PASSWORD_HASH?.trim();
  if (!username || !passwordHash) return false;

  // Credentials live in memory, not in persisted state, so they must be re-registered on every
  // boot — including boots where the account itself was already persisted by an earlier one.
  const existing = appUsers.find(user => user.username.toLocaleLowerCase('vi-VN') === username);
  if (existing) {
    const registered = credentialDirectory.find(item => item.userId === existing.id);
    if (registered) registered.passwordHash = passwordHash;
    else credentialDirectory.push({ userId: existing.id, username, passwordHash });
    return false;
  }

  const admin: UserProfile = {
    id: `user-${crypto.randomUUID()}`,
    username,
    email: process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || `${username}@localhost`,
    fullName: process.env.BOOTSTRAP_ADMIN_FULLNAME?.trim() || 'Quản trị hệ thống',
    portal: 'INTERNAL',
    roles: ['ADMIN'],
    primaryRole: 'ADMIN',
    coplusRole: 'ADMIN_HT',
    isActive: true,
    scopes: [{ scopeType: 'ALL' }],
  };
  appUsers.push(admin);
  credentialDirectory.push({ userId: admin.id, username, passwordHash });
  app.log.info({ username }, 'Đã tạo tài khoản quản trị khởi tạo từ biến môi trường');
  return true;
}

if ([
  channelSlaBackfilled,
  synchronizeUserDirectoryModel(),
  backfillUserCoPlusIdentity(),
  backfillChannelFormTemplates(),
  backfillFindingProvenance(),
  backfillFindingSpecialCase(),
  await bootstrapAdministratorFromEnvironment(),
].some(Boolean)) await persistStartupCompatibilityState();

if (shouldStartEmbeddedSlaRuntime()) {
  const stopSlaRuntime = startDailySlaRuntime(async () => { await evaluateCurrentSlaState(); });
  app.addHook('onClose', async () => {
    stopSlaRuntime();
  });
}

// ----------------------------------------------------
// AUTH HELPER (Data Scope Resolution P0-12)
// ----------------------------------------------------
function getCurrentUser(req: FastifyRequest): UserProfile {
  const user = requestUsers.get(req);
  if (!user) {
    throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Không tìm thấy ngữ cảnh người dùng cho yêu cầu.');
  }
  return user;
}

/** Sensitive admin mutations require a recent password/MFA confirmation for this exact session. */
async function requireRecentStepUp(req: FastifyRequest): Promise<void> {
  if (process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_USER_HEADER !== 'false' && typeof req.headers['x-user-id'] === 'string') return;
  const session = await resolveRequestSession(req);
  const steppedUpAt = session?.stepUpAt ? Date.parse(session.stepUpAt) : Number.NaN;
  if (!session || !Number.isFinite(steppedUpAt) || Date.now() - steppedUpAt > STEP_UP_TTL_MS) {
    throw new HttpProblem(403, 'STEP_UP_REQUIRED', 'Cần xác thực lại', 'Nhập lại mật khẩu hiện tại trước khi thay đổi cấu hình bảo mật.');
  }
}

function recordSecurityEvent(event: Omit<SecurityEvent, 'id' | 'occurredAt'>): void {
  const recorded: SecurityEvent = {
    ...event,
    id: `sec-${crypto.randomUUID()}`,
    occurredAt: new Date().toISOString(),
  };
  securityEvents.push(recorded);
  // Khi có sổ riêng, mảng trong bộ nhớ chỉ là bản chiếu để màn hình Nhật ký đọc; nguồn thật là sổ.
  if (securityEventLedger) pendingSecurityEvents.push(structuredClone(recorded));
  if (securityEvents.length > SECURITY_EVENT_RETENTION) {
    securityEvents = securityEvents.slice(-SECURITY_EVENT_RETENTION);
  }
}

/**
 * Ghi những sự kiện an ninh đang chờ vào sổ, KHÔNG đụng tới snapshot.
 *
 * Đây là đường dành cho các endpoint chỉ đọc. Trước đây chúng gọi `persistLocalState()` chỉ để lưu
 * một dòng nhật ký, tức trả cái giá đọc + gộp + ghi đè cả snapshot — chi phí lớn dần theo số hồ sơ
 * trong hệ thống chứ không theo việc chúng vừa làm. Một lần INSERT vào sổ có kích thước cố định.
 *
 */
async function appendPendingSecurityEvents(): Promise<void> {
  if (!securityEventLedger || pendingSecurityEvents.length === 0) return;
  const flushedIds = await flushPendingEventIds(pendingSecurityEvents, events => securityEventLedger.append(events));
  // Chỉ bỏ những event đã được append thành công; event mới chen vào trong lúc await vẫn còn nguyên.
  pendingSecurityEvents = pendingSecurityEvents.filter(event => !flushedIds.has(event.id));
}

/**
 * Ở chế độ local-json/memory không có sổ riêng, nên vẫn phải quay về đường ghi state cũ — hành vi
 * ở môi trường phát triển không được lệch khỏi production chỉ vì thiếu một bảng.
 */
async function flushSecurityEvents(): Promise<void> {
  if (!securityEventLedger) {
    await persistLocalState();
    return;
  }
  await appendPendingSecurityEvents();
}

/** Ghi lại nhật ký an ninh cho một người dùng đã xác thực, kèm IP để lần vết được. */
function recordUserSecurityEvent(
  req: FastifyRequest,
  user: UserProfile,
  event: Omit<SecurityEvent, 'id' | 'occurredAt' | 'actorUserId' | 'actorName' | 'actorRole' | 'ipAddress'>,
): void {
  recordSecurityEvent({
    ...event,
    actorUserId: user.id,
    actorName: user.fullName,
    actorRole: user.primaryRole,
    ipAddress: req.ip,
  });
}

// ----------------------------------------------------
// CHỐNG DÒ MẬT KHẨU
// ----------------------------------------------------

const LOGIN_FAILURE_LIMIT = 8;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
const LOGIN_LOCKOUT_MS = 15 * 60_000;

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
let loginBurstWindowStartedAt = 0;
let loginBurstCount = 0;

function assertLoginBurstAllowed(now: number): void {
  if (now - loginBurstWindowStartedAt > LOGIN_BURST_WINDOW_MS) {
    loginBurstWindowStartedAt = now;
    loginBurstCount = 0;
  }
  loginBurstCount += 1;
  if (loginBurstCount > LOGIN_BURST_LIMIT) {
    throw new HttpProblem(429, 'LOGIN_RATE_LIMITED', 'Quá nhiều yêu cầu đăng nhập', 'Máy chủ đang nhận quá nhiều lượt đăng nhập. Hãy thử lại sau một phút.');
  }
}

function pruneLoginAttempts(nowMs: number): boolean {
  const before = loginAttempts.length;
  loginAttempts = loginAttempts.filter(item => (
    (item.lockedUntil ? Date.parse(item.lockedUntil) > nowMs : false)
    || nowMs - Date.parse(item.lastFailedAt) <= LOGIN_FAILURE_WINDOW_MS
  ));
  return loginAttempts.length !== before;
}

/** Ném 429 khi tên đăng nhập đang bị khoá tạm thời. Trả về phút còn lại để thông báo cho người dùng. */
async function assertLoginNotLocked(usernameKey: string, nowMs: number): Promise<void> {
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
  const record = loginAttempts.find(item => item.key === usernameKey);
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

async function recordLoginFailure(usernameKey: string, nowMs: number): Promise<{ locked: boolean }> {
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
  let record = loginAttempts.find(item => item.key === usernameKey);
  if (!record || nowMs - Date.parse(record.firstFailedAt) > LOGIN_FAILURE_WINDOW_MS) {
    record = { key: usernameKey, failedCount: 0, firstFailedAt: now, lastFailedAt: now };
    loginAttempts = [...loginAttempts.filter(item => item.key !== usernameKey), record];
  }
  record.failedCount += 1;
  record.lastFailedAt = now;
  if (record.failedCount >= LOGIN_FAILURE_LIMIT) {
    record.lockedUntil = new Date(nowMs + LOGIN_LOCKOUT_MS).toISOString();
  }
  return { locked: Boolean(record.lockedUntil) };
}

async function clearLoginFailures(usernameKey: string): Promise<boolean> {
  if (postgresAuthSecurityState) {
    await postgresAuthSecurityState.clearLoginFailures(usernameKey);
    return true;
  }
  const before = loginAttempts.length;
  loginAttempts = loginAttempts.filter(item => item.key !== usernameKey);
  return loginAttempts.length !== before;
}

/**
 * Bộ đếm riêng cho các bước chỉ chạy sau khi đã qua mật khẩu: mã Authenticator khi đăng nhập, xác
 * thực lại trước thao tác nhạy cảm và đổi mật khẩu. Khóa theo mã tài khoản thay vì chuỗi người dùng
 * gõ, nên đổi qua lại giữa tên đăng nhập và email không nhân thêm số lần thử.
 */
const mfaAttemptKey = (user: Pick<UserProfile, 'id'>): string => `mfa:${user.id}`;
const reauthAttemptKey = (user: Pick<UserProfile, 'id'>): string => `reauth:${user.id}`;

async function assertAttemptsAllowed(req: FastifyRequest, key: string, subject: string, detail: string): Promise<void> {
  try {
    await assertLoginNotLocked(key, Date.now());
  } catch (error) {
    recordSecurityEvent({ type: 'AUTH_LOGIN_THROTTLED', outcome: 'FAILURE', subject, detail, ipAddress: req.ip });
    await persistLocalState();
    throw error;
  }
}

async function recordAttemptFailure(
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

function filterFindingsByScope(items: Finding[], user: UserProfile): Finding[] {
  return items.filter(finding => hasFindingAccess(user, finding));
}

const TOTP_REPLAY_RETENTION_STEPS = 3;

async function consumeTotpCode(userId: string, secret: string, submittedCode: string, nowMs: number): Promise<boolean> {
  const counter = matchingTotpCounter(secret, submittedCode, nowMs);
  if (counter === undefined) return false;
  if (postgresAuthSecurityState) {
    return postgresAuthSecurityState.consumeTotpCounter(userId, counter, nowMs, TOTP_REPLAY_RETENTION_STEPS);
  }
  const oldestCounter = Math.floor(nowMs / 30_000) - TOTP_REPLAY_RETENTION_STEPS;
  usedTotpCounters = usedTotpCounters.filter(record => record.counter >= oldestCounter);
  if (usedTotpCounters.some(record => record.userId === userId && record.counter === counter)) return false;
  usedTotpCounters.push({ userId, counter, usedAt: new Date(nowMs).toISOString() });
  return true;
}

function formatRecoveryCode(): string {
  return crypto.randomBytes(6).toString('hex').toUpperCase().match(/.{1,4}/g)!.join('-');
}

function normalizeRecoveryCode(code: string): string {
  return code.replace(/-/g, '').toUpperCase();
}

async function consumeRecoveryCode(userId: string, submittedCode: string): Promise<boolean> {
  const set = recoveryCodeSets.find(item => item.userId === userId);
  if (!set) return false;
  const normalized = normalizeRecoveryCode(submittedCode);
  for (const hash of set.codeHashes) {
    if (!await verifyPassword(normalized, hash)) continue;
    set.codeHashes = set.codeHashes.filter(item => item !== hash);
    if (set.codeHashes.length === 0) recoveryCodeSets = recoveryCodeSets.filter(item => item !== set);
    return true;
  }
  return false;
}

async function consumeMfaCode(userId: string, secret: string, submittedCode: string, nowMs: number): Promise<boolean> {
  return /^\d{6}$/.test(submittedCode)
    ? await consumeTotpCode(userId, secret, submittedCode, nowMs)
    : consumeRecoveryCode(userId, submittedCode);
}

async function readScopedFindingsForAnalytics(user: UserProfile, query: Record<string, string | undefined> = {}): Promise<Finding[]> {
  if (findingsReadPath === 'sql' && findingRecords) {
    return findingRecords.listAll({ user, query });
  }
  return applyFindingQueryFilters(filterFindingsByScope(findings, user), query);
}

function getScopedFindingOrThrow(id: string, user: UserProfile): Finding {
  const finding = findings.find(item => item.id === id);
  if (!finding || !hasFindingAccess(user, finding)) {
    throw new HttpProblem(404, 'FINDING_NOT_FOUND', 'Không tìm thấy hồ sơ', 'Hồ sơ không tồn tại hoặc nằm ngoài phạm vi dữ liệu được cấp.');
  }
  return finding;
}

function availableEvidencesForFinding(findingId: string): EvidenceObject[] {
  return evidences.filter(evidence => evidence.findingId === findingId && evidence.status === 'AVAILABLE');
}

/** Metadata for a pending scan stays visible to scoped users, while only AVAILABLE objects count
 * toward workflow eligibility or can be streamed through the content proxy. */
function visibleEvidencesForFinding(findingId: string): EvidenceObject[] {
  return evidences.filter(evidence => evidence.findingId === findingId && evidence.status !== 'REVOKED');
}

function ensureFindingSubItems(finding: Finding): Finding {
  if (finding.subItems?.length) return finding;
  const contents = finding.id === 'find-003'
    ? [
      'Chưa thực hiện kiểm tra tình hình hoạt động kho xưởng định kỳ Quý 2/2026.',
      'Chưa lưu đầy đủ ảnh chụp hiện trạng hàng tồn kho tại thời điểm kiểm tra.',
      'Chưa đối chiếu số liệu nhập xuất kho với hóa đơn và sổ theo dõi của khách hàng.',
    ]
    : [finding.description];
  return {
    ...finding,
    subItems: contents.map((content, index) => ({
      id: `${finding.id}-item-${index + 1}`,
      findingId: finding.id,
      content,
      order: index + 1,
      status: 'OPEN' as const,
      createdAt: finding.createdAt,
      updatedAt: finding.updatedAt,
    })),
  };
}

function reportPresentationForFinding(finding: Finding) {
  const pinnedChannel = reportChannelVersions.find(version => version.id === finding.channelVersionId)?.snapshot;
  const currentChannel = reportChannels.find(channel => channel.id === finding.channelId);
  const template = (pinnedChannel ?? currentChannel)?.schemaConfig?.formTemplate;
  return {
    evidenceRequired: template?.allowEvidenceAttachments !== false,
    presentationMode: template?.presentationMode ?? 'CASE_REVIEW' as const,
  };
}

function withEvidenceProjection(finding: Finding): Finding {
  return { ...finding, ...reportPresentationForFinding(finding), evidenceCount: availableEvidencesForFinding(finding.id).length };
}

/**
 * Hồ sơ đang chờ chính người này xử lý: có ít nhất một lệnh chuyển bước họ làm được. Dùng chung luật
 * với các lệnh nên không còn hồ sơ hiện trong "Chờ bạn xử lý" mà bấm vào lại bị từ chối (người duyệt
 * đã giao cho người khác, vai trò không có quyền, lần giao tạm đã hết hạn).
 */
function isActionableForUser(finding: Finding, user: UserProfile): boolean {
  return workflowService.allowedCommands(finding, user).length > 0;
}

/** Gắn danh sách lệnh người xem làm được vào bản trả về cho giao diện. Không ghi vào state. */
function withAllowedActions<T extends Finding>(finding: T, user: UserProfile) {
  return { ...finding, allowedActions: workflowService.allowedCommands(finding, user) };
}

function withWorkspaceProjection(finding: Finding, user: UserProfile) {
  return {
    ...withAllowedActions(withEvidenceProjection(finding), user),
    isFollowing: findingFollows.some(item => item.userId === user.id && item.findingId === finding.id),
  };
}

function workspaceTargetKey(target: WorkspaceTargetCommandDTO): string {
  if (target.targetType === 'CLUSTER') return `CLUSTER:${target.clusterName}`;
  if (target.targetType === 'BRANCH') return `BRANCH:${target.branchCode}`;
  return `CUSTOMER:${target.branchCode}:${target.cif}`;
}

function findingsForWorkspaceTarget(target: WorkspaceTargetCommandDTO, user: UserProfile): Finding[] {
  return filterFindingsByScope(findings, user).filter(finding => {
    if (target.targetType === 'CLUSTER') return finding.clusterName === target.clusterName;
    if (target.targetType === 'BRANCH') return finding.branchCode === target.branchCode;
    return finding.branchCode === target.branchCode && finding.cif === target.cif;
  });
}

function projectWorkspaceTarget(target: WorkspaceTargetRecord, user: UserProfile): WorkspaceTarget | null {
  const matches = findingsForWorkspaceTarget(target, user);
  const representative = matches[0];
  if (!representative) return null;
  const label = target.targetType === 'CLUSTER'
    ? representative.clusterName
    : target.targetType === 'BRANCH'
      ? `${representative.branchCode} · ${representative.branchName}`
      : representative.customerName;
  return {
    id: target.id,
    targetType: target.targetType,
    targetKey: workspaceTargetKey(target),
    label,
    clusterName: representative.clusterName,
    branchCode: target.targetType === 'CLUSTER' ? undefined : representative.branchCode,
    branchName: target.targetType === 'CLUSTER' ? undefined : representative.branchName,
    cif: target.targetType === 'CUSTOMER' ? representative.cif : undefined,
    customerName: target.targetType === 'CUSTOMER' ? representative.customerName : undefined,
    representativeFindingId: representative.id,
    channelId: representative.channelId,
    matchedFindingCount: matches.length,
    createdAt: target.createdAt,
    isPriority: Boolean(target.isPriority),
    prioritizedAt: target.prioritizedAt,
  };
}

async function addWorkspaceTarget(collection: WorkspaceTargetRecord[], dto: WorkspaceTargetCommandDTO, user: UserProfile): Promise<WorkspaceTarget> {
  const matches = findingsForWorkspaceTarget(dto, user);
  if (!matches.length) {
    throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy phạm vi', 'Cụm, chi nhánh hoặc khách hàng không tồn tại trong phạm vi dữ liệu được cấp.');
  }
  const key = workspaceTargetKey(dto);
  let record = collection.find(item => item.userId === user.id && workspaceTargetKey(item) === key);
  if (!record) {
    record = { id: `workspace-${crypto.randomUUID()}`, userId: user.id, ...dto, createdAt: new Date().toISOString() };
    collection.push(record);
    await persistLocalState();
  }
  return projectWorkspaceTarget(record, user)!;
}

/** Duyệt hoặc đóng lỗi chỉ khi mọi ý sai sót đã được chấp nhận; giao diện cũng khóa nút theo đúng điều kiện này. */
function requireAllSubItemsAccepted(finding: Finding): void {
  const subItems = finding.subItems ?? [];
  if (subItems.some(item => item.status !== 'ACCEPTED')) {
    throw new HttpProblem(
      409,
      'SUB_ITEMS_NOT_ACCEPTED',
      'Chưa chấp nhận đủ các ý sai sót',
      'Mọi ý sai sót phải được người duyệt chấp nhận trước khi chuyển tiếp hoặc đóng lỗi. Hãy đánh giá từng ý rồi thử lại.',
    );
  }
}

function requireAvailableEvidence(finding: Finding): void {
  if (!reportPresentationForFinding(finding).evidenceRequired) return;
  if (availableEvidencesForFinding(finding.id).length === 0) {
    throw new HttpProblem(
      422,
      'EVIDENCE_REQUIRED_FOR_WORKFLOW',
      'Chưa có bằng chứng khả dụng',
      'Phải tải lên ít nhất một bằng chứng hợp lệ trước khi gửi hoặc phê duyệt hồ sơ.',
    );
  }
}

function validateDynamicPayload(channel: ReportChannel, dto: WebFormFindingDTO): void {
  const payload = dto.customPayload ?? {};
  for (const field of channel.schemaConfig?.fields ?? []) {
    if (field.isSystemCoreField) continue;
    const value = payload[field.fieldKey];
    const missing = value === undefined || value === null || value === '';
    if (field.isRequired && missing) {
      throw new HttpProblem(422, 'DYNAMIC_FORM_INVALID', 'Form báo cáo chưa hợp lệ', `Trường "${field.label}" là bắt buộc.`);
    }
    if (missing) continue;
    if ((field.dataType === 'number' || field.dataType === 'currency') && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new HttpProblem(422, 'DYNAMIC_FORM_INVALID', 'Form báo cáo chưa hợp lệ', `Trường "${field.label}" phải là số.`);
    }
    if (field.dataType === 'date' && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
      throw new HttpProblem(422, 'DYNAMIC_FORM_INVALID', 'Form báo cáo chưa hợp lệ', `Trường "${field.label}" phải là ngày hợp lệ.`);
    }
    if (field.dataType === 'select' && !field.dropdownOptions?.some(option => option.value === value)) {
      throw new HttpProblem(422, 'DYNAMIC_FORM_INVALID', 'Form báo cáo chưa hợp lệ', `Giá trị của "${field.label}" không nằm trong danh sách cấu hình.`);
    }
  }
}

function createFindingFromDto(dto: WebFormFindingDTO, user: UserProfile, id = `find-${crypto.randomUUID()}`): Finding {
  const channel = reportChannels.find(item => item.id === dto.channelId && item.isActive);
  if (!channel) {
    throw new HttpProblem(422, 'CHANNEL_NOT_ACTIVE', 'Kênh báo cáo không hợp lệ', 'Kênh báo cáo không tồn tại hoặc đã ngừng hoạt động.');
  }
  const campaign = dto.campaignId ? auditCampaigns.find(item => item.id === dto.campaignId) : undefined;
  if (dto.campaignId && (!campaign || !canAccessCampaign(user, campaign))) {
    throw new HttpProblem(422, 'CAMPAIGN_NOT_AVAILABLE', 'Chuyên đề không hợp lệ', 'Chuyên đề không tồn tại hoặc tài khoản không được phân công.');
  }
  if (campaign && (!campaign.branchCodes.includes(dto.branchCode) || !campaign.reportChannelIds.includes(dto.channelId))) {
    throw new HttpProblem(422, 'CAMPAIGN_SCOPE_MISMATCH', 'Phạm vi chuyên đề không phù hợp', 'Chi nhánh hoặc loại báo cáo không thuộc chuyên đề đã chọn.');
  }
  validateDynamicPayload(channel, dto);
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const deadlineDate = dto.deadlineDate ?? addSlaDays(dto.auditDate ?? toCalendarDateString(nowDate), channel.slaConfig!.defaultDays, channel.slaConfig);
  const newFinding: Finding = {
    id,
    campaignId: campaign?.id ?? 'campaign-regular-2026',
    channelId: channel.id,
    channelCode: channel.code,
    channelName: channel.name,
    channelVersionId: channel.currentVersionId!,
    workflowVersionId: `${channel.currentVersionId}-workflow`,
    slaPolicyVersionId: `${channel.currentVersionId}-sla`,
    cif: dto.cif,
    customerName: dto.customerName,
    clusterName: dto.clusterName,
    branchCode: dto.branchCode,
    branchName: dto.branchName,
    department: dto.department,
    decisionNo: dto.decisionNo,
    auditDate: dto.auditDate,
    inspectorName: dto.inspectorName || user.fullName,
    creditBalance: Number(dto.creditBalance) || 0,
    loanGroup: dto.loanGroup || 'Chưa xác định',
    collateralValue: dto.collateralValue ?? 0,
    loanPurpose: dto.loanPurpose,
    officerName: dto.officerName,
    deptHeadName: dto.deptHeadName,
    errorCode: dto.errorCode,
    errorGroup: dto.errorGroup || dto.errorCode.split('.')[0],
    errorTitle: dto.errorTitle,
    description: dto.description,
    quantity: dto.quantity ?? 1,
    exposureAmount: dto.exposureAmount,
    // Provenance from the CoPlus inspection record; the campaign code stands in for the đoàn when
    // a finding is captured directly here rather than lifted from a Tiểu biên bản.
    inspectionTeamCode: dto.inspectionTeamCode ?? campaign?.code,
    sourceRecordCode: dto.sourceRecordCode,
    businessLine: dto.businessLine,
    riskLevel: dto.riskLevel,
    penaltyProposalCode: dto.penaltyProposalCode,
    referenceDocument: dto.referenceDocument,
    dynamicPayload: dto.customPayload,
    workflowStatus: 'PENDING',
    slaStatus: 'ON_TRACK',
    version: 1,
    deadlineDate,
    isOverdue: false,
    evidenceCount: 0,
    subItems: [{
      id: `${id}-item-1`,
      findingId: id,
      content: dto.description,
      order: 1,
      status: 'OPEN',
      createdAt: now,
      updatedAt: now,
    }],
    createdAt: now,
    updatedAt: now,
  };
  const evaluation = slaWorker.evaluateFindingSla(newFinding, nowDate, Math.max(0, ...channel.slaConfig!.reminderDaysBefore), channel.slaConfig);
  newFinding.slaStatus = evaluation.slaStatus;
  newFinding.isOverdue = evaluation.isOverdue;
  assertFindingCreationAccess(user, newFinding);
  return newFinding;
}

function assertFindingCreationAccess(user: UserProfile, finding: Finding): void {
  if (user.roles.includes('ADMIN')) return;
  if (user.scopes.length === 0) {
    throw new HttpProblem(403, 'USER_ASSIGNMENT_REQUIRED', 'Tài khoản chưa được phân luồng', 'Tài khoản đã tạo nhưng chưa được phân vào nhóm, cụm, chi nhánh hoặc phòng ban nên chưa thể tạo hồ sơ.');
  }
  if (!hasFindingAccess(user, finding)) {
    throw new HttpProblem(403, 'FINDING_SCOPE_FORBIDDEN', 'Ngoài phạm vi dữ liệu', 'Hồ sơ thuộc cụm, chi nhánh hoặc phòng ban ngoài phạm vi được phân công.');
  }
  const campaign = auditCampaigns.find(item => item.id === finding.campaignId);
  if (campaign && !canAccessCampaign(user, campaign)) {
    throw new HttpProblem(403, 'CAMPAIGN_NOT_AVAILABLE', 'Chuyên đề chưa được phân công', 'Tài khoản chưa được cấp quyền trên chuyên đề này.');
  }
}

async function ensureFindingDriveFolder(finding: Finding): Promise<void> {
  const campaign = auditCampaigns.find(item => item.id === finding.campaignId);
  if (!campaign || campaign.driveProvisionStatus !== 'READY') return;
  if (!campaign.driveRootFolderId) {
    throw new HttpProblem(503, 'CAMPAIGN_DRIVE_FOLDER_MISSING', 'Kho chuyên đề chưa sẵn sàng', 'Chuyên đề đang thiếu ID thư mục Google Drive.');
  }
  await appsScriptDriveGateway.execute('ENSURE_ERROR_FOLDER', {
    campaignId: campaign.id,
    campaignFolderId: campaign.driveRootFolderId,
    cif: finding.cif,
    customerName: finding.customerName,
    errorCode: finding.errorCode,
  });
}

function uniqueCustomerCount(items: Finding[]): number {
  return new Set(items.map(item => `${item.branchCode}:${item.cif}`)).size;
}

function csvCell(value: unknown): string {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ');
  const normalized = typeof value === 'string' && /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
  return `"${normalized.replace(/"/g, '""')}"`;
}

type ReportFieldValue = string | number | boolean;

const reportFieldAccessors: Record<ReportFieldKey, (finding: Finding) => ReportFieldValue> = {
  'dimension.channel': finding => finding.channelCode,
  'dimension.campaign': finding => finding.campaignId ?? '',
  'dimension.campaign_decision': finding => auditCampaigns.find(campaign => campaign.id === finding.campaignId)?.decisionNo ?? '',
  'dimension.cluster': finding => finding.clusterName,
  'dimension.branch': finding => finding.branchCode,
  'dimension.department': finding => finding.department || '',
  'dimension.cif': finding => finding.cif,
  'dimension.customer': finding => finding.customerName,
  'dimension.officer': finding => finding.officerName || '',
  'dimension.error_code': finding => finding.errorCode,
  'dimension.error_group': finding => finding.errorGroup ?? '',
  'dimension.workflow_status': finding => finding.workflowStatus,
  'dimension.sla_status': finding => finding.slaStatus,
  'dimension.inspection_team': finding => finding.inspectionTeamCode ?? '',
  'dimension.source_record': finding => finding.sourceRecordCode ?? '',
  'dimension.business_line': finding => finding.businessLine ?? '',
  'dimension.risk_level': finding => finding.riskLevel ?? '',
  'dimension.penalty_proposal': finding => finding.penaltyProposalCode ?? '',
  'date.audit': finding => finding.auditDate || finding.createdAt.slice(0, 10),
  'date.deadline': finding => finding.deadlineDate,
  'measure.credit_balance': finding => finding.creditBalance,
  'measure.collateral_value': finding => finding.collateralValue ?? 0,
  'measure.exposure': finding => finding.exposureAmount,
  'measure.quantity': finding => finding.quantity,
  'flag.overdue': finding => finding.isOverdue,
};

const workflowStatusLabels: Record<Finding['workflowStatus'], string> = {
  PENDING: 'Chờ chi nhánh khắc phục',
  SUBMITTED_BRANCH: 'Chờ Kiểm soát chi nhánh',
  SUBMITTED_BRANCH_LEADER: 'Chờ Lãnh đạo chi nhánh',
  SUBMITTED_INTERNAL: 'Chờ Khối Nội Bộ',
  REJECTED: 'Đã chuyển trả',
  WAIVED_RESOLVED: 'Đã đóng lỗi',
};

const slaStatusLabels: Record<Finding['slaStatus'], string> = {
  ON_TRACK: 'Trong hạn',
  DUE_SOON: 'Sắp đến hạn',
  OVERDUE: 'Quá hạn',
  // Was missing: a closed finding grouped or exported by SLA status rendered an empty label.
  CLOSED: 'Đã đóng',
};

function normalizedReportValue(value: ReportFieldValue): ReportFieldValue {
  return typeof value === 'string' ? value.trim().toLocaleLowerCase('vi-VN') : value;
}

function valuesEqual(left: ReportFieldValue, right: ReportFieldValue): boolean {
  return normalizedReportValue(left) === normalizedReportValue(right);
}

function matchesReportRule(finding: Finding, rule: ReportFilterRule): boolean {
  const actual = reportFieldAccessors[rule.key](finding);
  switch (rule.operator) {
    case 'op.eq': return rule.value !== undefined && valuesEqual(actual, rule.value);
    case 'op.neq': return rule.value !== undefined && !valuesEqual(actual, rule.value);
    case 'op.contains': return String(actual).toLocaleLowerCase('vi-VN').includes(String(rule.value).toLocaleLowerCase('vi-VN'));
    case 'op.in': return Boolean(rule.values?.some(value => valuesEqual(actual, value)));
    case 'op.gte': return rule.value !== undefined && actual >= rule.value;
    case 'op.lte': return rule.value !== undefined && actual <= rule.value;
    case 'op.between': return rule.from !== undefined && rule.to !== undefined && actual >= rule.from && actual <= rule.to;
    case 'op.is_true': return actual === true;
    case 'op.is_false': return actual === false;
  }
}

function applyCanonicalReportRules(items: Finding[], rules: ReportFilterRule[], match: ReportRunRequest['match']): Finding[] {
  if (rules.length === 0) return items;
  return items.filter(finding => match === 'ANY'
    ? rules.some(rule => matchesReportRule(finding, rule))
    : rules.every(rule => matchesReportRule(finding, rule)));
}

function customerRepresentatives(items: Finding[]): Finding[] {
  return [...new Map(items.map(item => [`${item.branchCode}:${item.cif}`, item])).values()];
}

function calculateReportMetric(items: Finding[], key: ReportMetricKey): number {
  const customers = customerRepresentatives(items);
  switch (key) {
    case 'metric.customer_count': return customers.length;
    case 'metric.finding_count': return items.length;
    case 'metric.exposure_sum': return items.reduce((sum, item) => sum + item.exposureAmount, 0);
    case 'metric.credit_balance_sum': return customers.reduce((sum, item) => sum + item.creditBalance, 0);
    case 'metric.collateral_value_sum': return customers.reduce((sum, item) => sum + (item.collateralValue ?? 0), 0);
    case 'metric.quantity_sum': return items.reduce((sum, item) => sum + item.quantity, 0);
    case 'metric.overdue_count': return items.filter(item => item.isOverdue).length;
    case 'metric.resolved_count': return items.filter(item => item.workflowStatus === 'WAIVED_RESOLVED').length;
    case 'metric.remediation_rate': return items.length
      ? Math.round((items.filter(item => item.workflowStatus === 'WAIVED_RESOLVED').length / items.length) * 1000) / 10
      : 0;
  }
}

function calculateMetricValues(items: Finding[], metrics: ReportMetricKey[]): Partial<Record<ReportMetricKey, number>> {
  return Object.fromEntries(metrics.map(key => [key, calculateReportMetric(items, key)]));
}

function reportValueLabel(key: ReportFieldKey, value: ReportFieldValue, finding: Finding): string {
  if (key === 'dimension.branch') return `${finding.branchCode} · ${finding.branchName}`;
  if (key === 'dimension.channel') return `${finding.channelCode} · ${finding.channelName}`;
  if (key === 'dimension.campaign') {
    const campaign = auditCampaigns.find(item => item.id === finding.campaignId);
    return campaign ? `${campaign.code} · ${campaign.name}` : 'Chưa gắn chuyên đề';
  }
  if (key === 'dimension.workflow_status') return workflowStatusLabels[finding.workflowStatus];
  if (key === 'dimension.sla_status') return slaStatusLabels[finding.slaStatus];
  if (key === 'dimension.business_line') return finding.businessLine ? businessLineLabels[finding.businessLine] : 'Chưa phân loại';
  if (key === 'dimension.risk_level') return finding.riskLevel ? riskLevelLabels[finding.riskLevel] : 'Chưa chấm';
  if (key === 'dimension.inspection_team') return finding.inspectionTeamCode || 'Chưa gắn đoàn';
  if (key === 'flag.overdue') return value ? 'Quá hạn' : 'Chưa quá hạn';
  if (key === 'date.audit' || key === 'date.deadline') return value ? formatDate(String(value)) : 'Chưa xác định';
  return String(value || 'Chưa xác định');
}

function executeReportRun(items: Finding[], query: ReportRunRequest): ReportRunResult {
  const matched = applyCanonicalReportRules(items, query.rules, query.match);
  const groups = new Map<string, { label: string; items: Finding[] }>();
  for (const finding of matched) {
    const value = reportFieldAccessors[query.groupBy](finding);
    const key = String(value || 'UNASSIGNED');
    const current = groups.get(key) || { label: reportValueLabel(query.groupBy, value, finding), items: [] };
    current.items.push(finding);
    groups.set(key, current);
  }
  const sortKey = query.sort?.key || query.metrics[0];
  const direction = query.sort?.direction === 'asc' ? 1 : -1;
  const rows = [...groups.entries()].map(([key, group]) => ({
    key,
    label: group.label,
    metricValues: calculateMetricValues(group.items, query.metrics),
  })).sort((left, right) => {
    const delta = ((left.metricValues[sortKey] || 0) - (right.metricValues[sortKey] || 0)) * direction;
    return delta || left.label.localeCompare(right.label, 'vi-VN');
  }).slice(0, query.limit);

  let pivot: ReportRunResult['pivot'];
  if (query.pivotBy) {
    const columnGroups = new Map<string, { label: string; items: Finding[] }>();
    const rowGroups = new Map<string, { label: string; cells: Map<string, Finding[]> }>();
    for (const finding of matched) {
      const rowValue = reportFieldAccessors[query.groupBy](finding);
      const columnValue = reportFieldAccessors[query.pivotBy](finding);
      const rowKey = String(rowValue || 'UNASSIGNED');
      const columnKey = String(columnValue || 'UNASSIGNED');
      const column = columnGroups.get(columnKey) || { label: reportValueLabel(query.pivotBy, columnValue, finding), items: [] };
      column.items.push(finding);
      columnGroups.set(columnKey, column);
      const row = rowGroups.get(rowKey) || { label: reportValueLabel(query.groupBy, rowValue, finding), cells: new Map<string, Finding[]>() };
      const cell = row.cells.get(columnKey);
      if (cell) cell.push(finding);
      else row.cells.set(columnKey, [finding]);
      rowGroups.set(rowKey, row);
    }
    if (columnGroups.size > 25) {
      throw new HttpProblem(422, 'REPORT_PIVOT_TOO_WIDE', 'Bảng chéo có quá nhiều cột', `Điều kiện hiện tại tạo ${columnGroups.size} cột. Hãy lọc thêm dữ liệu hoặc chọn trường cột khác để giới hạn tối đa 25 cột.`);
    }
    const metric = query.metrics[0];
    const columns = [...columnGroups.entries()]
      .map(([key, column]) => ({ key, label: column.label }))
      .sort((left, right) => left.label.localeCompare(right.label, 'vi-VN'));
    pivot = {
      rowField: query.groupBy,
      columnField: query.pivotBy,
      metric,
      columns,
      rows: [...rowGroups.entries()].map(([key, row]) => {
        const values = Object.fromEntries(columns.map(column => [column.key, calculateReportMetric(row.cells.get(column.key) || [], metric)]));
        return { key, label: row.label, values, total: Object.values(values).reduce((sum, value) => sum + value, 0) };
      }).sort((left, right) => right.total - left.total || left.label.localeCompare(right.label, 'vi-VN')).slice(0, query.limit),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    query,
    matchedFindingCount: matched.length,
    metricValues: calculateMetricValues(matched, query.metrics),
    groups: rows,
    pivot,
  };
}

/**
 * Detail rows behind one aggregated cell. The cell is addressed by the *values* of the group and
 * pivot fields rather than by a client-supplied list of ids, so the rows can only ever come from the
 * caller's own data scope re-applied here.
 */
/**
 * Trường báo cáo mà người có các vai trò này được thấy (và, khi cần, được xuất). Mọi đường trả dữ
 * liệu theo hồ sơ ngoài màn chạy báo cáo, như drill và CSV danh sách, phải qua đây để cấu hình
 * "ẩn theo vai trò" và "cho phép xuất" của quản trị viên có hiệu lực ở mọi nơi chứ không chỉ ở danh mục.
 */
function reportFieldKeysOfferedTo(roles: readonly UserRole[], purpose: 'view' | 'export'): Set<ReportFieldKey> {
  return new Set(normalizedReportCatalogConfiguration().fields
    .filter(field => field.isActive && !isHiddenForRoles(field, roles) && (purpose === 'view' || field.exportable))
    .map(field => field.key));
}

function executeReportDrill(items: Finding[], request: ReportDrillRequest, roles: readonly UserRole[]): ReportDrillResult {
  const offered = reportFieldKeysOfferedTo(roles, 'view');
  const { query, rowKey, columnKey } = request;
  const matched = applyCanonicalReportRules(items, query.rules, query.match);
  const inCell = matched.filter(finding => {
    if (rowKey !== undefined && String(reportFieldAccessors[query.groupBy](finding) || 'UNASSIGNED') !== rowKey) return false;
    if (columnKey !== undefined && query.pivotBy && String(reportFieldAccessors[query.pivotBy](finding) || 'UNASSIGNED') !== columnKey) return false;
    return true;
  });
  const sample = inCell[0];
  const start = (request.page - 1) * request.pageSize;
  return {
    total: inCell.length,
    page: request.page,
    pageSize: request.pageSize,
    rowLabel: sample && rowKey !== undefined ? reportValueLabel(query.groupBy, reportFieldAccessors[query.groupBy](sample), sample) : undefined,
    columnLabel: sample && columnKey !== undefined && query.pivotBy ? reportValueLabel(query.pivotBy, reportFieldAccessors[query.pivotBy](sample), sample) : undefined,
    rows: [...inCell]
      .sort((left, right) => right.exposureAmount - left.exposureAmount || left.cif.localeCompare(right.cif, 'vi-VN'))
      .slice(start, start + request.pageSize)
      .map(finding => ({
        findingId: finding.id,
        ...(offered.has('dimension.cif') ? { cif: finding.cif } : {}),
        ...(offered.has('dimension.customer') ? { customerName: finding.customerName } : {}),
        branchCode: finding.branchCode,
        branchName: finding.branchName,
        department: finding.department,
        ...(offered.has('dimension.officer') ? { officerName: finding.officerName } : {}),
        errorCode: finding.errorCode,
        errorTitle: finding.errorTitle,
        workflowStatusLabel: workflowStatusLabels[finding.workflowStatus],
        slaStatusLabel: slaStatusLabels[finding.slaStatus],
        deadlineDate: finding.deadlineDate,
        ...(offered.has('measure.exposure') ? { exposureAmount: finding.exposureAmount } : {}),
        ...(offered.has('measure.credit_balance') ? { creditBalance: finding.creditBalance } : {}),
      })),
  };
}

function normalizedReportCatalogConfiguration(): ReportCatalogConfiguration {
  const configuredFields = new Map(reportCatalogConfiguration.fields.map(field => [field.key, field]));
  const configuredMetrics = new Map(reportCatalogConfiguration.metrics.map(metric => [metric.key, metric]));
  return {
    ...reportCatalogConfiguration,
    fields: REPORT_FIELD_CATALOG.map((base, index) => {
      const configured = configuredFields.get(base.key);
      return {
        ...base,
        label: configured?.label || base.label,
        isActive: configured?.isActive ?? true,
        filterable: (configured?.isActive ?? true) && (configured?.filterable ?? DEFAULT_REPORT_FILTER_FIELDS.has(base.key)),
        groupable: base.groupable && (configured?.groupable ?? base.groupable),
        exportable: base.exportable && (configured?.exportable ?? base.exportable),
        defaultExport: configured?.defaultExport ?? DEFAULT_REPORT_EXPORT_FIELDS.has(base.key),
        sortOrder: configured?.sortOrder ?? index,
        hiddenForRoles: configured?.hiddenForRoles ?? [],
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, 'vi-VN')),
    metrics: REPORT_METRIC_CATALOG.map((base, index) => {
      const configured = configuredMetrics.get(base.key);
      return {
        ...base,
        label: configured?.label || base.label,
        isActive: configured?.isActive ?? DEFAULT_REPORT_METRICS.has(base.key),
        sortOrder: configured?.sortOrder ?? index,
        hiddenForRoles: configured?.hiddenForRoles ?? [],
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, 'vi-VN')),
  };
}

/**
 * `roles` undefined means the full catalog (labels for an export the caller already passed the
 * availability check for); a role list narrows it to what those roles may see.
 */
function buildReportCatalog(items: Finding[], roles?: readonly UserRole[]): ReportCatalog {
  const configuration = normalizedReportCatalogConfiguration();
  const visible = (item: { hiddenForRoles?: readonly UserRole[] }) => !roles || !isHiddenForRoles(item, roles);
  const fields = configuration.fields.filter(field => field.isActive && visible(field)).map(field => {
    if (field.valueType !== 'ENUM') return { ...field };
    const options = new Map<string, string>();
    for (const finding of items) {
      const value = reportFieldAccessors[field.key](finding);
      const key = String(value);
      options.set(key, reportValueLabel(field.key, value, finding));
    }
    return {
      ...field,
      options: [...options.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'vi-VN')),
    };
  });
  return {
    version: 'report-keys.v1',
    fields,
    operators: REPORT_OPERATOR_CATALOG,
    metrics: configuration.metrics.filter(metric => metric.isActive && visible(metric)),
  };
}

/**
 * Publishing a report to a role that cannot see one of its fields would hand that role a report
 * that fails on open, so refuse it at the moment of sharing.
 */
function assertSharedRolesCanRun(query: ReportRunRequest | undefined, columns: ReportFieldKey[] | undefined, roles: readonly UserRole[]): void {
  if (!query) return;
  for (const role of roles) {
    try {
      assertReportConfigurationAvailable(query, columns, [role]);
    } catch (reason) {
      if (reason instanceof HttpProblem && reason.status === 422) {
        throw new HttpProblem(422, 'REPORT_NOT_AVAILABLE_FOR_ROLE', 'Báo cáo dùng trường vai trò này không được xem', `Vai trò ${role} không được xem một trường hoặc chỉ số của báo cáo này. Hãy bỏ vai trò đó hoặc bật lại trường trong cấu hình trường báo cáo.`);
      }
      throw reason;
    }
  }
}

function assertReportConfigurationAvailable(query: ReportRunRequest, columns?: ReportFieldKey[], roles?: readonly UserRole[]): void {
  const configuration = normalizedReportCatalogConfiguration();
  // A field hidden from the caller's roles is treated exactly like a switched-off one, so the
  // server never runs or exports what the catalog would not have offered.
  const offered = <T extends { isActive: boolean; hiddenForRoles?: readonly UserRole[] }>(item: T): T => (
    roles && isHiddenForRoles(item, roles) ? { ...item, isActive: false } : item
  );
  const fields = new Map(configuration.fields.map(field => [field.key, offered(field)]));
  const metrics = new Map(configuration.metrics.map(metric => [metric.key, offered(metric)]));
  const unavailableRule = query.rules.find(rule => !fields.get(rule.key)?.isActive || !fields.get(rule.key)?.filterable);
  if (unavailableRule) {
    throw new HttpProblem(422, 'REPORT_FIELD_DISABLED', 'Trường báo cáo đã tắt', 'Bộ lọc đang dùng một trường không còn được quản trị viên cho phép.');
  }
  const groupField = fields.get(query.groupBy);
  if (!groupField?.isActive || !groupField.groupable) {
    throw new HttpProblem(422, 'REPORT_GROUP_DISABLED', 'Cách xem không còn áp dụng', 'Trường phân nhóm không còn được quản trị viên cho phép.');
  }
  if (query.pivotBy) {
    const pivotField = fields.get(query.pivotBy);
    if (!pivotField?.isActive || !pivotField.groupable) {
      throw new HttpProblem(422, 'REPORT_PIVOT_DISABLED', 'Cách xem bảng chéo không còn áp dụng', 'Trường cột của bảng chéo không còn được quản trị viên cho phép.');
    }
  }
  if (query.metrics.some(key => !metrics.get(key)?.isActive)) {
    throw new HttpProblem(422, 'REPORT_METRIC_DISABLED', 'Chỉ số báo cáo đã tắt', 'Báo cáo đang dùng một chỉ số không còn được quản trị viên cho phép.');
  }
  if (columns?.some(key => {
    const field = fields.get(key);
    return !field?.isActive || !field.exportable;
  })) {
    throw new HttpProblem(422, 'REPORT_EXPORT_FIELD_DISABLED', 'Cột xuất đã tắt', 'Báo cáo đang dùng một cột không còn được quản trị viên cho phép xuất.');
  }
}

function applyReportFilters(items: Finding[], filters: ReportFilterQuery): Finding[] {
  return items.filter(finding => {
    if (filters.branchCode && finding.branchCode !== filters.branchCode) return false;
    if (filters.department && finding.department !== filters.department) return false;
    if (filters.workflowStatus && finding.workflowStatus !== filters.workflowStatus) return false;
    if (filters.errorCode && !finding.errorCode.toLocaleLowerCase('vi-VN').includes(filters.errorCode.toLocaleLowerCase('vi-VN'))) return false;
    const findingDate = finding.auditDate || finding.createdAt.slice(0, 10);
    if (filters.dateFrom && findingDate < filters.dateFrom) return false;
    if (filters.dateTo && findingDate > filters.dateTo) return false;
    return true;
  });
}

interface IdempotencyContext<T> {
  cacheKey?: string;
  requestHash?: string;
  claimToken?: string;
  method: string;
  path: string;
  replay?: T;
  claimed?: boolean;
}

async function idempotencyContext<T = Finding>(
  request: FastifyRequest,
  user: UserProfile,
  body: unknown,
): Promise<IdempotencyContext<T>> {
  const rawKey = request.headers['idempotency-key'];
  const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
  if (!key) {
    throw new HttpProblem(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Thiếu Idempotency-Key', 'Mọi lệnh thay đổi trạng thái phải có Idempotency-Key để chống xử lý lặp.');
  }
  if (key.length > 255) {
    throw new HttpProblem(422, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key không hợp lệ', 'Idempotency-Key không được dài quá 255 ký tự.');
  }

  const path = request.url.split('?')[0];
  const cacheKey = `${user.id}:${request.method}:${request.url}:${key}`;
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const claim = await idempotencyStore.claim(cacheKey, requestHash, { method: request.method, path });
  if (claim.state === 'CONFLICT') {
    throw new HttpProblem(409, 'IDEMPOTENCY_CONFLICT', 'Xung đột Idempotency-Key', 'Idempotency-Key đã được dùng với nội dung yêu cầu khác.');
  }
  if (claim.state === 'IN_PROGRESS') {
    throw new HttpProblem(409, 'IDEMPOTENCY_IN_PROGRESS', 'Yêu cầu đang được xử lý', 'Một yêu cầu cùng Idempotency-Key đang xử lý. Hãy chờ kết quả hoặc dùng khóa mới cho nội dung khác.');
  }
  if (claim.state === 'REPLAY') {
    return {
      cacheKey,
      requestHash,
      method: request.method,
      path,
      replay: structuredClone(claim.record.response) as T,
    };
  }
  const context = { cacheKey, requestHash, claimToken: claim.claimToken, method: request.method, path, claimed: true };
  idempotencyRequests.set(request, context);
  return context;
}

async function rememberIdempotentResponse<T>(
  context: { cacheKey?: string; requestHash?: string; claimToken?: string; method?: string; path?: string; claimed?: boolean },
  response: T,
  status = 200,
): Promise<void> {
  if (!context.cacheKey || !context.requestHash) return;
  await idempotencyStore.put(
    context.cacheKey,
    { requestHash: context.requestHash, claimToken: context.claimToken, response: structuredClone(response) },
    { method: context.method ?? 'POST', path: context.path ?? '', status },
  );
  context.claimed = false;
}

// ----------------------------------------------------
// REST API ENDPOINTS (/api/v1/)
// ----------------------------------------------------

// Healthcheck
app.get('/api/v1/health', async () => ({ status: 'UP', timestamp: new Date().toISOString() }));
/**
 * `warning` của hai kiểm tra dưới đây mang nguyên văn thông điệp lỗi của driver: chuỗi lỗi `pg`
 * thường lộ host, cổng, tên database và cả lý do xác thực thất bại, còn lỗi Drive lộ chi tiết
 * cấu hình credential. Vì `/api/v1/ready` là endpoint công khai (probe hạ tầng cần gọi được),
 * mặc định phải cắt phần chi tiết đó; chỉ quản trị viên đã đăng nhập mới nhận bản đầy đủ.
 */
const REDACTED_DIAGNOSTIC = 'Chi tiết lỗi chỉ hiển thị cho quản trị viên đã đăng nhập.';

export function buildReadinessPayload(
  dataStore: StateRepositoryStatus,
  evidenceStorage: EvidenceStorageStatus,
  options: {
    includeDiagnostics?: boolean;
    authMode?: string;
    runtimeEnvironment?: string;
    scannerConfigured?: boolean;
  } = {},
) {
  const includeDiagnostics = options.includeDiagnostics ?? false;
  const authMode = options.authMode ?? 'local-credential-session';
  const runtimeEnvironment = options.runtimeEnvironment ?? process.env.NODE_ENV;
  const scannerRequired = runtimeEnvironment === 'production';
  const scannerConfigured = options.scannerConfigured ?? evidenceScannerConfigurationStatus(process.env) === 'configured';
  const scannerReady = !scannerRequired || scannerConfigured;
  const productionSafeAuth = authMode === 'credentials' || authMode === 'oidc';
  const diagnostic = (warning: string | undefined, fallback: string): string => (
    includeDiagnostics ? warning ?? fallback : REDACTED_DIAGNOSTIC
  );

  const postgresUnavailable = dataStore.mode === 'postgres' && !dataStore.ready;
  const dataStoreMessage = dataStore.mode === 'postgres'
    ? postgresUnavailable
      ? `Postgres không sẵn sàng. ${diagnostic(dataStore.warning, 'Không thể xác nhận kết nối database.')}`
      : 'Postgres đã kết nối; state đang lưu bền vững ngoài filesystem serverless.'
    : dataStore.durable
      ? 'Local mode đang lưu trạng thái bền vững bằng JSON nguyên tử.'
      : 'Local mode đang chạy bằng bộ nhớ; dữ liệu sẽ mất khi tiến trình dừng.';
  const evidenceMessage = evidenceStorage.ready
    ? ''
    : evidenceStorage.mode === 'google-drive'
      ? ` Google Drive chưa sẵn sàng. ${diagnostic(evidenceStorage.warning, 'Adapter API v3 chưa được cài đặt.')} Hệ thống không fallback local.`
      : ` Chế độ lưu minh chứng không hợp lệ. ${diagnostic(evidenceStorage.warning, 'Cần cấu hình EVIDENCE_STORAGE_MODE hợp lệ.')} Hệ thống không fallback local.`;
  const scannerMessage = scannerReady
    ? ''
    : ' Scanner minh chứng chưa cấu hình; mọi tệp mới vẫn bị giữ QUARANTINED và không thể được dùng.';
  const ready = !postgresUnavailable && evidenceStorage.ready && scannerReady;
  const message = ready
    ? `${dataStoreMessage}${evidenceMessage}${scannerMessage} Các dependency chính đã sẵn sàng.`
    : `${dataStoreMessage}${evidenceMessage}${scannerMessage} Chưa đủ điều kiện phục vụ production.`;
  // Chỉ nhánh Postgres của StateRepositoryStatus mới có trường warning, nên phải hỏi trước khi đọc.
  const redactedDataStore: StateRepositoryStatus = includeDiagnostics
    || !('warning' in dataStore) || dataStore.warning === undefined
    ? dataStore
    : { ...dataStore, warning: REDACTED_DIAGNOSTIC };
  const redactedEvidenceStorage: EvidenceStorageStatus = includeDiagnostics || evidenceStorage.warning === undefined
    ? evidenceStorage
    : { ...evidenceStorage, warning: REDACTED_DIAGNOSTIC };
  return {
    status: ready ? 'READY' as const : 'DEGRADED' as const,
    ready,
    checks: {
      dataStore: redactedDataStore,
      evidenceStorage: redactedEvidenceStorage,
      evidenceScanner: { configured: scannerConfigured, required: scannerRequired },
      auth: { mode: authMode, productionSafe: productionSafeAuth },
    },
    message,
  };
}

/** Xác định người gọi có phải quản trị viên đã đăng nhập không, mà không ném lỗi khi chưa đăng nhập. */
async function optionalAdminViewer(request: FastifyRequest): Promise<UserProfile | undefined> {
  const session = await resolveRequestSession(request);
  if (!session) return undefined;
  const user = appUsers.find(item => item.id === session.userId && item.isActive);
  return user?.roles.includes('ADMIN') ? user : undefined;
}

app.get('/api/v1/ready', async (req) => buildReadinessPayload(
  await stateRepository.getStatus(),
  await googleDriveService.getStorageStatus(),
  {
    includeDiagnostics: Boolean(await optionalAdminViewer(req)),
    authMode: process.env.AUTH_MODE,
    runtimeEnvironment: process.env.NODE_ENV,
    scannerConfigured: evidenceScannerConfigurationStatus(process.env) === 'configured',
  },
));

function requireCronAuthorization(request: FastifyRequest): void {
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

app.route({
  method: ['GET', 'POST'],
  url: internalSlaPath,
  handler: async (request) => {
    requireCronAuthorization(request);
    // The one daily Vercel Cron has two production duties: recompute SLA and perform a real
    // PostgreSQL probe plus snapshot transaction. This creates useful database activity without
    // manufacturing rows merely to keep a free Supabase project warm.
    const dataStore = await stateRepository.getStatus();
    if ('ready' in dataStore && !dataStore.ready) {
      throw new HttpProblem(503, 'CRON_DATABASE_UNAVAILABLE', 'Database chưa sẵn sàng', dataStore.warning ?? 'Cron không thể kết nối PostgreSQL.');
    }
    const orphanEvidenceUploads = await cleanupExpiredEvidenceUploads();
    const revokedEvidenceQuarantine = await sweepRevokedEvidenceQuarantine();
    return {
      success: true,
      maintenance: {
        databaseActivity: true,
        dataStore: { mode: dataStore.mode, durable: dataStore.durable },
        orphanEvidenceUploads,
        revokedEvidenceQuarantine,
      },
      ...(await evaluateCurrentSlaState()),
    };
  },
});

app.route({
  method: ['GET', 'POST'],
  url: internalOutboxPath,
  handler: async (request) => {
    requireCronAuthorization(request);
    if (!postgresOutbox) {
      throw new HttpProblem(503, 'OUTBOX_NOT_DURABLE', 'Outbox chưa sẵn sàng', 'Worker chỉ được chạy trên PostgreSQL outbox bền vững.');
    }
    const { runOutboxOnce } = await import('./worker/outbox-runner');
    return { success: true, outbox: await runOutboxOnce() };
  },
});

app.get('/api/v1/integrations/google-drive/connect', async (req, reply) => {
  const user = getCurrentUser(req);
  requireAdmin(user);
  const state = createGoogleDriveOAuthState({ userId: user.id, secret: googleOAuthStateSecret() });
  return reply.redirect(googleDriveService.createOAuthAuthorizationUrl(state));
});

app.get('/api/v1/integrations/google-drive/callback', async (req: FastifyRequest<{
  Querystring: { code?: string; error?: string; state?: string };
}>, reply) => {
  const user = getCurrentUser(req);
  requireAdmin(user);
  if (req.query.error) throw new HttpProblem(422, 'GOOGLE_OAUTH_DENIED', 'Kết nối Google Drive bị từ chối', 'Tài khoản Google không chấp thuận quyền truy cập Drive.');
  if (!req.query.code || !req.query.state) throw new HttpProblem(422, 'GOOGLE_OAUTH_CALLBACK_INVALID', 'OAuth callback không hợp lệ', 'Google không trả authorization code hoặc state.');
  const state = verifyGoogleDriveOAuthState({ state: req.query.state, secret: googleOAuthStateSecret() });
  if (state.userId !== user.id) throw new HttpProblem(403, 'GOOGLE_OAUTH_STATE_USER_MISMATCH', 'OAuth callback không hợp lệ', 'Kết nối Google Drive phải được hoàn tất bởi đúng quản trị viên đã bắt đầu.');
  const refreshToken = await googleDriveService.exchangeOAuthCode(req.query.code);
  try {
    googleDriveOAuthCredential = {
      encryptedRefreshToken: encryptGoogleDriveRefreshToken(refreshToken, googleOAuthEncryptionKey()),
      connectedByUserId: user.id,
      connectedAt: new Date().toISOString(),
    };
  } catch {
    googleDriveService.setOAuthRefreshToken(undefined);
    throw new HttpProblem(503, 'GOOGLE_OAUTH_TOKEN_STORAGE_FAILED', 'Không thể lưu kết nối Google Drive', 'Kiểm tra GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY rồi kết nối lại.');
  }
  recordUserSecurityEvent(req, user, {
    type: 'ADMIN_GOOGLE_DRIVE_CONNECTED',
    outcome: 'SUCCESS',
    detail: 'Đấu nối Google Drive cá nhân làm kho minh chứng.',
  });
  await persistLocalState();
  return reply.type('text/html; charset=utf-8').send('<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Google Drive đã kết nối</title></head><body><p>Đã kết nối Google Drive cá nhân. Bạn có thể đóng cửa sổ này và quay lại AuditBGS.</p></body></html>');
});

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
  const user = appUsers.find(candidate => candidate.isActive && [candidate.email, candidate.googleWorkspaceEmail]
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
    const user = appUsers.find(item => item.isActive && item.email.toLocaleLowerCase('en-US') === email);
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
      const credential = authenticatorCredentials.find(item => item.userId === user.id && isAuthenticatorConfirmed(item));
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
  // tên không tồn tại — nếu chỉ khoá tài khoản có thật thì 429 sẽ tố cáo tài khoản nào tồn tại.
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

  const emailOwner = appUsers.find(item => item.isActive && item.email.toLocaleLowerCase('vi-VN') === normalizedUsername);
  const directoryEntry = credentialDirectory.find(item => item.username === normalizedUsername || item.userId === emailOwner?.id);
  // Always verify a hash, even for an unknown username, so timing does not disclose existence.
  const candidate = directoryEntry ? appUsers.find(item => item.id === directoryEntry.userId && item.isActive) : undefined;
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
    const credential = authenticatorCredentials.find(item => item.userId === user.id && isAuthenticatorConfirmed(item));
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
  const endingSession = token ? await sessionBackend.resolve(token) : undefined;
  if (token) await sessionBackend.revoke(token);
  if (endingSession) {
    const owner = appUsers.find(item => item.id === endingSession.userId);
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
  const credential = credentialDirectory.find(item => item.userId === user.id);
  const passwordValid = await verifyPassword(body.password, credential?.passwordHash ?? unknownUserPasswordHash);
  if (!credential || !passwordValid) {
    await recordAttemptFailure(req, attemptKey, user.username, 'AUTH_LOGIN_FAILED', 'Xác thực lại không thành công: mật khẩu hiện tại không đúng.');
    throw new HttpProblem(401, 'STEP_UP_INVALID', 'Xác thực lại không thành công', 'Mật khẩu hiện tại không đúng.');
  }
  if (mfaRequiredFor(user)) {
    const authenticator = authenticatorCredentials.find(item => item.userId === user.id && isAuthenticatorConfirmed(item));
    const validMfa = authenticator && body.mfaCode
      ? await consumeTotpCode(user.id, decryptTotpSecret(authenticator.encryptedSecret, authenticatorEncryptionKey()), body.mfaCode, Date.now())
      : false;
    if (!validMfa) {
      if (body.mfaCode) await recordAttemptFailure(req, attemptKey, user.username, 'AUTH_MFA_FAILED', 'Xác thực lại không thành công: mã Authenticator không đúng.');
      throw new HttpProblem(401, 'MFA_REQUIRED', 'Cần mã Authenticator', 'Nhập mã 6 chữ số đang hiển thị trong Google Authenticator để xác thực lại.');
    }
  }
  await clearLoginFailures(attemptKey);
  if (!await sessionBackend.markStepUp(token ?? '')) throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Phiên đăng nhập đã hết hạn.');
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
  const user = appUsers.find(item => item.isActive && (item.authUserId === session.user.id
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
  const credential = credentialDirectory.find(item => item.userId === user.id);
  if (!credential || !body.currentPassword || !(await verifyPassword(body.currentPassword, credential.passwordHash))) {
    await recordAttemptFailure(req, attemptKey, user.username, 'AUTH_LOGIN_FAILED', 'Đổi mật khẩu không thành công: mật khẩu hiện tại không đúng.');
    throw new HttpProblem(422, 'CURRENT_PASSWORD_INVALID', 'Mật khẩu hiện tại không đúng', 'Nhập đúng mật khẩu hiện tại để tiếp tục.');
  }
  await clearLoginFailures(attemptKey);
  credential.passwordHash = await hashPassword(body.password);
  const revokedSessions = await sessionBackend.revokeAllForUser(user.id);
  recordUserSecurityEvent(req, user, { type: 'AUTH_PASSWORD_CHANGED', outcome: 'SUCCESS', detail: `Người dùng tự đổi mật khẩu; thu hồi ${revokedSessions} phiên.` });
  await persistLocalState();
  return { user };
});

app.get('/api/v1/me', async (req) => {
  const user = getCurrentUser(req);
  return { user };
});

// Nháp giải trình đang soạn, lưu theo người dùng để không mất khi đóng trình duyệt hay đổi máy.
// Bảng riêng (migration 0133) nên mỗi lần lưu chỉ ghi các hàng của chính người đó, không đụng snapshot.
async function publicTableExists(poolLike: PostgresPoolLike, name: string): Promise<boolean> {
  const client = await poolLike.connect();
  try {
    const result = await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${name}`]);
    return result.rows[0]?.present === true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}

const userDraftStore: UserDraftStore = stateRepository instanceof PostgresStateRepository
  ? (await publicTableExists(pool as unknown as PostgresPoolLike, 'user_drafts')
    ? new PostgresUserDrafts(pool as unknown as PostgresPoolLike)
    : new UnavailableUserDraftStore('Chưa có bảng user_drafts (migration 0133).'))
  : new FileUserDraftStore(process.env.NODE_ENV === 'test' ? undefined : path.join(process.cwd(), 'data', 'user-drafts.json'));

const DraftScopeSchema = z.enum(DRAFT_SCOPES);
const DraftChangesBodySchema = z.object({
  drafts: z.record(
    z.string().min(1).max(DRAFT_LIMITS.maxKeyLength).refine(key => key !== '__proto__', 'Khóa nháp không hợp lệ.'),
    z.union([z.null(), z.object({ text: z.string().max(DRAFT_LIMITS.maxTextLength), updatedAt: z.string().datetime() })]),
  ).refine(value => Object.keys(value).length <= DRAFT_LIMITS.maxPerScope, `Mỗi lần gửi tối đa ${DRAFT_LIMITS.maxPerScope} nháp.`),
});

function draftStoreUnavailable(error: unknown): never {
  if (error instanceof DraftStoreUnavailableError) {
    throw new HttpProblem(503, 'DRAFT_STORE_UNAVAILABLE', 'Chưa lưu nháp lên máy chủ được', 'Máy chủ chưa sẵn sàng lưu nháp. Nháp vẫn được giữ trên máy này.');
  }
  throw error;
}

app.get('/api/v1/me/drafts/:scope', async (req: FastifyRequest<{ Params: { scope: string } }>) => {
  const user = getCurrentUser(req);
  const scope = DraftScopeSchema.parse(req.params.scope);
  return { scope, drafts: await userDraftStore.list(user.id, scope).catch(draftStoreUnavailable) };
});

app.put('/api/v1/me/drafts/:scope', async (req: FastifyRequest<{ Params: { scope: string }; Body: unknown }>) => {
  const user = getCurrentUser(req);
  const scope = DraftScopeSchema.parse(req.params.scope);
  const body = DraftChangesBodySchema.parse(req.body);
  const now = new Date();
  // Giờ máy khách chỉ để phân thắng thua giữa hai máy; không cho đặt giờ ở tương lai để chặn mọi bản sau.
  const latest = new Date(now.getTime() + 5 * 60_000).toISOString();
  const changes: Record<string, DraftChange> = {};
  for (const [key, change] of Object.entries(body.drafts)) {
    changes[key] = change === null ? null : { text: change.text, updatedAt: change.updatedAt > latest ? now.toISOString() : change.updatedAt };
  }
  return { scope, drafts: await userDraftStore.apply(user.id, scope, changes, now).catch(draftStoreUnavailable) };
});

app.get('/api/v1/campaigns', async (req) => {
  const user = getCurrentUser(req);
  return auditCampaigns.filter(campaign => canAccessCampaign(user, campaign));
});

const catalogManagerRoles = APP_CAPABILITY_ROLES.CONFIGURE_CATALOG;

function requireCatalogManager(user: UserProfile): void {
  if (!hasAppCapability(user.roles, 'CONFIGURE_CATALOG')) requireRoles(user, [...catalogManagerRoles]);
}

function requireAppCapability(user: UserProfile, capability: 'CREATE_FINDING' | 'IMPORT_FINDINGS'): void {
  if (!hasAppCapability(user.roles, capability)) {
    requireRoles(user, [...APP_CAPABILITY_ROLES[capability]]);
  }
}

app.post('/api/v1/admin/campaigns', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
  const user = getCurrentUser(req);
  requireCatalogManager(user);
  const body = CreateAuditCampaignSchema.parse(req.body);
  if (auditCampaigns.some(item => item.code.toLocaleLowerCase('vi-VN') === body.code.toLocaleLowerCase('vi-VN'))) {
    throw new HttpProblem(409, 'CAMPAIGN_CODE_EXISTS', 'Mã chuyên đề đã tồn tại', 'Hãy sử dụng mã chuyên đề khác.');
  }
  if (!appUsers.some(item => item.id === body.leadUserId && item.isActive)) throw new HttpProblem(422, 'CAMPAIGN_LEAD_INVALID', 'Trưởng đoàn không hợp lệ', 'Tài khoản trưởng đoàn không tồn tại hoặc đã bị khóa.');
  if (body.members.some(member => !appUsers.some(item => item.id === member.userId && item.isActive))) throw new HttpProblem(422, 'CAMPAIGN_MEMBER_INVALID', 'Thành viên không hợp lệ', 'Danh sách có tài khoản không tồn tại hoặc đã bị khóa.');
  if (body.reportChannelIds.some(id => !reportChannels.some(channel => channel.id === id && channel.isActive))) throw new HttpProblem(422, 'CAMPAIGN_CHANNEL_INVALID', 'Loại báo cáo không hợp lệ', 'Danh sách có loại báo cáo không hoạt động.');
  const now = new Date().toISOString();
  const campaign: AuditCampaign = {
    ...body, id: `campaign-${crypto.randomUUID()}`, status: 'DRAFT', driveProvisionStatus: 'NOT_CONFIGURED',
    version: 1, createdByUserId: user.id, createdAt: now, updatedAt: now,
  };
  auditCampaigns.push(campaign);
  await persistLocalState();
  return reply.code(201).send(campaign);
});

app.patch('/api/v1/admin/campaigns/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const user = getCurrentUser(req);
  requireCatalogManager(user);
  const body = UpdateAuditCampaignSchema.parse(req.body);
  const index = auditCampaigns.findIndex(item => item.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'CAMPAIGN_NOT_FOUND', 'Không tìm thấy chuyên đề', 'Chuyên đề không tồn tại.');
  const current = auditCampaigns[index];
  if (current.version !== body.expectedVersion) throw new HttpProblem(409, 'CAMPAIGN_VERSION_CONFLICT', 'Chuyên đề đã thay đổi', 'Hãy tải lại dữ liệu trước khi lưu.');
  if (body.status) {
    try { validateCampaignTransition(current.status, body.status); }
    catch { throw new HttpProblem(409, 'CAMPAIGN_TRANSITION_INVALID', 'Không thể đổi trạng thái', 'Chuyên đề phải đóng trước khi lưu trữ.'); }
  }
  const { expectedVersion: _expectedVersion, ...changes } = body;
  auditCampaigns[index] = { ...current, ...changes, version: current.version + 1, updatedAt: new Date().toISOString() };
  await persistLocalState();
  return auditCampaigns[index];
});

app.delete('/api/v1/admin/campaigns/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  requireCatalogManager(getCurrentUser(req));
  const index = auditCampaigns.findIndex(item => item.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'CAMPAIGN_NOT_FOUND', 'Không tìm thấy chuyên đề', 'Chuyên đề không tồn tại.');
  const campaign = auditCampaigns[index];
  if (campaign.status !== 'DRAFT') {
    throw new HttpProblem(409, 'CAMPAIGN_DELETE_REQUIRES_DRAFT', 'Chưa thể xóa chuyên đề', 'Chỉ có thể xóa chuyên đề ở trạng thái nháp. Hãy đóng và lưu trữ chuyên đề đã vận hành.');
  }
  if (findings.some(finding => finding.campaignId === campaign.id)) {
    throw new HttpProblem(409, 'CAMPAIGN_HAS_FINDINGS', 'Chưa thể xóa chuyên đề', 'Chuyên đề đã có hồ sơ liên quan nên không được xóa để bảo toàn lịch sử.');
  }
  auditCampaigns.splice(index, 1);
  await persistLocalState();
  return reply.code(204).send();
});

app.post('/api/v1/admin/campaigns/import-draft', async (req, reply) => {
  requireCatalogManager(getCurrentUser(req));
  const data = await req.file();
  if (!data) throw new HttpProblem(422, 'CAMPAIGN_IMPORT_FILE_REQUIRED', 'Thiếu tệp chuyên đề', 'Hãy tải lên một tệp DOCX, PDF hoặc Excel.');
  const buffer = await data.toBuffer();
  try {
    return reply.send(await extractCampaignImportDraft(data.filename, buffer));
  } catch (error) {
    if (error instanceof CampaignDocumentImportError) {
      throw new HttpProblem(422, 'CAMPAIGN_IMPORT_UNREADABLE', 'Không thể bóc tách tệp chuyên đề', error.message);
    }
    throw error;
  }
});

app.post('/api/v1/admin/campaigns/:id/provision-drive', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  const user = getCurrentUser(req);
  requireAdmin(user);
  const index = auditCampaigns.findIndex(item => item.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'CAMPAIGN_NOT_FOUND', 'Không tìm thấy chuyên đề', 'Chuyên đề không tồn tại.');
  if (!appsScriptDriveGateway.isConfigured()) {
    throw new HttpProblem(503, 'DRIVE_NOT_CONFIGURED', 'Google Drive chưa được cấu hình', 'Quản trị viên cần khai báo URL Apps Script và khóa bí mật trước khi tạo kho dữ liệu.');
  }

  const campaign = auditCampaigns[index];
  const aclByEmail = new Map<string, 'READER' | 'WRITER'>();
  const grant = (candidate: UserProfile, access: 'READER' | 'WRITER') => {
    const email = (candidate.googleWorkspaceEmail ?? candidate.email).trim().toLowerCase();
    if (!email) return;
    const current = aclByEmail.get(email);
    if (current !== 'WRITER') aclByEmail.set(email, access);
  };
  for (const member of campaign.members) {
    const candidate = appUsers.find(item => item.id === member.userId && item.isActive);
    if (candidate) grant(candidate, 'WRITER');
  }
  for (const candidate of appUsers.filter(item => item.isActive && item.branchCode && campaign.branchCodes.includes(item.branchCode))) {
    grant(candidate, candidate.roles.includes('BRANCH_INPUT') ? 'WRITER' : 'READER');
  }
  for (const candidate of appUsers.filter(item => item.isActive && item.roles.includes('ADMIN'))) grant(candidate, 'WRITER');

  auditCampaigns[index] = {
    ...campaign,
    driveProvisionStatus: 'PROVISIONING',
    driveLastError: undefined,
    version: campaign.version + 1,
    updatedAt: new Date().toISOString(),
  };
  await persistLocalState();

  try {
    const provisioned = await appsScriptDriveGateway.execute<{ folderId: string; folderUrl: string }>('PROVISION_CAMPAIGN', {
      campaignId: campaign.id,
      campaignCode: campaign.code,
      campaignName: campaign.name,
      decisionNo: campaign.decisionNo,
    });
    if (!provisioned.data.folderId || !provisioned.data.folderUrl) {
      throw new HttpProblem(502, 'DRIVE_FOLDER_RESPONSE_INVALID', 'Không thể tạo kho Google Drive', 'Apps Script không trả về ID thư mục chuyên đề.');
    }
    await appsScriptDriveGateway.execute('SYNC_CAMPAIGN_ACL', {
      campaignId: campaign.id,
      campaignFolderId: provisioned.data.folderId,
      members: [...aclByEmail.entries()].map(([email, access]) => ({ email, access })),
    });
    auditCampaigns[index] = {
      ...auditCampaigns[index],
      driveRootFolderId: provisioned.data.folderId,
      driveRootUrl: provisioned.data.folderUrl,
      driveProvisionStatus: 'READY',
      driveLastError: undefined,
      version: auditCampaigns[index].version + 1,
      updatedAt: new Date().toISOString(),
    };
    await persistLocalState();
    return auditCampaigns[index];
  } catch (error) {
    auditCampaigns[index] = {
      ...auditCampaigns[index],
      driveProvisionStatus: 'FAILED',
      driveLastError: error instanceof Error ? error.message : 'Không thể tạo kho dữ liệu.',
      version: auditCampaigns[index].version + 1,
      updatedAt: new Date().toISOString(),
    };
    await persistLocalState();
    throw error;
  }
});

/**
 * Branches the caller may file a finding against. Anyone allowed to create a hồ sơ needs this —
 * not just admins — otherwise the branch picker on the capture form has nothing to offer.
 */
function getScopedBranchesForUser(user: UserProfile): OrgUnit[] {
  const seesEverything = user.scopes.some(scope => scope.scopeType === 'ALL');
  const scopedBranchCodes = new Set(user.scopes.flatMap(scope => scope.orgUnitCode ? [scope.orgUnitCode] : []));
  const scopedClusters = new Set(user.scopes.flatMap(scope => scope.clusterName ? [scope.clusterName] : []));
  return orgUnits
    .filter(unit => unit.type === 'BRANCH' && unit.isActive)
    .map(unit => ({ ...unit, parentName: orgUnits.find(candidate => candidate.id === unit.parentId)?.name }))
    .filter(unit => seesEverything
      || scopedBranchCodes.has(unit.code)
      || (unit.parentName ? scopedClusters.has(unit.parentName) : false)
      || unit.code === user.branchCode);
}

app.get('/api/v1/org-units/branches', async (req) => getScopedBranchesForUser(getCurrentUser(req)));

// Admin: Org Units
app.get('/api/v1/admin/org-units', async (req) => {
  requireCatalogManager(getCurrentUser(req));
  // Chiếu cả cây một lượt thì dựng chỉ mục trước; để `projectOrgUnit` tự tra sẽ thành hai vòng lồng
  // nhau trên toàn bộ đơn vị và toàn bộ tài khoản.
  const index = buildOrgUnitLookup();
  return orgUnits.map(unit => projectOrgUnit(unit, index));
});

interface OrgUnitLookup {
  unitById: Map<string, OrgUnit>;
  userById: Map<string, UserProfile>;
}

function buildOrgUnitLookup(): OrgUnitLookup {
  return {
    unitById: new Map(orgUnits.map(unit => [unit.id, unit])),
    userById: new Map(appUsers.map(user => [user.id, user])),
  };
}

/** `lookup` chỉ đáng dựng khi chiếu nhiều đơn vị; một đơn vị lẻ thì tra thẳng vẫn rẻ hơn. */
function projectOrgUnit(unit: OrgUnit, lookup?: OrgUnitLookup): OrgUnit {
  const parent = unit.parentId
    ? lookup?.unitById.get(unit.parentId) ?? orgUnits.find(candidate => candidate.id === unit.parentId)
    : undefined;
  const leader = unit.leaderUserId
    ? lookup?.userById.get(unit.leaderUserId) ?? appUsers.find(candidate => candidate.id === unit.leaderUserId)
    : undefined;
  return { ...unit, parentName: parent?.name, leaderName: leader?.fullName ?? unit.leaderName };
}

function assertOrgUnitParent(type: OrgUnit['type'], parentId: string | undefined, ownId?: string): void {
  const expectedParentType = {
    INTERNAL_TEAM: 'HEAD_OFFICE',
    CLUSTER: 'HEAD_OFFICE',
    BRANCH: 'CLUSTER',
    DEPARTMENT: 'BRANCH',
  } as const;
  if (type === 'HEAD_OFFICE') {
    if (parentId) throw new HttpProblem(422, 'ORG_PARENT_INVALID', 'Đơn vị cha không hợp lệ', 'Hội sở không được trực thuộc đơn vị khác.');
    return;
  }
  const parent = orgUnits.find(unit => unit.id === parentId);
  const requiredType = expectedParentType[type];
  if (!parent || parent.id === ownId || parent.type !== requiredType) {
    throw new HttpProblem(422, 'ORG_PARENT_INVALID', 'Đơn vị cha không hợp lệ', `${type} phải trực thuộc ${requiredType}.`);
  }
}

function assertOrgUnitLeader(leaderUserId: string | undefined): void {
  if (leaderUserId && !appUsers.some(user => user.id === leaderUserId && user.isActive)) {
    throw new HttpProblem(422, 'ORG_LEADER_INVALID', 'Người phụ trách không hợp lệ', 'Người phụ trách phải là tài khoản đang hoạt động.');
  }
}

function dependentOrgUnitReferences(unit: OrgUnit): string[] {
  const references: string[] = [];
  if (orgUnits.some(candidate => candidate.parentId === unit.id)) references.push('đơn vị con');
  if (appUsers.some(user => user.orgUnitId === unit.id || user.internalTeamId === unit.id || user.branchCode === unit.code)) references.push('người dùng đang phân công');
  if (findings.some(finding => finding.branchCode === unit.code)) references.push('hồ sơ lịch sử');
  if (auditCampaigns.some(campaign => campaign.branchCodes.includes(unit.code))) references.push('chuyên đề đang tham chiếu');
  return references;
}

app.post('/api/v1/admin/org-units', async (req: FastifyRequest<{ Body: any }>) => {
  requireAdmin(getCurrentUser(req));
  const body = CreateOrgUnitSchema.parse(req.body);
  if (orgUnits.some(unit => unit.code.toLowerCase() === body.code.toLowerCase())) {
    throw new HttpProblem(409, 'ORG_UNIT_CODE_EXISTS', 'Mã đơn vị đã tồn tại', 'Vui lòng sử dụng một mã đơn vị khác.');
  }
  assertOrgUnitParent(body.type, body.parentId);
  assertOrgUnitLeader(body.leaderUserId);
  const newUnit: OrgUnit = {
    id: `org-${crypto.randomUUID()}`,
    code: body.code,
    name: body.name,
    type: body.type,
    parentId: body.parentId,
    leaderUserId: body.leaderUserId,
    isActive: body.isActive,
    metadata: body.metadata,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  orgUnits.push(newUnit);
  await persistLocalState();
  return projectOrgUnit(newUnit);
});

app.post('/api/v1/admin/org-units/imports/commit', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  const body = BulkOrgUnitImportSchema.parse(req.body);
  const batchId = `org-import-${crypto.randomUUID()}`;
  const result: BulkOrgUnitImportResult = { batchId, created: [], failed: [] };
  for (const row of body.rows) {
    try {
      const parentRef = row.unit.parentId;
      const parent = parentRef
        ? orgUnits.find(unit => unit.id === parentRef || unit.code.toLocaleLowerCase('vi-VN') === parentRef.toLocaleLowerCase('vi-VN') || unit.name.toLocaleLowerCase('vi-VN') === parentRef.toLocaleLowerCase('vi-VN'))
        : undefined;
      const payload = { ...row.unit, parentId: parent?.id };
      const created = CreateOrgUnitSchema.parse(payload);
      const duplicate = orgUnits.some(unit => unit.code.toLocaleLowerCase('vi-VN') === created.code.toLocaleLowerCase('vi-VN'));
      if (duplicate) throw new HttpProblem(409, 'ORG_UNIT_CODE_EXISTS', 'Mã đơn vị đã tồn tại', 'Vui lòng sử dụng mã đơn vị khác.');
      if (created.type !== 'HEAD_OFFICE' && !parent) throw new HttpProblem(422, 'ORG_UNIT_PARENT_INVALID', 'Đơn vị cha không hợp lệ', 'Hãy dùng mã hoặc tên đơn vị cha đã có trong hệ thống hoặc ở dòng trước.');
      assertOrgUnitParent(created.type, created.parentId, undefined);
      const now = new Date().toISOString();
      const unit: OrgUnit = { id: `org-${crypto.randomUUID()}`, ...created, createdAt: now, updatedAt: now };
      orgUnits.push(unit);
      result.created.push({ rowNumber: row.rowNumber, unit: projectOrgUnit(unit) });
    } catch (error) {
      const problem = normalizeProblem(error);
      if (problem.status >= 500) throw error;
      result.failed.push({ rowNumber: row.rowNumber, code: problem.code, message: problem.message });
    }
  }
  recordUserSecurityEvent(req, actor, { type: 'ADMIN_ORG_IMPORT_COMMITTED', outcome: 'SUCCESS', subject: batchId, detail: `Nhập đơn vị theo lô: tạo ${result.created.length}, lỗi ${result.failed.length}.` });
  await persistLocalState();
  return reply.code(201).send(result);
});

app.patch('/api/v1/admin/org-units/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  requireAdmin(getCurrentUser(req));
  const body = UpdateOrgUnitSchema.parse(req.body);
  const index = orgUnits.findIndex(unit => unit.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'ORG_UNIT_NOT_FOUND', 'Không tìm thấy đơn vị', 'Đơn vị không tồn tại.');
  const current = orgUnits[index];
  if (current.updatedAt !== body.expectedUpdatedAt) {
    throw new HttpProblem(409, 'ORG_UNIT_VERSION_CONFLICT', 'Đơn vị đã thay đổi', 'Hãy tải lại dữ liệu mới nhất trước khi lưu.');
  }
  const requestedCode = body.code;
  if (requestedCode !== undefined && orgUnits.some(unit => unit.id !== current.id && unit.code.toLocaleLowerCase('vi-VN') === requestedCode.toLocaleLowerCase('vi-VN'))) {
    throw new HttpProblem(409, 'ORG_UNIT_CODE_EXISTS', 'Mã đơn vị đã tồn tại', 'Vui lòng sử dụng một mã đơn vị khác.');
  }
  const nextParentId = body.parentId === null ? undefined : body.parentId ?? current.parentId;
  assertOrgUnitParent(current.type, nextParentId, current.id);
  const nextLeaderUserId = body.leaderUserId === null ? undefined : body.leaderUserId ?? current.leaderUserId;
  assertOrgUnitLeader(nextLeaderUserId);
  if (body.isActive === false) {
    const references = dependentOrgUnitReferences(current);
    if (references.length) throw new HttpProblem(409, 'ORG_UNIT_HAS_DEPENDENCIES', 'Chưa thể ngừng hoạt động đơn vị', `Hãy xử lý ${references.join(', ')} trước khi ngừng hoạt động đơn vị.`);
  }
  const { expectedUpdatedAt: _expectedUpdatedAt, ...changes } = body;
  const updatedUnit: OrgUnit = {
    ...current,
    ...changes,
    parentId: nextParentId,
    leaderUserId: nextLeaderUserId,
    metadata: body.metadata === null ? undefined : body.metadata ?? current.metadata,
    updatedAt: new Date().toISOString(),
  };
  cascadeOrgUnitChange(current, updatedUnit, {
    orgUnits,
    users: appUsers,
    findings,
    campaigns: auditCampaigns,
    acceptedTargets: workspaceAccepted,
    watchTargets: workspaceWatchTargets,
    now: updatedUnit.updatedAt,
  });
  orgUnits[index] = updatedUnit;
  await persistLocalState();
  return projectOrgUnit(orgUnits[index]);
});

app.delete('/api/v1/admin/org-units/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  requireAdmin(getCurrentUser(req));
  const index = orgUnits.findIndex(unit => unit.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'ORG_UNIT_NOT_FOUND', 'Không tìm thấy đơn vị', 'Đơn vị không tồn tại.');
  const current = orgUnits[index];
  if (current.type === 'HEAD_OFFICE') {
    throw new HttpProblem(409, 'ORG_UNIT_ROOT_PROTECTED', 'Không thể xóa Hội sở', 'Hội sở là đơn vị gốc của cơ cấu tổ chức.');
  }
  const references = dependentOrgUnitReferences(current);
  if (references.length) {
    throw new HttpProblem(409, 'ORG_UNIT_HAS_DEPENDENCIES', 'Chưa thể xóa đơn vị', `Hãy xử lý ${references.join(', ')} trước khi xóa đơn vị.`);
  }
  orgUnits.splice(index, 1);
  await persistLocalState();
  return reply.code(204).send();
});

// Admin: Users
type UserAssignmentInput = {
  internalTeamId?: string | null;
  teamRole?: 'MEMBER' | 'LEAD' | null;
  clusterId?: string | null;
  clusterName?: string | null;
  branchCode?: string | null;
  departmentId?: string | null;
  department?: string | null;
};

type UserAssignmentProjection = Pick<UserProfile, 'orgUnitId' | 'internalTeamId' | 'internalTeamName' | 'teamRole' | 'clusterName' | 'branchCode' | 'branchName' | 'department' | 'scopes'>;

function invalidUserAssignment(detail: string, code = 'USER_ASSIGNMENT_INVALID'): never {
  throw new HttpProblem(422, code, 'Phân luồng người dùng không hợp lệ', detail);
}

function resolveUserAssignment(user: Pick<UserProfile, 'id' | 'portal' | 'primaryRole'>, input: UserAssignmentInput): UserAssignmentProjection {
  const internalTeamId = input.internalTeamId || undefined;
  const clusterId = input.clusterId || undefined;
  const clusterName = input.clusterName || undefined;
  const branchCode = input.branchCode || undefined;
  const departmentId = input.departmentId || undefined;
  const departmentName = input.department || undefined;
  const hasBranchAssignment = Boolean(clusterId || clusterName || branchCode || departmentId || departmentName);

  if (user.portal === 'INTERNAL') {
    if (hasBranchAssignment) invalidUserAssignment('Tài khoản nội bộ chỉ được phân vào Nhóm nội bộ.');
    if (!internalTeamId) {
      if (input.teamRole) invalidUserAssignment('Không thể đặt vai trò nhóm khi chưa chọn Nhóm nội bộ.');
      return {
        orgUnitId: undefined,
        internalTeamId: undefined,
        internalTeamName: undefined,
        teamRole: undefined,
        clusterName: undefined,
        branchCode: undefined,
        branchName: undefined,
        department: undefined,
        scopes: ['ADMIN', 'SUPERVISOR'].includes(user.primaryRole) ? [{ scopeType: 'ALL' }] : [],
      };
    }

    const internalTeam = orgUnits.find(unit => unit.id === internalTeamId && unit.type === 'INTERNAL_TEAM' && unit.isActive);
    if (!internalTeam) invalidUserAssignment('Nhóm nội bộ không tồn tại hoặc đã ngừng hoạt động.', 'INTERNAL_TEAM_INVALID');
    const expectedTeamRole = user.primaryRole === 'INTERNAL_APPROVER'
      ? 'LEAD'
      : user.primaryRole === 'INTERNAL_OFFICER' ? 'MEMBER' : input.teamRole ?? undefined;
    if (expectedTeamRole && input.teamRole !== expectedTeamRole) {
      invalidUserAssignment(`Vai trò nhóm của ${user.primaryRole} phải là ${expectedTeamRole}.`);
    }
    if (expectedTeamRole === 'LEAD' && appUsers.some(candidate => (
      candidate.id !== user.id && candidate.isActive && candidate.internalTeamId === internalTeam.id && candidate.teamRole === 'LEAD'
    ))) {
      throw new HttpProblem(409, 'INTERNAL_TEAM_LEAD_EXISTS', 'Nhóm đã có trưởng nhóm', 'Mỗi nhóm chỉ có một Trưởng nhóm kiểm soát đang hoạt động.');
    }
    return {
      orgUnitId: internalTeam.id,
      internalTeamId: internalTeam.id,
      internalTeamName: internalTeam.name,
      teamRole: expectedTeamRole,
      clusterName: undefined,
      branchCode: undefined,
      branchName: undefined,
      department: undefined,
      scopes: [{ scopeType: 'ALL' }],
    };
  }

  if (internalTeamId || input.teamRole) invalidUserAssignment('Tài khoản chi nhánh không được phân vào Nhóm nội bộ.');
  if (!hasBranchAssignment) {
    return {
      orgUnitId: undefined,
      internalTeamId: undefined,
      internalTeamName: undefined,
      teamRole: undefined,
      clusterName: undefined,
      branchCode: undefined,
      branchName: undefined,
      department: undefined,
      scopes: [],
    };
  }

  if (departmentName && !branchCode && !departmentId) {
    invalidUserAssignment('Phòng / PGD phải đi cùng Chi nhánh hoặc departmentId để xác định địa bàn.');
  }

  const sameName = (left: string | undefined, right: string | undefined): boolean => (
    left !== undefined && right !== undefined && left.toLocaleLowerCase('vi-VN') === right.toLocaleLowerCase('vi-VN')
  );
  const requestedCluster = clusterId
    ? orgUnits.find(unit => unit.id === clusterId && unit.type === 'CLUSTER' && unit.isActive)
    : !branchCode && !departmentId && clusterName
      ? orgUnits.find(unit => unit.type === 'CLUSTER' && unit.isActive && sameName(unit.name, clusterName))
      : undefined;
  if ((clusterId || (!branchCode && !departmentId && clusterName)) && !requestedCluster) {
    invalidUserAssignment('Cụm địa bàn không tồn tại hoặc đã ngừng hoạt động.', 'CLUSTER_ASSIGNMENT_INVALID');
  }

  let branch = branchCode
    ? orgUnits.find(unit => unit.code === branchCode && unit.type === 'BRANCH' && unit.isActive)
    : undefined;
  let cluster = requestedCluster;
  if (branch) {
    const branchCluster = orgUnits.find(unit => unit.id === branch!.parentId && unit.type === 'CLUSTER' && unit.isActive);
    if (!branchCluster || (cluster && branchCluster.id !== cluster.id)) {
      invalidUserAssignment('Chi nhánh không thuộc Cụm địa bàn đã chọn.', 'BRANCH_ASSIGNMENT_INVALID');
    }
    cluster = branchCluster;
  }

  const requestedDepartment = departmentId
    ? orgUnits.find(unit => unit.id === departmentId && unit.type === 'DEPARTMENT' && unit.isActive)
    : undefined;
  if (departmentId && !requestedDepartment) {
    invalidUserAssignment('Phòng / PGD không tồn tại hoặc đã ngừng hoạt động.', 'DEPARTMENT_ASSIGNMENT_INVALID');
  }
  if (requestedDepartment) {
    const departmentBranch = orgUnits.find(unit => unit.id === requestedDepartment.parentId && unit.type === 'BRANCH' && unit.isActive);
    const departmentCluster = departmentBranch?.parentId
      ? orgUnits.find(unit => unit.id === departmentBranch.parentId && unit.type === 'CLUSTER' && unit.isActive)
      : undefined;
    if (!departmentBranch || !departmentCluster || (branch && departmentBranch.id !== branch.id) || (cluster && departmentCluster.id !== cluster.id)) {
      invalidUserAssignment('Phòng / PGD không thuộc Chi nhánh và Cụm địa bàn đã chọn.', 'BRANCH_ASSIGNMENT_INVALID');
    }
    branch = departmentBranch;
    cluster = departmentCluster;
  }

  if (!branch && (branchCode || departmentName)) {
    invalidUserAssignment('Chi nhánh không tồn tại hoặc đã ngừng hoạt động.', 'BRANCH_ASSIGNMENT_INVALID');
  }

  const department = departmentId
    ? requestedDepartment
    : departmentName
      ? orgUnits.find(unit => unit.parentId === branch?.id && unit.type === 'DEPARTMENT' && sameName(unit.name, departmentName) && unit.isActive)
      : undefined;
  if (departmentName && (!department || !sameName(department.name, departmentName))) {
    invalidUserAssignment('Phòng / PGD không tồn tại trong Chi nhánh đã chọn.', 'DEPARTMENT_ASSIGNMENT_INVALID');
  }
  if (!cluster && !branch && !department) {
    // This is a valid account-first state only when the caller supplied no routing data. Any
    // non-empty assignment input must resolve to at least a cluster.
    invalidUserAssignment('Không thể xác định Cụm địa bàn từ thông tin phân luồng.', 'CLUSTER_ASSIGNMENT_INVALID');
  }

  if (cluster && !branch && !department) {
    return {
      orgUnitId: cluster.id,
      internalTeamId: undefined,
      internalTeamName: undefined,
      teamRole: undefined,
      clusterName: cluster.name,
      branchCode: undefined,
      branchName: undefined,
      department: undefined,
      scopes: [{ scopeType: 'CLUSTER', orgUnitId: cluster.id, clusterName: cluster.name }],
    };
  }
  if (!branch || !cluster) {
    invalidUserAssignment('Không thể xác định đầy đủ Cụm và Chi nhánh từ thông tin phân luồng.', 'BRANCH_ASSIGNMENT_INVALID');
  }

  return {
    orgUnitId: department?.id ?? branch.id,
    internalTeamId: undefined,
    internalTeamName: undefined,
    teamRole: undefined,
    clusterName: cluster.name,
    branchCode: branch.code,
    branchName: branch.name,
    department: department?.name,
    scopes: [{
      scopeType: department ? branchScopeTypeForRole(user.primaryRole) : 'BRANCH',
      orgUnitId: branch.id,
      orgUnitCode: branch.code,
      clusterName: cluster.name,
      branchName: branch.name,
      ...(department ? { departmentName: department.name } : {}),
    }],
  };
}

function hasUserAssignmentUpdate(input: UserAssignmentInput): boolean {
  return ['internalTeamId', 'teamRole', 'clusterId', 'clusterName', 'branchCode', 'departmentId', 'department']
    .some(key => Object.prototype.hasOwnProperty.call(input, key));
}

function adminUsersResponse(): UserProfile[] {
  // Ba lượt tra cứu cho mỗi người dùng, nhân với toàn bộ cây tổ chức. Với vài trăm tài khoản và
  // vài trăm đơn vị thì đây là hàng trăm nghìn lượt duyệt mảng cho một màn hình danh sách.
  const unitById = new Map(orgUnits.map(unit => [unit.id, unit]));
  const branchByCode = new Map(
    orgUnits.filter(unit => unit.type === 'BRANCH').map(unit => [unit.code, unit]),
  );
  return appUsers.map(user => {
    const team = user.internalTeamId ? unitById.get(user.internalTeamId) : undefined;
    const branch = user.branchCode ? branchByCode.get(user.branchCode) : undefined;
    const parent = branch?.parentId ? unitById.get(branch.parentId) : undefined;
    const cluster = parent?.type === 'CLUSTER' ? parent : undefined;
    return {
      ...user,
      // `team` tra theo id nên phải kiểm lại kiểu; bản cũ lọc kiểu ngay trong `find`.
      internalTeamName: team?.type === 'INTERNAL_TEAM' ? team.name : user.internalTeamName,
      branchName: branch?.name ?? user.branchName,
      clusterName: cluster?.name ?? user.clusterName,
    };
  });
}

/**
 * A bulk import may contain hundreds of findings. Do not fan out one Drive/App Script call per row
 * at once: that can exhaust a remote quota before the batch reaches its state-write boundary.
 */
async function ensureFindingDriveFolders(findingsToProvision: readonly Finding[]): Promise<void> {
  const concurrency = Math.min(8, findingsToProvision.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < findingsToProvision.length) {
      const finding = findingsToProvision[nextIndex];
      nextIndex += 1;
      await ensureFindingDriveFolder(finding);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}

app.get('/api/v1/admin/users', async (req) => {
  requireCatalogManager(getCurrentUser(req));
  return adminUsersResponse();
});

/** One request for the configuration shell; each separate admin GET hydrates the same state again. */
app.get('/api/v1/admin/bootstrap', async (req) => {
  requireCatalogManager(getCurrentUser(req));
  const lookup = buildOrgUnitLookup();
  return {
    users: adminUsersResponse(),
    orgUnits: orgUnits.map(unit => projectOrgUnit(unit, lookup)),
    channels: reportChannels,
  };
});
async function createUserAccount(req: FastifyRequest, body: CreateUserDTO): Promise<CreatedUserResponse> {
  if (appUsers.some(user => user.email.toLowerCase() === body.email.toLowerCase())) {
    throw new HttpProblem(409, 'USER_EMAIL_EXISTS', 'Email đã được sử dụng', 'Đã tồn tại tài khoản với email này.');
  }

  const assignment = resolveUserAssignment({ id: `new-${crypto.randomUUID()}`, portal: body.portal, primaryRole: body.primaryRole }, body);
  const newUser: UserProfile = {
    id: `user-${crypto.randomUUID()}`,
    username: body.username || body.email.split('@')[0],
    email: body.email,
    fullName: body.fullName,
    phone: body.phone,
    portal: body.portal,
    roles: body.roles,
    primaryRole: body.primaryRole,
    googleWorkspaceEmail: body.googleWorkspaceEmail?.trim().toLowerCase(),
    // Every account carries a CoPlus code so the UI can name its role the way the handbook does;
    // fall back to the closest match when the caller did not state one.
    coplusRole: body.coplusRole ?? inferCoPlusRole(body.roles),
    ...assignment,
    isActive: body.isActive,
  };
  const normalizedUsername = newUser.username.toLocaleLowerCase('vi-VN');
  if (credentialDirectory.some(item => item.username === normalizedUsername)) {
    throw new HttpProblem(409, 'USER_NAME_EXISTS', 'Tên đăng nhập đã tồn tại', 'Chọn một tên đăng nhập khác.');
  }
  newUser.username = normalizedUsername;

  // Không có mật khẩu thì tài khoản vô dụng: sinh mật khẩu tạm và trả về đúng một lần.
  const temporaryPassword = body.password ? undefined : generateTemporaryPassword();
  const initialPassword = body.password ?? temporaryPassword!;
  if (process.env.AUTH_MODE === 'supabase') {
    if (!supabaseAuthAdapter) throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_CONFIGURED', 'Supabase Auth chưa sẵn sàng', 'Quản trị viên cần cấu hình Supabase Auth trước khi cấp tài khoản.');
    try {
      const authUser = await supabaseAuthAdapter.createUser({
        email: body.email.toLocaleLowerCase('en-US'),
        password: initialPassword,
        email_confirm: true,
        user_metadata: { full_name: body.fullName, username: normalizedUsername },
      });
      newUser.authUserId = authUser.id;
    } catch (error) {
      throw new HttpProblem(422, 'SUPABASE_USER_CREATE_FAILED', 'Không thể tạo tài khoản Supabase', error instanceof Error ? error.message : 'Supabase Auth từ chối tài khoản.');
    }
  } else {
    credentialDirectory.push({
      userId: newUser.id,
      username: normalizedUsername,
      passwordHash: await hashPassword(initialPassword),
    });
  }

  appUsers.push(newUser);
  recordUserSecurityEvent(req, getCurrentUser(req), {
    type: 'ADMIN_USER_CREATED',
    outcome: 'SUCCESS',
    subject: newUser.username,
    detail: `Cấp tài khoản ${newUser.fullName} với vai trò ${newUser.roles.join(', ')} (${newUser.portal}).`,
  });
  if (newUser.internalTeamId && newUser.teamRole === 'LEAD') {
    const internalTeam = orgUnits.find(unit => unit.id === newUser.internalTeamId);
    if (internalTeam) {
      internalTeam.leaderUserId = newUser.id;
      internalTeam.leaderName = newUser.fullName;
      internalTeam.updatedAt = new Date().toISOString();
    }
  }
  return { user: newUser, temporaryPassword } satisfies CreatedUserResponse;
}

app.post('/api/v1/admin/users', async (req: FastifyRequest<{ Body: unknown }>) => {
  requireAdmin(getCurrentUser(req));
  await requireRecentStepUp(req);
  const response = await createUserAccount(req, CreateUserSchema.parse(req.body));
  await persistLocalState();
  return response;
});

app.post('/api/v1/admin/users/imports/commit', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const body = BulkUserImportSchema.parse(req.body);
  const idempotency = await idempotencyContext<BulkUserImportResult>(req, actor, body);
  if (idempotency.replay) return reply.code(201).send(idempotency.replay);

  const batchId = `user-import-${crypto.randomUUID()}`;
  const result: BulkUserImportResult = { batchId, created: [], failed: [] };
  for (const row of body.rows) {
    try {
      const created = await createUserAccount(req, row.user);
      result.created.push({ rowNumber: row.rowNumber, ...created });
    } catch (error) {
      const problem = normalizeProblem(error);
      if (problem.status >= 500) throw error;
      result.failed.push({ rowNumber: row.rowNumber, code: problem.code, message: problem.message });
    }
  }

  recordUserSecurityEvent(req, actor, {
    type: 'ADMIN_USER_IMPORT_COMMITTED',
    outcome: 'SUCCESS',
    subject: batchId,
    detail: `Nhập theo lô: tạo ${result.created.length} tài khoản, ${result.failed.length} dòng không tạo.`,
  });
  await persistLocalState({
    completeIdempotency: { context: idempotency, response: result, status: 201 },
  });
  return reply.code(201).send(result);
});

app.patch('/api/v1/admin/users/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const body: UpdateUserDTO = UpdateUserSchema.parse(req.body);
  const user = appUsers.find(item => item.id === req.params.id);
  if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  if (user.id === actor.id && body.isActive === false) throw new HttpProblem(409, 'USER_SELF_LOCK', 'Không thể tự khóa tài khoản', 'Hãy cấp quyền cho một quản trị viên khác trước.');
  const changesBranch = body.branchCode !== undefined && (body.branchCode ?? undefined) !== user.branchCode;
  if (body.isActive === false && user.isActive) assertNoOpenApprovalItems(user, 'khóa tài khoản');
  else if (changesBranch) assertNoOpenApprovalItems(user, 'chuyển sang chi nhánh khác');
  if (body.email && appUsers.some(item => item.id !== user.id && item.email.toLocaleLowerCase('en-US') === body.email!.toLocaleLowerCase('en-US'))) {
    throw new HttpProblem(409, 'USER_EMAIL_EXISTS', 'Email đã được sử dụng', 'Đã tồn tại tài khoản với email này.');
  }
  if (body.username && appUsers.some(item => item.id !== user.id && item.username.toLocaleLowerCase('vi-VN') === body.username!.toLocaleLowerCase('vi-VN'))) {
    throw new HttpProblem(409, 'USER_NAME_EXISTS', 'Tên đăng nhập đã tồn tại', 'Chọn một tên đăng nhập khác.');
  }
  const previousTeamId = user.internalTeamId;
  const assignmentInput: UserAssignmentInput = hasUserAssignmentUpdate(body)
    ? body
    : {
        internalTeamId: user.internalTeamId,
        teamRole: user.teamRole,
        clusterId: user.branchCode
          ? orgUnits.find(unit => unit.type === 'BRANCH' && unit.code === user.branchCode)?.parentId
          : undefined,
        clusterName: user.branchCode ? undefined : user.clusterName,
        branchCode: user.branchCode,
        department: user.department,
      };
  const assignment = resolveUserAssignment(user, assignmentInput);
  if (process.env.AUTH_MODE === 'supabase' && supabaseAuthAdapter && user.authUserId) {
    await supabaseAuthAdapter.updateUser(user.authUserId, {
      ...(body.email ? { email: body.email.toLocaleLowerCase('en-US'), email_confirm: true } : {}),
      ...(body.fullName !== undefined ? { user_metadata: { full_name: body.fullName } } : {}),
      ...(body.isActive !== undefined ? { ban_duration: body.isActive ? 'none' : '876000h' } : {}),
    });
  }
  if (body.email) user.email = body.email.toLocaleLowerCase('en-US');
  if (body.username) user.username = body.username.toLocaleLowerCase('vi-VN');
  if (body.fullName !== undefined) user.fullName = body.fullName;
  if (body.phone !== undefined) user.phone = body.phone;
  if (body.googleWorkspaceEmail !== undefined) {
    user.googleWorkspaceEmail = body.googleWorkspaceEmail ? body.googleWorkspaceEmail.toLocaleLowerCase('en-US') : undefined;
  }
  Object.assign(user, assignment);
  if (body.isActive !== undefined) user.isActive = body.isActive;
  if (previousTeamId && (previousTeamId !== user.internalTeamId || user.teamRole !== 'LEAD')) {
    const previousTeam = orgUnits.find(unit => unit.id === previousTeamId);
    if (previousTeam?.leaderUserId === user.id) {
      previousTeam.leaderUserId = undefined;
      previousTeam.leaderName = undefined;
      previousTeam.updatedAt = new Date().toISOString();
    }
  }
  if (user.internalTeamId && user.teamRole === 'LEAD') {
    const nextTeam = orgUnits.find(unit => unit.id === user.internalTeamId);
    if (nextTeam) {
      nextTeam.leaderUserId = user.id;
      nextTeam.leaderName = user.fullName;
      nextTeam.updatedAt = new Date().toISOString();
    }
  }
  if (body.isActive === false) {
    const revokedSessions = await sessionBackend.revokeAllForUser(user.id);
    recordUserSecurityEvent(req, actor, { type: 'ADMIN_USER_DISABLED', outcome: 'SUCCESS', subject: user.username, detail: `Khóa tài khoản ${user.fullName}; thu hồi ${revokedSessions} phiên.` });
  } else {
    recordUserSecurityEvent(req, actor, { type: 'ADMIN_USER_UPDATED', outcome: 'SUCCESS', subject: user.username, detail: `Cập nhật hồ sơ tài khoản ${user.fullName}.` });
  }
  await persistLocalState();
  return { user };
});

app.delete('/api/v1/admin/users/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const index = appUsers.findIndex(item => item.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  const user = appUsers[index];
  if (user.id === actor.id) throw new HttpProblem(409, 'USER_SELF_DELETE', 'Không thể tự xóa tài khoản', 'Hãy cấp quyền cho một quản trị viên khác trước.');
  assertNoOpenApprovalItems(user, 'xóa tài khoản');
  if (process.env.AUTH_MODE === 'supabase' && supabaseAuthAdapter && user.authUserId) await supabaseAuthAdapter.deleteUser(user.authUserId, { shouldSoftDelete: true });
  appUsers.splice(index, 1);
  credentialDirectory = credentialDirectory.filter(entry => entry.userId !== user.id);
  authenticatorCredentials = authenticatorCredentials.filter(entry => entry.userId !== user.id);
  await sessionBackend.revokeAllForUser(user.id);
  recordUserSecurityEvent(req, actor, { type: 'ADMIN_USER_DELETED', outcome: 'SUCCESS', subject: user.username, detail: `Xóa tài khoản ${user.fullName}.` });
  await persistLocalState();
  return reply.code(204).send();
});

/**
 * Người đang giữ hồ sơ ở bước duyệt không được khóa, xóa hay chuyển chi nhánh: hồ sơ ghim vào họ sẽ
 * đứng yên vì không ai khác duyệt được. Kiểm tra trên toàn bộ hồ sơ, không theo phạm vi của quản trị viên.
 */
function assertNoOpenApprovalItems(user: UserProfile, action: string): void {
  const held = approvalStagesHeldBy(findings, user.id);
  if (!held.length) return;
  throw new HttpProblem(
    409,
    'USER_HAS_OPEN_ITEMS',
    'Tài khoản còn hồ sơ đang giữ',
    `${user.fullName} còn ${held.length} hồ sơ đang giữ ở bước duyệt. Hãy bàn giao hồ sơ trước khi ${action}.`,
  );
}

const HANDOVER_INELIGIBLE_MESSAGE = 'Người nhận không đủ điều kiện: thiếu vai trò, ngoài phạm vi, hoặc đã giữ một bước khác của hồ sơ này.';
const handoverStageLabels = {
  BRANCH_CONTROLLER: 'Kiểm soát chi nhánh',
  BRANCH_LEADER: 'Lãnh đạo chi nhánh',
  INTERNAL_APPROVER: 'Phê duyệt HT',
} as const;

function requireHandoverUser(id: string, label: string): UserProfile {
  const found = appUsers.find(candidate => candidate.id === id);
  if (!found) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', `${label} không tồn tại.`);
  return found;
}

/** Hồ sơ người dùng đang giữ, giới hạn trong phạm vi của người xem; có người nhận thì đánh dấu hồ sơ nào chuyển được. */
function openItemsOf(user: UserProfile, viewer: UserProfile, recipient?: UserProfile): UserOpenItems {
  const held = approvalStagesHeldBy(findings, user.id);
  const visible = held.filter(entry => hasFindingAccess(viewer, entry.finding));
  const eligibleCounts = new Map<string, number>();
  const items: OpenApprovalItem[] = [];
  for (const { finding, stage, isCurrentStage } of visible) {
    const eligible = eligibleRecipientsForStage(finding, stage, user.id, finding.approvalRoute, appUsers);
    for (const candidate of eligible) eligibleCounts.set(candidate.id, (eligibleCounts.get(candidate.id) ?? 0) + 1);
    const transferable = recipient ? eligible.some(candidate => candidate.id === recipient.id) : undefined;
    items.push({
      findingId: finding.id,
      cif: finding.cif,
      customerName: finding.customerName,
      errorCode: finding.errorCode,
      branchCode: finding.branchCode,
      branchName: finding.branchName,
      workflowStatus: finding.workflowStatus,
      deadlineDate: finding.deadlineDate,
      version: finding.version,
      stage,
      isCurrentStage,
      ...(recipient ? { transferable, blockedReason: transferable ? undefined : HANDOVER_INELIGIBLE_MESSAGE } : {}),
    });
  }
  items.sort((left, right) => left.deadlineDate.localeCompare(right.deadlineDate) || left.cif.localeCompare(right.cif));
  const recipientOptions: HandoverRecipientOption[] = appUsers
    .filter(candidate => eligibleCounts.has(candidate.id))
    .map(candidate => ({
      id: candidate.id,
      fullName: candidate.fullName,
      department: candidate.department,
      eligibleCount: eligibleCounts.get(candidate.id)!,
    }))
    .sort((left, right) => right.eligibleCount - left.eligibleCount || left.fullName.localeCompare(right.fullName, 'vi'));
  return {
    userId: user.id,
    fullName: user.fullName,
    items: items.slice(0, HANDOVER_MAX_ITEMS),
    total: held.length,
    hiddenOutOfScope: held.length - visible.length,
    recipientOptions,
    acceptedTargets: workspaceAccepted.filter(target => target.userId === user.id).length,
    watchTargets: workspaceWatchTargets.filter(target => target.userId === user.id).length,
  };
}

app.get('/api/v1/admin/users/:id/open-items', async (req: FastifyRequest<{ Params: { id: string }; Querystring: { toUserId?: string } }>): Promise<UserOpenItems> => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  const user = requireHandoverUser(req.params.id, 'Tài khoản');
  const toUserId = typeof req.query?.toUserId === 'string' && req.query.toUserId ? req.query.toUserId : undefined;
  return openItemsOf(user, actor, toUserId ? requireHandoverUser(toUserId, 'Người nhận') : undefined);
});

/**
 * Bàn giao hàng loạt các bước duyệt đang giữ sang một người, dùng chính cơ chế giao lại của tuyến
 * duyệt. Cả lô ghi trong một lần lưu; hồ sơ đã đổi sau khi xem trước hoặc người nhận không đủ điều
 * kiện được bỏ qua và báo riêng, không làm hỏng cả lô. Chạy lại cùng yêu cầu là vô hại vì hồ sơ đã
 * chuyển không còn thuộc người cũ.
 */
app.post('/api/v1/admin/handovers', async (req: FastifyRequest<{ Body: unknown }>): Promise<HandoverResult> => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const dto = ExecuteHandoverSchema.parse(req.body);
  const from = requireHandoverUser(dto.fromUserId, 'Người bàn giao');
  const to = requireHandoverUser(dto.toUserId, 'Người nhận');
  if (from.id === to.id) {
    throw new HttpProblem(422, 'HANDOVER_SAME_USER', 'Người nhận trùng người bàn giao', 'Hãy chọn một người nhận khác.');
  }
  if (!to.isActive) {
    throw new HttpProblem(422, 'HANDOVER_RECIPIENT_INELIGIBLE', 'Người nhận không phù hợp', 'Người nhận phải là tài khoản đang hoạt động.');
  }

  const now = new Date().toISOString();
  const skipped: HandoverSkippedItem[] = [];
  const assignmentWrites: ApprovalAssignmentHistoryWrite[] = [];
  let moved = 0;
  for (const item of dto.items) {
    const skip = (code: HandoverSkippedItem['code'], message: string) => skipped.push({ findingId: item.findingId, stage: item.stage, code, message });
    const finding = findings.find(candidate => candidate.id === item.findingId);
    if (!finding || !hasFindingAccess(actor, finding)) {
      skip('FINDING_NOT_FOUND', 'Hồ sơ không tồn tại hoặc nằm ngoài phạm vi của bạn.');
      continue;
    }
    const route = finding.approvalRoute;
    const stillHeld = Boolean(route) && approvalStagesHeldBy([finding], from.id).some(entry => entry.stage === item.stage);
    if (!route || !stillHeld || finding.version !== item.expectedVersion) {
      skip('HANDOVER_ITEM_CHANGED', 'Hồ sơ đã thay đổi sau khi xem trước; hãy tải lại danh sách.');
      continue;
    }
    const eligible = eligibleRecipientsForStage(finding, item.stage, from.id, route, appUsers);
    if (!eligible.some(candidate => candidate.id === to.id)) {
      skip('HANDOVER_RECIPIENT_INELIGIBLE', HANDOVER_INELIGIBLE_MESSAGE);
      continue;
    }
    finding.approvalRoute = reassignApprovalStage(route, item.stage, to.id, {
      actorUserId: actor.id,
      reason: `Bàn giao: ${dto.reason}`,
      assignedAt: now,
    });
    finding.version += 1;
    finding.updatedAt = now;
    const assignment = finding.approvalRoute.assignmentHistory?.at(-1);
    if (!assignment) throw new Error('APPROVAL_ASSIGNMENT_HISTORY_MISSING');
    const eventId = `evt-${crypto.randomUUID()}`;
    recordWorkflowEvent({
      id: eventId,
      findingId: finding.id,
      command: 'HANDOVER_APPROVAL',
      fromStatus: finding.workflowStatus,
      toStatus: finding.workflowStatus,
      actorUserId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.primaryRole,
      notes: `Bàn giao bước ${handoverStageLabels[item.stage]} từ ${from.fullName} sang ${to.fullName}: ${dto.reason}`,
      createdAt: now,
    });
    assignmentWrites.push({ eventId, findingId: finding.id, assignment });
    moved += 1;
  }

  if (moved > 0) {
    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_HANDOVER_EXECUTED',
      outcome: 'SUCCESS',
      subject: from.username,
      detail: `Bàn giao ${moved} bước duyệt từ ${from.fullName} sang ${to.fullName}; bỏ qua ${skipped.length}.`,
    });
    await persistLocalState({ approvalAssignmentHistory: assignmentWrites });
  }
  return { moved, skipped, remaining: approvalStagesHeldBy(findings, from.id).length };
});

/** Chính sách bảo mật chung: quyết định ai phải nhập mã Google Authenticator khi đăng nhập. */
function securitySettingsResponse(): SecuritySettingsResponse {
  const configured = new Set(authenticatorCredentials.filter(isAuthenticatorConfirmed).map(item => item.userId));
  const covered = appUsers.filter(user => user.isActive && mfaPolicyCovers(securitySettings.mfaPolicy, user.portal));
  return {
    settings: securitySettings,
    coveredUserCount: covered.length,
    pendingEnrolment: covered
      .filter(user => !configured.has(user.id))
      .map(user => ({ id: user.id, fullName: user.fullName, email: user.email, portal: user.portal })),
    enrolment: appUsers
      .filter(user => user.isActive)
      .map(user => ({
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        portal: user.portal,
        configured: configured.has(user.id),
        covered: mfaPolicyCovers(securitySettings.mfaPolicy, user.portal),
      }))
      .sort((a, b) => Number(b.covered) - Number(a.covered) || Number(a.configured) - Number(b.configured) || a.fullName.localeCompare(b.fullName, 'vi')),
  };
}

app.get('/api/v1/admin/security-settings', async (req) => {
  requireAdmin(getCurrentUser(req));
  return securitySettingsResponse();
});

app.put('/api/v1/admin/security-settings', async (req: FastifyRequest<{ Body: unknown }>) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const body = SecuritySettingsSchema.parse(req.body);
  const previous = securitySettings.mfaPolicy;
  const configured = new Set(authenticatorCredentials.filter(isAuthenticatorConfirmed).map(item => item.userId));
  const pendingEnrolment = appUsers.filter(user => user.isActive && mfaPolicyCovers(body.mfaPolicy, user.portal) && !configured.has(user.id));
  if (pendingEnrolment.length > 0) {
    throw new HttpProblem(409, 'MFA_ENROLMENT_INCOMPLETE', 'Chưa hoàn tất ghi danh Authenticator', `Không thể áp chính sách khi còn ${pendingEnrolment.length} tài khoản chưa xác nhận Google Authenticator.`);
  }
  securitySettings = {
    mfaPolicy: body.mfaPolicy,
    updatedAt: new Date().toISOString(),
    updatedByUserId: actor.id,
    updatedByName: actor.fullName,
  };
  applyAuthenticatorProjection();
  recordUserSecurityEvent(req, actor, {
    type: 'ADMIN_MFA_POLICY_CHANGED',
    outcome: 'SUCCESS',
    subject: actor.username,
    detail: `Đổi chính sách Google Authenticator: ${mfaPolicyLabels[previous]} → ${mfaPolicyLabels[body.mfaPolicy]}.`,
  });
  await persistLocalState();
  return securitySettingsResponse();
});

/**
 * Cấp hoặc thu hồi mã thiết lập Google Authenticator cho một tài khoản.
 * Việc *bắt buộc* nhập mã do chính sách chung quyết định; endpoint này chỉ lo phần ghi danh,
 * vì mỗi người cần một secret riêng để quét QR. Secret chỉ trả về đúng một lần và phải được
 * xác nhận bằng một mã TOTP trước khi có hiệu lực.
 */
app.put('/api/v1/admin/users/:id/authenticator', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const body = UpdateAuthenticatorSchema.parse(req.body);
  const user = appUsers.find(item => item.id === req.params.id);
  if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  // Revoking the secret of an account the policy still covers would lock that person out at the
  // next login with no way back in, so refuse instead of creating the dead end.
  if (!body.enabled && mfaPolicyCovers(securitySettings.mfaPolicy, user.portal)) {
    throw new HttpProblem(409, 'MFA_REQUIRED_BY_POLICY', 'Chính sách đang bắt buộc Authenticator', `Không thể thu hồi mã của ${user.fullName} khi chính sách hệ thống là "${mfaPolicyLabels[securitySettings.mfaPolicy]}". Hãy đổi chính sách trước.`);
  }

  let setup: UpdateAuthenticatorResponse['setup'];
  const existing = authenticatorCredentials.find(item => item.userId === user.id);
  if (body.enabled) {
    if (!existing) {
      const secret = generateTotpSecret();
      authenticatorCredentials.push({
        userId: user.id,
        encryptedSecret: encryptTotpSecret(secret, authenticatorEncryptionKey()),
        issuedAt: new Date().toISOString(),
      });
      usedTotpCounters = usedTotpCounters.filter(record => record.userId !== user.id);
      setup = { secret, otpauthUri: buildOtpAuthUri(secret, user.email) };
    }
  } else {
    authenticatorCredentials = authenticatorCredentials.filter(item => item.userId !== user.id);
    usedTotpCounters = usedTotpCounters.filter(record => record.userId !== user.id);
    recoveryCodeSets = recoveryCodeSets.filter(record => record.userId !== user.id);
    user.authenticatorConfigured = false;
    const revokedSessions = await sessionBackend.revokeAllForUser(user.id);
    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_AUTHENTICATOR_TOGGLED',
      outcome: 'SUCCESS',
      subject: user.username,
      detail: `Thu hồi mã Google Authenticator của ${user.fullName}; thu hồi ${revokedSessions} phiên.`,
    });
    await persistLocalState();
    return { user } satisfies UpdateAuthenticatorResponse;
  }

  recordUserSecurityEvent(req, actor, {
    type: 'ADMIN_AUTHENTICATOR_TOGGLED',
    outcome: 'SUCCESS',
    subject: user.username,
    detail: setup
      ? `Cấp mã thiết lập Google Authenticator cho ${user.fullName}; đang chờ xác nhận mã TOTP.`
      : `Giữ nguyên cấu hình Google Authenticator hiện có của ${user.fullName}.`,
  });
  applyAuthenticatorProjection();
  await persistLocalState();
  return { user, ...(setup ? { setup } : {}) } satisfies UpdateAuthenticatorResponse;
});

/** Xác nhận thiết bị vừa quét secret trước khi credential có thể được dùng khi đăng nhập. */
app.post('/api/v1/admin/users/:id/authenticator/confirm', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const body = ConfirmAuthenticatorEnrollmentSchema.parse(req.body);
  const user = appUsers.find(item => item.id === req.params.id);
  if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  const credential = authenticatorCredentials.find(item => item.userId === user.id);
  if (!credential) throw new HttpProblem(409, 'MFA_ENROLMENT_NOT_STARTED', 'Chưa cấp mã Authenticator', 'Hãy cấp mã Google Authenticator trước khi xác nhận.');
  if (isAuthenticatorConfirmed(credential)) throw new HttpProblem(409, 'MFA_ALREADY_CONFIGURED', 'Authenticator đã được xác nhận', 'Tài khoản này đã hoàn tất ghi danh Google Authenticator.');

  let valid = false;
  try {
    valid = verifyTotpCode(decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey()), body.code, Date.now());
  } catch {
    throw new HttpProblem(503, 'MFA_CREDENTIAL_INVALID', 'Authenticator chưa sẵn sàng', 'Không thể đọc cấu hình Google Authenticator của tài khoản.');
  }
  if (!valid) throw new HttpProblem(401, 'MFA_INVALID_CODE', 'Mã Authenticator không hợp lệ', 'Nhập lại mã 6 chữ số đang hiển thị trong Google Authenticator.');

  credential.confirmedAt = new Date().toISOString();
  applyAuthenticatorProjection();
  const confirmedUser = appUsers.find(item => item.id === user.id)!;
  recordUserSecurityEvent(req, actor, {
    type: 'ADMIN_AUTHENTICATOR_ENROLLED',
    outcome: 'SUCCESS',
    subject: user.username,
    detail: `Xác nhận thiết bị Google Authenticator cho ${user.fullName}.`,
  });
  await persistLocalState();
  return { user: confirmedUser } satisfies ConfirmAuthenticatorEnrollmentResponse;
});

/** Replaces the one-time recovery codes for a confirmed Authenticator credential. */
app.post('/api/v1/admin/users/:id/authenticator/recovery-codes', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const user = appUsers.find(item => item.id === req.params.id);
  if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  if (!authenticatorCredentials.some(item => item.userId === user.id && isAuthenticatorConfirmed(item))) {
    throw new HttpProblem(409, 'MFA_ENROLMENT_INCOMPLETE', 'Chưa hoàn tất Authenticator', 'Chỉ tạo mã dự phòng sau khi thiết bị Google Authenticator đã được xác nhận.');
  }
  const codes = Array.from({ length: 10 }, formatRecoveryCode);
  recoveryCodeSets = [
    ...recoveryCodeSets.filter(item => item.userId !== user.id),
    { userId: user.id, codeHashes: await Promise.all(codes.map(code => hashPassword(normalizeRecoveryCode(code)))), issuedAt: new Date().toISOString() },
  ];
  recordUserSecurityEvent(req, actor, {
    type: 'ADMIN_AUTHENTICATOR_RECOVERY_CODES_ISSUED',
    outcome: 'SUCCESS',
    subject: user.username,
    detail: `Cấp lại 10 mã dự phòng Google Authenticator cho ${user.fullName}.`,
  });
  await persistLocalState();
  return { codes };
});

/** Đặt lại mật khẩu cho một tài khoản. Trả mật khẩu tạm khi quản trị viên không tự đặt. */
app.post('/api/v1/admin/users/:id/password', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  requireAdmin(getCurrentUser(req));
  await requireRecentStepUp(req);
  const body = ResetUserPasswordSchema.parse(req.body ?? {});
  const user = appUsers.find(item => item.id === req.params.id);
  if (!user) {
    throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  }
  const temporaryPassword = body.password ? undefined : generateTemporaryPassword();
  const nextPassword = body.password ?? temporaryPassword!;
  if (process.env.AUTH_MODE === 'supabase') {
    if (!supabaseAuthAdapter || !user.authUserId) throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_LINKED', 'Tài khoản chưa liên kết Supabase', 'Hãy đồng bộ tài khoản Auth trước khi đặt lại mật khẩu.');
    await supabaseAuthAdapter.updateUser(user.authUserId, { password: nextPassword });
  } else {
    const passwordHash = await hashPassword(nextPassword);
    const existing = credentialDirectory.find(item => item.userId === user.id);
    if (existing) existing.passwordHash = passwordHash;
    else credentialDirectory.push({ userId: user.id, username: user.username.toLocaleLowerCase('vi-VN'), passwordHash });
  }

  // Đổi mật khẩu phải đá mọi phiên đang mở, nếu không người bị thu hồi vẫn dùng tiếp được.
  const revokedSessions = await sessionBackend.revokeAllForUser(user.id);
  await clearLoginFailures(user.username.toLocaleLowerCase('vi-VN'));
  recordUserSecurityEvent(req, getCurrentUser(req), {
    type: 'ADMIN_USER_PASSWORD_RESET',
    outcome: 'SUCCESS',
    subject: user.username,
    detail: `Đặt lại mật khẩu cho ${user.fullName}; thu hồi ${revokedSessions} phiên đang mở.`,
  });
  await persistLocalState();
  return { user, temporaryPassword } satisfies CreatedUserResponse;
});

/** Gửi email đặt lại mật khẩu qua Supabase Auth cho đúng email của tài khoản. */
app.post('/api/v1/admin/users/:id/password-reset-email', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  await requireRecentStepUp(req);
  const user = appUsers.find(item => item.id === req.params.id);
  if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
  if (process.env.AUTH_MODE !== 'supabase' || !supabaseAuthAdapter) {
    throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_CONFIGURED', 'Supabase Auth chưa sẵn sàng', 'Chỉ có thể gửi email reset khi Supabase Auth đã được cấu hình.');
  }
  const baseUrl = process.env.APP_BASE_URL?.trim() || `${req.protocol}://${req.headers.host ?? 'localhost'}`;
  await supabaseAuthAdapter.sendPasswordReset(user.email.toLocaleLowerCase('en-US'), `${baseUrl}/reset-password`);
  recordUserSecurityEvent(req, actor, {
    type: 'ADMIN_USER_PASSWORD_RESET_EMAIL_SENT',
    outcome: 'SUCCESS',
    subject: user.username,
    detail: `Gửi email đặt lại mật khẩu tới ${user.email}.`,
  });
  return reply.code(204).send();
});

// Admin: Channels
app.get('/api/v1/admin/channels', async (req) => {
  requireCatalogManager(getCurrentUser(req));
  return reportChannels;
});
app.get('/api/v1/channels/active', async () => reportChannels.filter(c => c.isActive));
app.post('/api/v1/admin/channels', async (req: FastifyRequest<{ Body: any }>) => {
  const user = getCurrentUser(req);
  requireCatalogManager(user);
  const id = `chan-${crypto.randomUUID()}`;
  // Untrusted request body: defaults are applied to a plain record, then zod validates the result.
  const payload = (req.body ?? {}) as Record<string, unknown>;
  const body = CreateReportChannelSchema.parse({
    ...payload,
    description: payload.description ?? '',
    category: payload.category ?? 'REGULAR_AUDIT',
    icon: payload.icon ?? 'FileSpreadsheet',
    badgeColor: payload.badgeColor ?? 'teal',
    inputMethods: payload.inputMethods ?? ['EXCEL_IMPORT', 'WEB_FORM'],
    issuingDepartment: payload.issuingDepartment ?? 'Ban Kiểm toán Nội bộ',
    isActive: payload.isActive ?? true,
    schemaConfig: payload.schemaConfig ?? defaultSchemaConfig(typeof payload.code === 'string' ? payload.code : undefined),
    workflowConfig: payload.workflowConfig ?? defaultWorkflowConfig(id),
    slaConfig: payload.slaConfig ?? defaultSlaConfig(),
    integrationConfig: payload.integrationConfig ?? defaultIntegrationConfig(),
  });
  if (reportChannels.some(channel => channel.code.toUpperCase() === body.code.toUpperCase())) {
    throw new HttpProblem(409, 'REPORT_TYPE_CODE_EXISTS', 'Mã loại báo cáo đã tồn tại', 'Hãy chọn mã loại báo cáo khác.');
  }
  const now = new Date().toISOString();
  const currentVersionId = `${id}-v1`;
  const newChan: ReportChannel = {
    ...body,
    id,
    code: body.code.toUpperCase(),
    configVersion: 1,
    currentVersionId,
    workflowConfig: { ...body.workflowConfig, id: `${currentVersionId}-workflow`, channelId: id },
    createdAt: now,
    updatedAt: now,
  };
  reportChannels.push(newChan);
  reportChannelVersions.push({
    id: currentVersionId,
    channelId: id,
    versionNumber: 1,
    snapshot: structuredClone(newChan),
    createdByUserId: user.id,
    createdAt: now,
  });
  await persistLocalState();
  return newChan;
});

app.patch('/api/v1/admin/channels/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>) => {
  const user = getCurrentUser(req);
  requireCatalogManager(user);
  const index = reportChannels.findIndex(channel => channel.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
  const body = UpdateReportChannelSchema.parse(req.body);
  if (body.code && reportChannels.some(channel => channel.id !== req.params.id && channel.code.toUpperCase() === body.code!.toUpperCase())) {
    throw new HttpProblem(409, 'REPORT_TYPE_CODE_EXISTS', 'Mã loại báo cáo đã tồn tại', 'Hãy chọn mã loại báo cáo khác.');
  }
  const current = reportChannels[index];
  const configVersion = current.configVersion + 1;
  const currentVersionId = `${current.id}-v${configVersion}`;
  const updated = normalizedReportChannel({
    ...current,
    ...body,
    code: (body.code ?? current.code).toUpperCase(),
    configVersion,
    currentVersionId,
    workflowConfig: body.workflowConfig
      ? { ...body.workflowConfig, id: `${currentVersionId}-workflow`, channelId: current.id }
      : { ...current.workflowConfig!, id: `${currentVersionId}-workflow`, channelId: current.id },
    updatedAt: new Date().toISOString(),
  });
  reportChannels[index] = updated;
  reportChannelVersions.push({
    id: currentVersionId,
    channelId: current.id,
    versionNumber: configVersion,
    snapshot: structuredClone(updated),
    createdByUserId: user.id,
    createdAt: updated.updatedAt,
  });
  await persistLocalState();
  return updated;
});

app.get('/api/v1/admin/channels/:id/versions', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  requireCatalogManager(getCurrentUser(req));
  if (!reportChannels.some(channel => channel.id === req.params.id)) {
    throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
  }
  return reportChannelVersions
    .filter(version => version.channelId === req.params.id)
    .sort((left, right) => right.versionNumber - left.versionNumber);
});

app.get('/api/v1/admin/channels/:id/integration-readiness', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  requireCatalogManager(getCurrentUser(req));
  const channel = reportChannels.find(item => item.id === req.params.id);
  if (!channel) throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
  const googleStatus = channel.integrationConfig?.googleSheets.enabled
    ? await googleDriveService.getReportSpreadsheetStatus()
    : { ready: true, message: 'Đang tắt.' };
  const smtpReady = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD && process.env.EMAIL_FROM);
  return {
    googleSheets: {
      configured: googleStatus.ready,
      message: googleStatus.message,
    },
    email: {
      configured: !channel.integrationConfig?.email.enabled || smtpReady,
      message: channel.integrationConfig?.email.enabled && !smtpReady
        ? 'Thiếu SMTP_HOST, SMTP_USER, SMTP_PASSWORD hoặc EMAIL_FROM trên máy chủ.'
        : channel.integrationConfig?.email.enabled ? 'Máy chủ đã có cấu hình SMTP.' : 'Đang tắt.',
    },
  };
});

app.post('/api/v1/admin/report-spreadsheets', async (req: FastifyRequest<{ Body: unknown }>) => {
  requireCatalogManager(getCurrentUser(req));
  const body = CreateReportSpreadsheetSchema.parse(req.body);
  return googleDriveService.createReportSpreadsheet(body);
});

app.delete('/api/v1/admin/channels/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  requireCatalogManager(getCurrentUser(req));
  const index = reportChannels.findIndex(channel => channel.id === req.params.id);
  if (index < 0) throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
  if (findings.some(finding => finding.channelId === req.params.id)) {
    throw new HttpProblem(409, 'REPORT_TYPE_IN_USE', 'Không thể xóa loại báo cáo đang có dữ liệu', 'Hãy chuyển loại báo cáo sang trạng thái tạm ngừng để giữ nguyên lịch sử hồ sơ.');
  }
  reportChannels.splice(index, 1);
  reportChannelVersions = reportChannelVersions.filter(version => version.channelId !== req.params.id);
  await persistLocalState();
  return reply.code(204).send();
});

// Admin: authoritative workflow audit trail from the in-memory projection. In Postgres mode the
// projection is loaded from and appended to workflow_event_ledger, which is immutable at the DB layer;
// local-json/memory remain development-only fallbacks.
function getAuditLogEntries(): AuditLogEntry[] {
  // Tra cứu qua Map dựng một lượt. Bản cũ gọi `findings.find()` cho từng workflow event, tức tích
  // của hai bảng cùng tăng theo thời gian sử dụng: 2.000 sự kiện trên 1.000 hồ sơ là hai triệu lượt
  // duyệt mảng cho mỗi lần mở màn hình Nhật ký, và nó chạy trên đúng lambda đang phục vụ request.
  const findingById = new Map(findings.map(finding => [finding.id, finding]));
  return workflowEvents
    .map<AuditLogEntry>((event) => {
      const finding = findingById.get(event.findingId);
      return {
        id: event.id,
        timestamp: event.createdAt,
        eventType: event.command,
        actorName: event.actorName,
        actorRole: event.actorRole,
        targetEntity: finding ? `CIF ${finding.cif} (${finding.errorCode})` : `Hồ sơ ${event.findingId}`,
        details: event.rejectionReason || event.notes || `${event.fromStatus} → ${event.toStatus}`,
        findingId: event.findingId,
        cif: finding?.cif ?? '',
        errorCode: finding?.errorCode ?? '',
        branchCode: finding?.branchCode ?? '',
      };
    })
    // Nhật ký an ninh trộn chung vào đúng luồng này thay vì đứng ở endpoint riêng: quản trị viên
    // điều tra một sự việc cần thấy "ai đăng nhập, ai xuất dữ liệu" nằm cùng dòng thời gian với
    // "hồ sơ đi qua bước nào", và màn hình Nhật ký xử lý sẵn có hiển thị được ngay.
    .concat(securityEvents.map<AuditLogEntry>(event => ({
      id: event.id,
      timestamp: event.occurredAt,
      eventType: event.type,
      actorName: event.actorName ?? event.subject ?? 'Không xác định',
      actorRole: event.actorRole ?? '',
      targetEntity: event.subject ?? 'Hệ thống',
      details: event.ipAddress ? `${event.detail} (IP ${event.ipAddress})` : event.detail,
      findingId: '',
      cif: '',
      errorCode: '',
      branchCode: '',
    })))
    .sort((left, right) => right.timestamp.localeCompare(left.timestamp));
}

function filterAuditLogEntries(entries: AuditLogEntry[], query?: string): AuditLogEntry[] {
  const keyword = query?.trim().toLocaleLowerCase('vi');
  if (!keyword) return entries;
  return entries.filter(entry => [
    entry.eventType,
    entry.actorName,
    entry.actorRole,
    entry.targetEntity,
    entry.details,
    entry.cif,
    entry.errorCode,
    entry.branchCode,
  ].some(value => value.toLocaleLowerCase('vi').includes(keyword)));
}

function paginateAuditLogEntries(page: number, limit: number, query?: string): AuditLogPage {
  const filtered = filterAuditLogEntries(getAuditLogEntries(), query);
  const offset = (page - 1) * limit;
  const items = filtered.slice(offset, offset + limit);
  return {
    items,
    total: filtered.length,
    page,
    limit,
    hasMore: offset + items.length < filtered.length,
  };
}

function auditCsvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function canClearTestAuditEvents(): boolean {
  return DEMO_SEED_ENABLED && process.env.NODE_ENV !== 'production' && process.env.DATA_STORE_MODE !== 'postgres';
}

app.get('/api/v1/admin/audit-events', async (req: FastifyRequest<{ Querystring: { page?: string; limit?: string; query?: string } }>) => {
  requireAdmin(getCurrentUser(req));
  const { page, limit } = PaginationQuerySchema.parse(req.query);
  return paginateAuditLogEntries(page, limit, req.query.query);
});

app.get('/api/v1/admin/audit-events/export', async (
  req: FastifyRequest<{ Querystring: { query?: string } }>,
  reply,
) => {
  requireAdmin(getCurrentUser(req));
  const rows = filterAuditLogEntries(getAuditLogEntries(), req.query.query).map(entry => [
    formatDateTime(entry.timestamp, { seconds: true }),
    entry.eventType,
    entry.actorName,
    entry.actorRole,
    entry.targetEntity,
    entry.details,
    entry.cif,
    entry.errorCode,
    entry.branchCode,
  ].map(auditCsvCell).join(','));
  const csv = [
    'Thời gian,Sự kiện,Người thao tác,Vai trò,Đối tượng,Chi tiết,CIF,Mã lỗi,Mã chi nhánh',
    ...rows,
  ].join('\n');
  const date = fileNameDate();
  return reply
    .type('text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="nhat-ky-xu-ly-${date}.csv"`)
    .send(`\uFEFF${csv}`);
});

app.delete('/api/v1/admin/audit-events', async (req) => {
  requireAdmin(getCurrentUser(req));
  if (!canClearTestAuditEvents()) {
    throw new HttpProblem(
      409,
      'AUDIT_LOG_CLEAR_FORBIDDEN',
      'Không thể xóa nhật ký vận hành',
      'Chỉ môi trường local/test có dữ liệu thử nghiệm mới cho phép xóa nhật ký.',
    );
  }
  const cleared = workflowEvents.length + securityEvents.length;
  workflowEvents = [];
  securityEvents = [];
  await persistLocalState();
  return { cleared };
});

function getMyWorkForUser(user: UserProfile) {
  const scoped = filterFindingsByScope(findings, user);
  const actionable = scoped
    .filter(finding => isActionableForUser(finding, user))
    .map(finding => withWorkspaceProjection(finding, user))
    .sort((left, right) => left.deadlineDate.localeCompare(right.deadlineDate));
  const followingIds = new Set(
    findingFollows.filter(item => item.userId === user.id).map(item => item.findingId),
  );
  const following = scoped
    .filter(finding => followingIds.has(finding.id))
    .map(finding => withWorkspaceProjection(finding, user))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const accepted = workspaceAccepted
    .filter(target => target.userId === user.id)
    .map(target => projectWorkspaceTarget(target, user))
    .filter((target): target is WorkspaceTarget => Boolean(target))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const watchTargets = sortWatchTargets(workspaceWatchTargets
    .filter(target => target.userId === user.id)
    .map(target => projectWorkspaceTarget(target, user))
    .filter((target): target is WorkspaceTarget => Boolean(target)));
  return { actionable, following, accepted, watchTargets };
}

app.get('/api/v1/workspace/my-work', async (req) => getMyWorkForUser(getCurrentUser(req)));

app.put('/api/v1/workspace/accepted', async (req: FastifyRequest<{ Body: unknown }>) => {
  const user = getCurrentUser(req);
  requireRoles(user, ['INTERNAL_OFFICER', 'SUPERVISOR', 'INTERNAL_APPROVER', 'BRANCH_INPUT', 'BRANCH_CONTROLLER']);
  const dto = WorkspaceTargetCommandSchema.parse(req.body);
  return addWorkspaceTarget(workspaceAccepted, dto, user);
});

app.delete('/api/v1/workspace/accepted/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const user = getCurrentUser(req);
  const exists = workspaceAccepted.some(target => target.id === req.params.id && target.userId === user.id);
  if (!exists) throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy công việc', 'Công việc không tồn tại hoặc không thuộc người dùng hiện tại.');
  workspaceAccepted = workspaceAccepted.filter(target => target.id !== req.params.id || target.userId !== user.id);
  await persistLocalState();
  return reply.code(204).send();
});

app.put('/api/v1/workspace/watch-targets', async (req: FastifyRequest<{ Body: unknown }>) => {
  const user = getCurrentUser(req);
  requireRoles(user, ['INTERNAL_OFFICER', 'SUPERVISOR', 'INTERNAL_APPROVER', 'BRANCH_INPUT', 'BRANCH_CONTROLLER']);
  const dto = WorkspaceTargetCommandSchema.parse(req.body);
  return addWorkspaceTarget(workspaceWatchTargets, dto, user);
});

app.patch('/api/v1/workspace/watch-targets/:id/priority', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const user = getCurrentUser(req);
  const body = SetWorkspacePrioritySchema.parse(req.body);
  const target = workspaceWatchTargets.find(item => item.id === req.params.id && item.userId === user.id);
  if (!target) throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy theo dõi', 'Mục theo dõi không tồn tại hoặc không thuộc người dùng hiện tại.');
  target.isPriority = body.isPriority;
  target.prioritizedAt = body.isPriority ? new Date().toISOString() : undefined;
  await persistLocalState();
  return projectWorkspaceTarget(target, user)!;
});

app.delete('/api/v1/workspace/watch-targets/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const user = getCurrentUser(req);
  const exists = workspaceWatchTargets.some(target => target.id === req.params.id && target.userId === user.id);
  if (!exists) throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy theo dõi', 'Mục theo dõi không tồn tại hoặc không thuộc người dùng hiện tại.');
  workspaceWatchTargets = workspaceWatchTargets.filter(target => target.id !== req.params.id || target.userId !== user.id);
  await persistLocalState();
  return reply.code(204).send();
});

app.put('/api/v1/findings/:id/follow', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  if (!findingFollows.some(item => item.userId === user.id && item.findingId === finding.id)) {
    findingFollows.push({ userId: user.id, findingId: finding.id, createdAt: new Date().toISOString() });
    await persistLocalState();
  }
  return { findingId: finding.id, isFollowing: true };
});

app.delete('/api/v1/findings/:id/follow', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  findingFollows = findingFollows.filter(item => item.userId !== user.id || item.findingId !== finding.id);
  await persistLocalState();
  return { findingId: finding.id, isFollowing: false };
});

/**
 * Bộ lọc phía máy chủ dùng chung cho danh sách hồ sơ và cho thẻ số theo chuyên đề.
 *
 * Hai đầu ra bắt buộc phải đọc cùng một bộ lọc, nếu không thẻ số sẽ nói một đằng còn danh sách bên
 * dưới hiển thị một nẻo. Lọc ngay ở đây cũng có nghĩa là chỉ những hồ sơ thực sự được yêu cầu mới
 * đi qua đường truyền, thay vì tải cả phạm vi về rồi mới lọc trên trình duyệt.
 */
function applyFindingQueryFilters(items: Finding[], query: Record<string, string | undefined>): Finding[] {
  const {
    channelId, campaignId, workflowStatus, slaStatus, branchCode, department, clusterName,
    errorCode, errorGroup, officerName, riskLevel, businessLine,
    unresolvedOnly, specialOnly, hasEvidence, dateFrom, dateTo, search,
  } = query;
  let result = items;
  if (channelId) result = result.filter(f => f.channelId === channelId || f.channelCode === channelId);
  if (campaignId) result = result.filter(f => f.campaignId === campaignId);
  if (workflowStatus) result = result.filter(f => f.workflowStatus === workflowStatus);
  if (slaStatus) {
    // Quá hạn cắt ngang mọi trạng thái SLA đã lưu, nên phải suy lại giống hệt phía giao diện.
    result = slaStatus === 'OVERDUE'
      ? result.filter(f => f.isOverdue || f.slaStatus === 'OVERDUE')
      : result.filter(f => !f.isOverdue && f.slaStatus === slaStatus);
  }
  if (branchCode) result = result.filter(f => f.branchCode === branchCode);
  if (department) result = result.filter(f => (f.department || '') === department);
  if (clusterName) result = result.filter(f => f.clusterName === clusterName);
  if (errorCode) result = result.filter(f => f.errorCode === errorCode);
  if (errorGroup) result = result.filter(f => (f.errorGroup || '') === errorGroup);
  if (officerName) result = result.filter(f => (f.officerName || '') === officerName);
  if (riskLevel) result = result.filter(f => f.riskLevel === riskLevel);
  if (businessLine) result = result.filter(f => f.businessLine === businessLine);
  // Một hồ sơ còn là "chưa xử lý" cho tới khi Hội sở đóng nó.
  if (unresolvedOnly === 'true') result = result.filter(f => f.workflowStatus !== 'WAIVED_RESOLVED');
  if (specialOnly === 'true') result = result.filter(f => Boolean(f.isSpecialCase));
  if (hasEvidence === 'YES' || hasEvidence === 'NO') {
    // Minh chứng nằm ở kho riêng chứ không gắn trên hồ sơ, nên phải hỏi đúng nguồn. Bộ lọc cũ chạy
    // trên trình duyệt đọc `finding.evidences` — trường mà endpoint danh sách không hề trả về, nên
    // nó luôn coi như mọi hồ sơ đều chưa có minh chứng.
    //
    // Dựng một tập id trong một lượt duy nhất. Gọi `availableEvidencesForFinding` cho từng hồ sơ sẽ
    // quét lại cả kho minh chứng mỗi lần — tích của hai số chỉ tăng, và cả hai đều nằm chung một
    // blob state được nạp lại theo request.
    const withEvidence = new Set(
      evidences.filter(evidence => evidence.status === 'AVAILABLE').map(evidence => evidence.findingId),
    );
    const wanted = hasEvidence === 'YES';
    result = result.filter(f => withEvidence.has(f.id) === wanted);
  }
  if (dateFrom) result = result.filter(f => (f.auditDate || f.createdAt.slice(0, 10)) >= dateFrom);
  if (dateTo) result = result.filter(f => (f.auditDate || f.createdAt.slice(0, 10)) <= dateTo);
  if (search) {
    const s = search.toLowerCase();
    // `clusterName` nằm trong danh sách đối chiếu vì mục tiêu công việc dạng cụm ở thanh bên tìm
    // bằng chính từ khoá này; thiếu nó thì bấm vào một cụm sẽ ra danh sách rỗng.
    result = result.filter(f => f.cif.includes(s) || f.customerName.toLowerCase().includes(s) || f.errorCode.toLowerCase().includes(s) || f.branchName.toLowerCase().includes(s) || (f.clusterName ?? '').toLowerCase().includes(s));
  }
  return result;
}

// Findings: List with scope filter & search
app.get('/api/v1/findings', async (req: FastifyRequest<{ Querystring: any }>) => {
  const user = getCurrentUser(req);
  const { page, limit, cursor: rawCursor } = PaginationQuerySchema.parse(req.query);
  // Query strings are always strings or absent; read them as such instead of trusting `any`.
  const query = (req.query ?? {}) as Record<string, string | undefined>;
  const offset = (page - 1) * limit;
  let cursor: ReturnType<typeof decodeFindingListCursor> | undefined;
  if (rawCursor) {
    try {
      cursor = decodeFindingListCursor(rawCursor);
    } catch {
      throw new HttpProblem(400, 'INVALID_FINDING_CURSOR', 'Cursor không hợp lệ', 'Hãy tải lại danh sách rồi thử lại.');
    }
  }

  if (findingsReadPath === 'sql' && findingRecords) {
    // Phạm vi và bộ lọc đi thẳng xuống WHERE: một cán bộ chi nhánh chỉ chạm đúng số dòng được xem,
    // thay vì nạp hồ sơ của cả 200 đơn vị vào RAM rồi lọc để hiển thị 20 dòng.
    const page1 = await findingRecords.list({ user, query, page, limit, cursor });
    return {
      items: page1.items.map(item => withAllowedActions(withEvidenceProjection(item), user)),
      total: page1.total,
      page,
      limit,
      hasMore: page1.hasMore,
      ...(page1.nextCursor ? { nextCursor: encodeFindingListCursor(page1.nextCursor) } : {}),
    };
  }

  if (cursor) {
    throw new HttpProblem(409, 'FINDING_CURSOR_REQUIRES_SQL_READ', 'Cursor chưa sẵn sàng', 'Cursor chỉ dùng khi đường đọc PostgreSQL đã được nghiệm thu và bật FINDINGS_READ_PATH=sql.');
  }

  const result = applyFindingQueryFilters(filterFindingsByScope(findings, user), query);
  const total = result.length;
  const items = result.slice(offset, offset + limit).map(item => withAllowedActions(withEvidenceProjection(item), user));
  return {
    items,
    total,
    page,
    limit,
    hasMore: offset + items.length < total,
  };
});

// Finding by ID
app.get('/api/v1/findings/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const user = getCurrentUser(req);
  const found = getScopedFindingOrThrow(req.params.id, user);
  
  const findingEvidences = visibleEvidencesForFinding(found.id);
  const findingHistory = workflowEvents.filter(w => w.findingId === found.id);

  return {
    ...found,
    ...reportPresentationForFinding(found),
    allowedActions: workflowService.allowedCommands(found, user),
    evidenceCount: availableEvidencesForFinding(found.id).length,
    evidences: findingEvidences,
    history: findingHistory,
  };
});

app.post('/api/v1/findings/:id/sub-items', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>, reply) => {
  const user = getCurrentUser(req);
  requireRoles(user, ['INTERNAL_OFFICER', 'SUPERVISOR']);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  if (finding.workflowStatus === 'WAIVED_RESOLVED') {
    throw new HttpProblem(409, 'FINDING_ALREADY_RESOLVED', 'Hồ sơ đã đóng', 'Không thể bổ sung ý sai sót vào hồ sơ đã đóng.');
  }
  const dto = CreateFindingSubItemSchema.parse(req.body);
  if (dto.expectedVersion !== finding.version) {
    throw new HttpProblem(409, 'VERSION_CONFLICT', 'Xung đột phiên bản', `Hồ sơ đã được cập nhật (version hiện tại: ${finding.version}, expected: ${dto.expectedVersion}). Hãy tải lại rồi thêm ý sai sót.`);
  }
  const now = new Date().toISOString();
  const subItems = finding.subItems ?? [];
  subItems.push({
    id: `sub-${crypto.randomUUID()}`,
    findingId: finding.id,
    content: dto.content,
    order: subItems.length + 1,
    status: 'OPEN',
    createdAt: now,
    updatedAt: now,
  });
  finding.subItems = subItems;
  finding.quantity = subItems.length;
  finding.version += 1;
  finding.updatedAt = now;
  await persistLocalState();
  return reply.code(201).send({
    ...finding,
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history: workflowEvents.filter(event => event.findingId === finding.id),
  });
});

app.post('/api/v1/findings/:id/sub-items/review', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const branchReview = user.roles.includes('BRANCH_CONTROLLER') && finding.workflowStatus === 'SUBMITTED_BRANCH';
  const branchLeaderReview = user.roles.includes('BRANCH_LEADER') && finding.workflowStatus === 'SUBMITTED_BRANCH_LEADER';
  const internalReview = user.roles.some(role => ['SUPERVISOR', 'INTERNAL_APPROVER'].includes(role)) && finding.workflowStatus === 'SUBMITTED_INTERNAL';
  if (!branchReview && !branchLeaderReview && !internalReview) {
    throw new HttpProblem(409, 'SUB_ITEM_REVIEW_NOT_ALLOWED', 'Chưa đến bước đánh giá ý sai sót', 'Tài khoản hoặc trạng thái hồ sơ không phù hợp để đánh giá từng ý sai sót.');
  }
  const reviewStage = approvalStageForStatus(finding.workflowStatus);
  const assignedReviewer = reviewStage ? pinnedApproverForStage(finding.approvalRoute, reviewStage) : undefined;
  if (assignedReviewer && assignedReviewer !== user.id) {
    throw new HttpProblem(403, 'APPROVER_NOT_ASSIGNED', 'Hồ sơ đã giao cho người khác', 'Chỉ người được giao duyệt bước này mới đánh giá được các ý sai sót.');
  }
  const dto = ReviewFindingSubItemsSchema.parse(req.body);
  const subItems = finding.subItems ?? [];
  const decisionIds = new Set(dto.decisions.map(item => item.subItemId));
  if (decisionIds.size !== subItems.length || subItems.some(item => !decisionIds.has(item.id))) {
    throw new HttpProblem(422, 'SUB_ITEM_DECISIONS_INCOMPLETE', 'Chưa đánh giá đủ các ý sai sót', 'Phải chọn chấp nhận hoặc chuyển trả cho từng ý sai sót trong mã lỗi.');
  }
  if (dto.decisions.every(item => item.decision === 'ACCEPT')) requireAvailableEvidence(finding);
  const now = new Date().toISOString();
  const decisions = new Map(dto.decisions.map(item => [item.subItemId, item.decision]));
  finding.subItems = subItems.map(item => ({
    ...item,
    status: decisions.get(item.id) === 'ACCEPT' ? 'ACCEPTED' as const : 'RETURNED' as const,
    reviewerNote: dto.reviewNote,
    reviewedByUserId: user.id,
    reviewedByName: user.fullName,
    reviewedAt: now,
    updatedAt: now,
  }));
  finding.version += 1;
  finding.updatedAt = now;
  recordWorkflowEvent({
    id: `evt-${crypto.randomUUID()}`,
    findingId: finding.id,
    command: 'REVIEW_SUB_ITEMS',
    fromStatus: finding.workflowStatus,
    toStatus: finding.workflowStatus,
    actorUserId: user.id,
    actorName: user.fullName,
    actorRole: user.primaryRole,
    notes: dto.reviewNote,
    createdAt: now,
  });
  await persistLocalState();
  return {
    ...finding,
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history: workflowEvents.filter(event => event.findingId === finding.id),
  };
});

app.get('/api/v1/customers/:cif/case', async (req: FastifyRequest<{ Params: { cif: string }; Querystring: { branchCode?: string } }>) => {
  const user = getCurrentUser(req);
  const accessibleFindings = filterFindingsByScope(findings, user)
    .filter(item => item.cif === req.params.cif)
  const branchCodes = new Set(accessibleFindings.map(item => item.branchCode));
  if (!req.query.branchCode && branchCodes.size > 1) {
    throw new HttpProblem(409, 'CUSTOMER_CASE_AMBIGUOUS', 'CIF tồn tại tại nhiều chi nhánh', 'Hãy truyền branchCode để xác định đúng hồ sơ khách hàng, tránh gộp sai dữ liệu giữa các chi nhánh.');
  }
  const customerFindings = accessibleFindings
    .filter(item => !req.query.branchCode || item.branchCode === req.query.branchCode)
    .map(item => ({
      ...item,
      ...reportPresentationForFinding(item),
      allowedActions: workflowService.allowedCommands(item, user),
      evidenceCount: availableEvidencesForFinding(item.id).length,
      evidences: visibleEvidencesForFinding(item.id),
      history: workflowEvents.filter(event => event.findingId === item.id),
    }))
    .sort((a, b) => a.errorCode.localeCompare(b.errorCode));
  if (customerFindings.length === 0) {
    throw new HttpProblem(404, 'CUSTOMER_CASE_NOT_FOUND', 'Không tìm thấy hồ sơ khách hàng', 'Khách hàng không tồn tại hoặc nằm ngoài phạm vi dữ liệu được cấp.');
  }
  const first = customerFindings[0];
  return {
    cif: first.cif,
    customerName: first.customerName,
    clusterName: first.clusterName,
    branchCode: first.branchCode,
    branchName: first.branchName,
    department: first.department,
    officerName: first.officerName,
    deptHeadName: first.deptHeadName,
    creditBalance: first.creditBalance,
    totalExposureAmount: customerFindings.reduce((sum, finding) => sum + finding.exposureAmount, 0),
    totalFindings: customerFindings.length,
    openFindings: customerFindings.filter(finding => finding.workflowStatus !== 'WAIVED_RESOLVED').length,
    findings: customerFindings,
  };
});

// Finding: Create via Web Form (Direct Ingestion)
app.post('/api/v1/findings', async (req: FastifyRequest<{ Body: any }>) => {
  const user = getCurrentUser(req);
  requireAppCapability(user, 'CREATE_FINDING');
  const b = WebFormFindingSchema.parse(req.body);
  const newFinding = createFindingFromDto(b, user, `find-${crypto.randomUUID()}`);
  await ensureFindingDriveFolder(newFinding);

  findings.unshift(newFinding);
  await persistLocalState();
  return newFinding;
});

function stagedRowForFindingImport(rawData: Record<string, unknown>, batchId: string, rowNumber: number): StagingRow {
  const parsed = WebFormFindingSchema.safeParse(rawData);
  if (parsed.success) {
    return {
      id: `stage-${crypto.randomUUID()}`,
      batchId,
      rowNumber,
      rawData,
      parsedData: parsed.data,
      isValid: true,
      errors: [],
      commitStatus: 'PENDING',
    };
  }
  return {
    id: `stage-${crypto.randomUUID()}`,
    batchId,
    rowNumber,
    rawData,
    parsedData: {},
    isValid: false,
    errors: parsed.error.issues.map(issue => ({
      rowNumber,
      fieldKey: issue.path.map(String).join('.') || 'row',
      fieldLabel: issue.path.map(String).join('.') || 'Dòng dữ liệu',
      rawValue: issue.path.length === 1 ? rawData[String(issue.path[0])] : rawData,
      errorCode: issue.code,
      errorMessage: issue.message,
      isBlocking: true,
    })),
  };
}

function stagedImportBatchOrThrow(batchId: string, user: UserProfile): ImportBatch {
  const batch = importBatches.find(item => item.id === batchId);
  if (!batch) throw new HttpProblem(404, 'IMPORT_BATCH_NOT_FOUND', 'Không tìm thấy lô nhập', 'Lô nhập staging không tồn tại.');
  const campaign = batch.campaignId ? auditCampaigns.find(item => item.id === batch.campaignId) : undefined;
  if (campaign && !canAccessCampaign(user, campaign)) {
    throw new HttpProblem(403, 'SCOPE_FORBIDDEN', 'Không thuộc phạm vi dữ liệu', 'Bạn không có quyền xử lý lô nhập của chuyên đề này.');
  }
  return batch;
}

app.post('/api/v1/imports/findings/stage', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
  const user = getCurrentUser(req);
  requireAppCapability(user, 'IMPORT_FINDINGS');
  const dto = StageFindingImportSchema.parse(req.body);
  const idempotency = await idempotencyContext<ImportBatch>(req, user, dto);
  if (idempotency.replay) return reply.code(201).send(idempotency.replay);
  const candidateChannelId = dto.rows.map(row => String(row.channelId ?? '')).find(Boolean);
  const channel = reportChannels.find(item => item.id === candidateChannelId);
  if (!channel) throw new HttpProblem(422, 'IMPORT_CHANNEL_INVALID', 'Loại báo cáo không hợp lệ', 'Mỗi lô staging phải chứa mã loại báo cáo hợp lệ.');
  const candidateCampaignId = dto.rows.map(row => String(row.campaignId ?? '')).find(Boolean) || undefined;
  const campaign = candidateCampaignId ? auditCampaigns.find(item => item.id === candidateCampaignId) : undefined;
  if (candidateCampaignId && !campaign) throw new HttpProblem(422, 'IMPORT_CAMPAIGN_INVALID', 'Chuyên đề không hợp lệ', 'Chuyên đề của lô staging không tồn tại.');
  if (campaign && !canAccessCampaign(user, campaign)) throw new HttpProblem(403, 'SCOPE_FORBIDDEN', 'Không thuộc phạm vi dữ liệu', 'Bạn không có quyền nhập dữ liệu cho chuyên đề này.');

  const now = new Date().toISOString();
  const batchId = `batch-${crypto.randomUUID()}`;
  const rows = dto.rows.map((row, index) => stagedRowForFindingImport(row, batchId, index + 1));
  const invalidRows = rows.filter(row => !row.isValid);
  const batch: ImportBatch = {
    id: batchId,
    channelId: channel.id,
    channelName: channel.name,
    campaignId: candidateCampaignId,
    channelVersionId: channel.currentVersionId || 'v1',
    fileName: dto.sourceFileName,
    sourceType: dto.sourceType,
    totalRows: rows.length,
    validRowsCount: rows.length - invalidRows.length,
    errorRowsCount: invalidRows.length,
    status: invalidRows.length > 0 ? 'VALIDATED_WITH_ERRORS' : 'READY_TO_COMMIT',
    uploadedByUserId: user.id,
    uploadedByName: user.fullName,
    createdAt: now,
    checkpointRowNumber: 0,
    committedFindingsCount: 0,
    committedDuplicateCount: 0,
  };
  stagingRows.push(...rows);
  importBatches.unshift(batch);
  await persistLocalState({
    completeIdempotency: { context: idempotency, response: batch, status: 201 },
  });
  return reply.code(201).send(batch);
});

app.get('/api/v1/imports/findings/:batchId/staging', async (req: FastifyRequest<{ Params: { batchId: string } }>) => {
  const user = getCurrentUser(req);
  requireAppCapability(user, 'IMPORT_FINDINGS');
  const batch = stagedImportBatchOrThrow(req.params.batchId, user);
  const items = stagingRows.filter(row => row.batchId === batch.id).sort((left, right) => left.rowNumber - right.rowNumber);
  return { batch, items, total: items.length };
});

type StagedFindingImportCheckpointResponse = ImportBatch & {
  remainingRows: number;
  committedThisCheckpoint?: number;
  duplicateThisCheckpoint?: number;
  idempotentReplay?: boolean;
};

interface BackgroundImportCheckpointPayload {
  batchId: string;
  userId: string;
  maxRows: number;
  checkpointRowNumber: number;
}

function stagedImportRemainingRows(batchId: string): number {
  return stagingRows.filter(row => row.batchId === batchId && row.isValid && row.commitStatus === 'PENDING').length;
}

async function commitStagedFindingImport(
  batchId: string,
  user: UserProfile,
  dto: { maxRows: number; allowPartial: boolean },
  options: { idempotency?: IdempotencyContext<StagedFindingImportCheckpointResponse>; expectedCheckpointRowNumber?: number } = {},
): Promise<StagedFindingImportCheckpointResponse> {
  const batch = stagedImportBatchOrThrow(batchId, user);
  if (batch.status === 'COMMITTED') {
    return { ...batch, remainingRows: 0, idempotentReplay: true };
  }
  const isBackgroundCheckpoint = options.expectedCheckpointRowNumber !== undefined;
  if (isBackgroundCheckpoint) {
    if (!batch.backgroundProcessing) {
      throw new HttpProblem(409, 'IMPORT_BACKGROUND_NOT_ACTIVE', 'Lô nhập nền không còn hoạt động', 'Sự kiện nền không còn phù hợp với trạng thái hiện tại của lô nhập.');
    }
    const currentCheckpoint = batch.checkpointRowNumber ?? 0;
    if (currentCheckpoint > options.expectedCheckpointRowNumber!) {
      return { ...batch, remainingRows: stagedImportRemainingRows(batch.id), idempotentReplay: true };
    }
    if (currentCheckpoint < options.expectedCheckpointRowNumber!) {
      throw new HttpProblem(409, 'IMPORT_BACKGROUND_CHECKPOINT_STALE', 'Checkpoint nền không hợp lệ', 'Sự kiện nền không được bỏ qua checkpoint chưa hoàn tất.');
    }
  } else if (batch.backgroundProcessing) {
    throw new HttpProblem(409, 'IMPORT_BACKGROUND_IN_PROGRESS', 'Lô nhập đang chạy nền', 'Không thể chạy đồng thời checkpoint thủ công và worker nền.');
  }
  const rows = stagingRows.filter(row => row.batchId === batch.id).sort((left, right) => left.rowNumber - right.rowNumber);
  if (batch.errorRowsCount > 0 && !dto.allowPartial) {
    throw new HttpProblem(409, 'IMPORT_STAGING_HAS_ERRORS', 'Lô staging còn lỗi', 'Sửa các dòng lỗi hoặc xác nhận chỉ commit các dòng hợp lệ.');
  }
  const candidates = rows.filter(row => row.isValid && row.commitStatus === 'PENDING').slice(0, dto.maxRows);
  const now = new Date().toISOString();
  const seenKeys = new Set(findings.map(item => buildFindingBusinessKey(item)));
  const imported: Finding[] = [];
  let duplicates = 0;
  for (const row of candidates) {
    const parsed = row.parsedData as WebFormFindingDTO;
    const key = buildFindingBusinessKey(parsed);
    if (seenKeys.has(key)) {
      row.commitStatus = 'DUPLICATE';
      row.errors.push({ rowNumber: row.rowNumber, fieldKey: 'row', fieldLabel: 'Dòng dữ liệu', rawValue: row.rawData, errorCode: 'IMPORT_DUPLICATE', errorMessage: 'Dòng trùng với hồ sơ đã tồn tại tại thời điểm commit.', isBlocking: false });
      duplicates += 1;
      continue;
    }
    seenKeys.add(key);
    imported.push(ensureFindingSubItems(normalizeFindingSpecialCase({
      ...createFindingFromDto(parsed, user),
      importBatchId: batch.id,
      importedByUserId: user.id,
      importedByName: user.fullName,
      importedAt: now,
      importSourceType: batch.sourceType,
      importSourceFileName: batch.fileName,
    })));
  }
  await ensureFindingDriveFolders(imported);
  findings.unshift(...imported);
  for (const row of candidates) {
    if (row.commitStatus === 'PENDING') {
      row.commitStatus = 'COMMITTED';
      row.committedAt = now;
    }
  }
  const remainingRows = stagedImportRemainingRows(batch.id);
  batch.committedFindingsCount = (batch.committedFindingsCount ?? 0) + imported.length;
  batch.committedDuplicateCount = (batch.committedDuplicateCount ?? 0) + duplicates;
  batch.checkpointRowNumber = candidates.at(-1)?.rowNumber ?? batch.checkpointRowNumber;
  batch.status = remainingRows === 0 ? 'COMMITTED' : 'COMMITTING';
  if (batch.status === 'COMMITTED') batch.committedAt = now;
  let nextBackgroundEvent: EnqueueOutboxEvent | null = null;
  if (isBackgroundCheckpoint) {
    if (remainingRows === 0) {
      delete batch.backgroundProcessing;
      delete batch.backgroundCheckpointSize;
    } else {
      nextBackgroundEvent = createStagedImportCheckpointEvent({
        batchId: batch.id,
        userId: batch.uploadedByUserId,
        checkpointRowNumber: batch.checkpointRowNumber ?? 0,
        maxRows: batch.backgroundCheckpointSize ?? dto.maxRows,
        remainingRows,
      });
    }
  }
  const response = { ...batch, remainingRows, committedThisCheckpoint: imported.length, duplicateThisCheckpoint: duplicates };
  await persistLocalState({
    ...(options.idempotency ? { completeIdempotency: { context: options.idempotency, response } } : {}),
    ...(nextBackgroundEvent ? { outboxEvents: [nextBackgroundEvent] } : {}),
  });
  return response;
}

app.post('/api/v1/imports/findings/:batchId/background', async (req: FastifyRequest<{ Params: { batchId: string; }; Body: unknown }>, reply) => {
  const user = getCurrentUser(req);
  requireAppCapability(user, 'IMPORT_FINDINGS');
  if (!postgresOutbox) {
    throw new HttpProblem(503, 'BACKGROUND_IMPORT_REQUIRES_POSTGRES', 'Nhập nền chưa sẵn sàng', 'Chức năng này chỉ chạy khi PostgreSQL outbox bền vững đã được cấu hình.');
  }
  const dto = ScheduleStagedFindingImportSchema.parse(req.body);
  const idempotency = await idempotencyContext<StagedFindingImportCheckpointResponse>(req, user, dto);
  if (idempotency.replay) return reply.code(202).send(idempotency.replay);
  const batch = stagedImportBatchOrThrow(req.params.batchId, user);
  if (batch.status === 'COMMITTED') {
    const response = { ...batch, remainingRows: 0, idempotentReplay: true };
    await persistLocalState({ completeIdempotency: { context: idempotency, response, status: 202 } });
    return reply.code(202).send(response);
  }
  if (batch.backgroundProcessing) {
    throw new HttpProblem(409, 'IMPORT_BACKGROUND_IN_PROGRESS', 'Lô nhập đang chạy nền', 'Lô nhập này đã có worker nền đang xử lý.');
  }
  if (batch.errorRowsCount > 0) {
    throw new HttpProblem(409, 'IMPORT_STAGING_HAS_ERRORS', 'Lô staging còn lỗi', 'Sửa các dòng lỗi trước khi chuyển lô sang chạy nền.');
  }
  const remainingRows = stagedImportRemainingRows(batch.id);
  const event = createStagedImportCheckpointEvent({
    batchId: batch.id,
    userId: batch.uploadedByUserId,
    checkpointRowNumber: batch.checkpointRowNumber ?? 0,
    maxRows: dto.maxRows,
    remainingRows,
  });
  batch.backgroundProcessing = remainingRows > 0;
  batch.backgroundCheckpointSize = dto.maxRows;
  batch.status = remainingRows === 0 ? 'COMMITTED' : 'COMMITTING';
  const response = { ...batch, remainingRows };
  await persistLocalState({
    completeIdempotency: { context: idempotency, response, status: 202 },
    ...(event ? { outboxEvents: [event] } : {}),
  });
  return reply.code(202).send(response);
});

app.post('/api/v1/imports/findings/:batchId/commit', async (req: FastifyRequest<{ Params: { batchId: string; }; Body: unknown }>, reply) => {
  const user = getCurrentUser(req);
  requireAppCapability(user, 'IMPORT_FINDINGS');
  const dto = CommitStagedFindingImportSchema.parse(req.body);
  const idempotency = await idempotencyContext<StagedFindingImportCheckpointResponse>(req, user, dto);
  if (idempotency.replay) return reply.send(idempotency.replay);
  return commitStagedFindingImport(req.params.batchId, user, dto, { idempotency });
});

export async function runStagedImportBackgroundCheckpoint(payload: Record<string, unknown>): Promise<StagedFindingImportCheckpointResponse> {
  const parsed = z.object({
    batchId: z.string().min(1),
    userId: z.string().min(1),
    maxRows: z.number().int().min(1).max(1_000),
    checkpointRowNumber: z.number().int().nonnegative(),
  }).parse(payload) as BackgroundImportCheckpointPayload;
  const user = appUsers.find(item => item.id === parsed.userId);
  if (!user) throw new HttpProblem(409, 'IMPORT_BACKGROUND_USER_NOT_FOUND', 'Không tìm thấy người nhập', 'Worker không thể xử lý lô khi tài khoản người nhập không còn tồn tại.');
  requireAppCapability(user, 'IMPORT_FINDINGS');
  return commitStagedFindingImport(parsed.batchId, user, { maxRows: parsed.maxRows, allowPartial: false }, {
    expectedCheckpointRowNumber: parsed.checkpointRowNumber,
  });
}

app.get('/api/v1/imports/batches', async (req: FastifyRequest<{ Querystring: { campaignId?: string; channelId?: string } }>) => {
  const user = getCurrentUser(req);
  requireRoles(user, ['ADMIN', 'INTERNAL_OFFICER', 'SUPERVISOR']);
  const { campaignId, channelId } = req.query;
  const items = importBatches.filter(batch => {
    if (campaignId && batch.campaignId !== campaignId) return false;
    if (channelId && batch.channelId !== channelId) return false;
    const campaign = batch.campaignId ? auditCampaigns.find(item => item.id === batch.campaignId) : undefined;
    return !campaign || canAccessCampaign(user, campaign);
  });
  return { items, total: items.length };
});

app.get('/api/v1/admin/outbox', async (req: FastifyRequest<{ Querystring: { limit?: string } }>) => {
  requireAdmin(getCurrentUser(req));
  if (!postgresOutbox) throw new HttpProblem(503, 'OUTBOX_NOT_DURABLE', 'Outbox chưa sẵn sàng', 'Chức năng này yêu cầu kho PostgreSQL bền vững.');
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)) || 50);
  return { items: await postgresOutbox.list(limit) };
});

app.get('/api/v1/admin/operational-metrics', async req => {
  requireAdmin(getCurrentUser(req));
  const durations = requestMeasurements.map(item => item.durationMs);
  const statusCount = (predicate: (statusCode: number) => boolean) => requestMeasurements.filter(item => predicate(item.statusCode)).length;
  let outbox: { durable: boolean; pendingCount?: number; processingCount?: number; deadLetterCount?: number; oldestPendingAgeMs?: number | null } = { durable: false };
  try {
    const dataStoreStatus = await stateRepository.getStatus();
    const durablePostgresOutbox = postgresOutbox
      && dataStoreStatus.mode === 'postgres'
      && dataStoreStatus.durable
      && dataStoreStatus.ready;
    if (durablePostgresOutbox) outbox = { durable: true, ...(await postgresOutbox.metrics()) };
  } catch (error) {
    app.log.warn({ err: error }, 'Không lấy được chỉ số outbox; trả về metrics lõi.');
  }
  return {
    windowSize: requestMeasurements.length,
    latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
    statusCounts: {
      conflict409: statusCount(statusCode => statusCode === 409),
      throttled429: statusCount(statusCode => statusCode === 429),
      serverError5xx: statusCount(statusCode => statusCode >= 500),
    },
    outbox,
    sla: { lastSuccessfulRunAt: lastSuccessfulSlaRunAt },
  };
});

app.post('/api/v1/admin/outbox/:id/retry', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  requireAdmin(getCurrentUser(req));
  if (!postgresOutbox) throw new HttpProblem(503, 'OUTBOX_NOT_DURABLE', 'Outbox chưa sẵn sàng', 'Chức năng này yêu cầu kho PostgreSQL bền vững.');
  if (!await postgresOutbox.retryDeadLetter(req.params.id)) {
    throw new HttpProblem(404, 'OUTBOX_DEAD_LETTER_NOT_FOUND', 'Không tìm thấy delivery cần gửi lại', 'Chỉ có thể gửi lại delivery đang ở dead-letter.');
  }
  return { id: req.params.id, status: 'PENDING' };
});

app.post('/api/v1/imports/findings', async (req: FastifyRequest<{ Body: any }>, reply) => {
  const user = getCurrentUser(req);
  requireAppCapability(user, 'IMPORT_FINDINGS');
  const batch = BulkFindingImportSchema.parse(req.body);
  const idempotency = batch.sourceType === 'API_BULK'
    ? undefined
    : await idempotencyContext<{
      batchId: string;
      sourceFileName: string;
      customerCount: number;
      findingCount: number;
      duplicateCount: number;
      findings: Finding[];
    }>(req, user, batch);
  const replay = idempotency?.replay;
  if (replay) {
    // Bản lưu chỉ giữ phần tóm tắt; danh sách hồ sơ dựng lại từ chính state theo batchId, nên nó
    // luôn phản ánh đúng dữ liệu đang có thay vì một ảnh chụp đông cứng từ lần gọi đầu.
    return reply.code(201).send({
      ...replay,
      findings: findings.filter(item => item.importBatchId === replay.batchId),
    });
  }
  const imported: Finding[] = [];
  let duplicateCount = 0;
  const batchId = `batch-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const seenKeys = new Set(findings.map(item => buildFindingBusinessKey(item)));
  for (const row of batch.rows) {
    const key = buildFindingBusinessKey(row);
    if (seenKeys.has(key)) {
      duplicateCount += 1;
      continue;
    }
    seenKeys.add(key);
    // Chiếu đúng như restoreDurableLocalState chiếu khi nạp lại state. Thiếu bước này thì hồ sơ nằm
    // trong state có `isSpecialCase` còn hồ sơ vừa trả về thì không, nên hai lần gọi cùng một
    // Idempotency-Key trả về hai thân khác nhau — mà idempotent thì đúng nghĩa là không được khác.
    imported.push(ensureFindingSubItems(normalizeFindingSpecialCase({
      ...createFindingFromDto(row, user),
      importBatchId: batchId,
      importedByUserId: user.id,
      importedByName: user.fullName,
      importedAt: now,
      importSourceType: batch.sourceType,
      importSourceFileName: batch.sourceFileName,
    })));
  }
  if (batch.atomic && duplicateCount > 0) {
    throw new HttpProblem(409, 'IMPORT_BATCH_DUPLICATE', 'Lô nhập có dữ liệu trùng', `Phát hiện ${duplicateCount} dòng trùng với dữ liệu hiện có. Lô nguyên tử chưa ghi dữ liệu nào.`);
  }
  const channel = reportChannels.find(item => item.id === batch.rows[0].channelId)!;
  await ensureFindingDriveFolders(imported);
  findings.unshift(...imported);
  importBatches.unshift({
    id: batchId,
    channelId: channel.id,
    channelName: channel.name,
    campaignId: batch.rows[0].campaignId,
    channelVersionId: channel.currentVersionId || 'v1',
    fileName: batch.sourceFileName,
    sourceType: batch.sourceType,
    totalRows: batch.rows.length,
    validRowsCount: imported.length,
    errorRowsCount: duplicateCount,
    status: 'COMMITTED',
    uploadedByUserId: user.id,
    uploadedByName: user.fullName,
    createdAt: now,
    committedAt: now,
    committedFindingsCount: imported.length,
  });
  const response = {
    batchId,
    sourceFileName: batch.sourceFileName,
    customerCount: uniqueCustomerCount(imported),
    findingCount: imported.length,
    duplicateCount,
    findings: imported,
  };
  // Không lưu mảng hồ sơ vào bộ nhớ chống lặp. Một lần nhập 5.000 dòng để lại khoảng 8,5 MB nằm
  // vĩnh viễn trong snapshot mà mọi request sau đó đều phải đọc và ghi; phần tóm tắt cộng batchId
  // là đủ để dựng lại nguyên phản hồi khi có lần gọi lặp.
  // Một lần ghi là đủ. Bản trước gọi persistLocalState() hai lần liền nhau trong cùng handler, tức
  // nhân đôi đúng thao tác đắt nhất của hệ thống mà không đổi lấy gì.
  await persistLocalState(idempotency
    ? { completeIdempotency: { context: idempotency, response: { ...response, findings: [] }, status: 201 } }
    : undefined);
  return reply.code(201).send(response);
});

app.post('/api/v1/imports/findings/docx-preview', async (req, reply) => {
  const user = getCurrentUser(req);
  requireRoles(user, ['ADMIN', 'INTERNAL_OFFICER', 'SUPERVISOR']);
  const data = await req.file();
  if (!data) throw new HttpProblem(422, 'FINDING_DOCX_REQUIRED', 'Thiếu tệp DOCX', 'Hãy chọn tệp DOCX có bảng sai sót được hỗ trợ.');
  if (!data.filename.toLowerCase().endsWith('.docx')) throw new HttpProblem(422, 'FINDING_DOCX_INVALID', 'Sai định dạng', 'Chỉ hỗ trợ tệp .docx ở nguồn này.');
  try {
    return reply.send({ fileName: data.filename, rows: await parseFindingDocx(await data.toBuffer()) });
  } catch (error) {
    if (error instanceof FindingDocumentImportError) throw new HttpProblem(422, 'FINDING_DOCX_UNSUPPORTED', 'Không thể bóc tách DOCX', error.message);
    throw error;
  }
});

app.post('/api/v1/imports/findings/document-preview', async (req, reply) => {
  const user = getCurrentUser(req);
  requireRoles(user, ['ADMIN', 'INTERNAL_OFFICER', 'SUPERVISOR']);
  const data = await req.file();
  if (!data) throw new HttpProblem(422, 'FINDING_DOCUMENT_REQUIRED', 'Thiếu tệp tiểu biên bản', 'Hãy chọn tệp DOCX hoặc PDF có dữ liệu sai sót.');
  const fileName = data.filename.toLowerCase();
  if (!fileName.endsWith('.docx') && !fileName.endsWith('.pdf')) {
    throw new HttpProblem(422, 'FINDING_DOCUMENT_INVALID', 'Sai định dạng', 'Chỉ hỗ trợ tệp .docx hoặc .pdf ở nguồn này.');
  }
  try {
    const buffer = await data.toBuffer();
    const rows = fileName.endsWith('.docx') ? await parseFindingDocx(buffer) : await parseFindingPdf(buffer);
    return reply.send({ fileName: data.filename, rows });
  } catch (error) {
    if (error instanceof FindingDocumentImportError) throw new HttpProblem(422, 'FINDING_DOCUMENT_UNSUPPORTED', 'Không thể bóc tách tiểu biên bản', error.message);
    throw error;
  }
});

// ----------------------------------------------------
// WORKFLOW COMMAND ACTIONS (P0-01 to P0-09)
// ----------------------------------------------------

/** Loại luồng theo phiên bản loại báo cáo đã ghim, chưa tính bước người nộp thêm. */
function configuredWorkflowTypeOf(finding: Finding): 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' {
  const pinnedVersion = reportChannelVersions.find(version => version.id === finding.channelVersionId);
  return pinnedVersion?.snapshot.workflowConfig?.workflowType
    ?? reportChannels.find(channel => channel.id === finding.channelId)?.workflowConfig?.workflowType
    ?? 'TWO_TIER';
}

/** Loại luồng đang áp dụng cho hồ sơ: mức đã cấu hình, hoặc chặt hơn nếu người nộp đã thêm bước kiểm soát. */
function workflowTypeOf(finding: Finding): 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' {
  const configured = configuredWorkflowTypeOf(finding);
  return finding.routeWorkflowType ? strictestWorkflowType(configured, finding.routeWorkflowType) : configured;
}

/** Người được chọn làm người nhận phải nằm trong danh sách hợp lệ của bước; bỏ trống thì dùng mặc định. */
function requireEligibleRecipient(requestedUserId: string | undefined, eligible: UserProfile[]): string | undefined {
  if (!requestedUserId) return undefined;
  if (!eligible.some(candidate => candidate.id === requestedUserId)) {
    throw new HttpProblem(422, 'APPROVAL_ASSIGNEE_INELIGIBLE', 'Người nhận không phù hợp', 'Người nhận phải đang hoạt động, đúng vai trò và đúng phạm vi của bước phê duyệt, và chưa giữ bước nào khác của hồ sơ này.');
  }
  return requestedUserId;
}

/**
 * Sau khi lệnh duyệt đã tính xong trạng thái mới, ghi người nhận được chọn vào bước vừa mở. Việc
 * kiểm tra chạy trước khi hồ sơ bị sửa nên người nhận sai không để lại thay đổi nào.
 */
function pinChosenRecipient(next: Finding, requestedUserId: string | undefined, actor: UserProfile): void {
  const stage = approvalStageForStatus(next.workflowStatus);
  if (!stage) return;
  const eligible = eligibleRecipientsForStage(next, stage, actor.id, next.approvalRoute, appUsers);
  const chosen = requireEligibleRecipient(requestedUserId, eligible);
  if (chosen) next.approvalRoute = pinStageApprover(next.approvalRoute, stage, chosen, new Date().toISOString());
}

/** Tên người nhận hiện được ghim ở bước vừa mở, để dòng lịch sử cho biết hồ sơ đã chuyển cho ai. */
function recipientNote(next: Finding): string {
  const stage = approvalStageForStatus(next.workflowStatus);
  const route = next.approvalRoute;
  const userId = stage === 'BRANCH_CONTROLLER' ? route?.branchControllerUserId
    : stage === 'BRANCH_LEADER' ? route?.branchLeaderUserId
      : stage === 'INTERNAL_APPROVER' ? route?.internalApproverUserId : undefined;
  const name = appUsers.find(candidate => candidate.id === userId)?.fullName;
  return name ? ` Người nhận: ${name}.` : '';
}

/**
 * Kiểm lựa chọn của người nộp cho từng bước. Bước nào không thuộc tuyến của hồ sơ thì từ chối, và mỗi
 * người chọn phải đủ điều kiện theo đúng luật của chuyển bước: đúng vai trò, đúng phạm vi, không phải
 * người nộp và chưa giữ bước nào đứng trước trong cùng tuyến.
 */
function validateApproverSelections(
  finding: Finding,
  workflowType: 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER',
  actor: UserProfile,
  selections: ApproverSelectionsDTO,
): void {
  const stages = routeStagesFor(workflowType, Boolean(finding.isSpecialCase));
  let chosen: FindingApprovalRoute | undefined;
  const assignedAt = new Date().toISOString();
  for (const stage of stages) {
    const selected = selections[stage];
    if (!selected) continue;
    requireEligibleRecipient(selected, eligibleRecipientsForStage(finding, stage, actor.id, chosen, appUsers));
    chosen = pinStageApprover(chosen, stage, selected, assignedAt);
  }
}

app.get('/api/v1/findings/:id/submit-route-options', async (req: FastifyRequest<{ Params: { id: string } }>): Promise<SubmitRouteOptions> => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  if (!user.roles.includes('BRANCH_INPUT') || (finding.workflowStatus !== 'PENDING' && finding.workflowStatus !== 'REJECTED')) {
    return { steps: [], addableSteps: [], addedStages: [] };
  }
  const configuredType = configuredWorkflowTypeOf(finding);
  const isSpecialCase = Boolean(finding.isSpecialCase);
  const defaultNames = new Map(defaultWorkflowConfig(finding.channelId, 'THREE_TIER').stages.flatMap(step => {
    const stage = approvalStageForStatus(step.statusCode);
    return stage ? [[stage, step.stageName] as const] : [];
  }));
  const stageNames = new Map(buildFindingApprovalRoute(finding).steps.flatMap(step => {
    const stage = approvalStageForStatus(step.statusCode);
    return stage ? [[stage, step.stageName] as const] : [];
  }));
  const previous = finding.approvalRoute;
  const suggestedSoFar = new Set<string>();
  const describeStage = (stage: ApprovalAssignmentStage): SubmitRouteStep => {
    const eligible = eligibleRecipientsForStage(finding, stage, user.id, undefined, appUsers);
    const isHeadOffice = stage === 'INTERNAL_APPROVER';
    const pinned = pinnedApproverForStage(previous, stage);
    const suggested = eligible.find(candidate => candidate.id === pinned && !suggestedSoFar.has(candidate.id))
      ?? (isHeadOffice ? undefined : eligible.find(candidate => !suggestedSoFar.has(candidate.id)));
    if (suggested) suggestedSoFar.add(suggested.id);
    return {
      stage,
      stageName: stageNames.get(stage) ?? defaultNames.get(stage) ?? handoverStageLabels[stage],
      options: eligible.map(candidate => ({ id: candidate.id, fullName: candidate.fullName, department: candidate.department })),
      suggestedUserId: suggested?.id,
      allowSharedQueue: isHeadOffice,
    };
  };
  const baseStages = routeStagesFor(configuredType, isSpecialCase);
  const steps = baseStages.map(describeStage);
  const addableSteps = addableStagesFor(configuredType, isSpecialCase).map(describeStage);
  const addedStages = routeStagesFor(workflowTypeOf(finding), isSpecialCase).filter(stage => !baseStages.includes(stage));
  return { steps, addableSteps, addedStages };
});

app.get('/api/v1/findings/:id/next-approvers', async (req: FastifyRequest<{ Params: { id: string } }>): Promise<NextApprovalRecipients> => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  // Danh sách người nhận chỉ dành cho người đang được chuyển bước này; người khác chỉ xem được hồ sơ thì không cần biết ai là người duyệt kế tiếp.
  const forwardingRoles: Partial<Record<WorkflowStatus, UserRole>> = {
    PENDING: 'BRANCH_INPUT',
    REJECTED: 'BRANCH_INPUT',
    SUBMITTED_BRANCH: 'BRANCH_CONTROLLER',
    SUBMITTED_BRANCH_LEADER: 'BRANCH_LEADER',
  };
  const forwardingRole = forwardingRoles[finding.workflowStatus];
  if (!forwardingRole || !user.roles.includes(forwardingRole)) return { options: [], allowSharedQueue: false };
  const nextStatus = workflowService.nextStatusAfterForward(finding, workflowTypeOf(finding));
  const stage = nextStatus && approvalStageForStatus(nextStatus);
  if (!stage) return { options: [], allowSharedQueue: false };

  const eligible = eligibleRecipientsForStage(finding, stage, user.id, finding.approvalRoute, appUsers);
  const route = finding.approvalRoute;
  const pinnedUserId = stage === 'BRANCH_CONTROLLER' ? route?.branchControllerUserId
    : stage === 'BRANCH_LEADER' ? route?.branchLeaderUserId : route?.internalApproverUserId;
  const isHeadOffice = stage === 'INTERNAL_APPROVER';
  const suggestedUserId = eligible.some(candidate => candidate.id === pinnedUserId)
    ? pinnedUserId
    : isHeadOffice ? undefined : eligible[0]?.id;
  return {
    stage,
    options: eligible.map(candidate => ({ id: candidate.id, fullName: candidate.fullName, department: candidate.department })),
    suggestedUserId,
    allowSharedQueue: isHeadOffice,
  };
});

// Dấu sao thuộc về khách hàng trong một chi nhánh, không thuộc riêng từng mã lỗi.
// Chỉ đổi được khi toàn bộ mã lỗi của khách hàng vẫn ở bước chi nhánh; bật dấu sao cũng
// tự đưa khách hàng vào danh sách Theo dõi của chính người thao tác.
app.put('/api/v1/findings/:id/special-case', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  requireRoles(user, ['ADMIN', 'SUPERVISOR', 'INTERNAL_OFFICER', 'INTERNAL_APPROVER', 'BRANCH_INPUT']);
  const dto = SetFindingSpecialCaseSchema.parse(req.body);
  if (dto.expectedVersion !== finding.version) {
    throw new HttpProblem(409, 'VERSION_CONFLICT', 'Xung đột phiên bản', `Hồ sơ đã được cập nhật (version hiện tại: ${finding.version}, expected: ${dto.expectedVersion}). Hãy tải lại rồi đánh dấu.`);
  }
  // Dấu sao thuộc về cả khách hàng trong chi nhánh, nên khóa và áp dụng cho mọi hồ sơ của họ chứ không
  // chỉ phần người gọi nhìn thấy. Nếu không, người chỉ có phạm vi một phòng đổi được luồng duyệt của
  // những hồ sơ ở phòng khác đã nộp.
  const customerFindings = findings.filter(item => item.branchCode === finding.branchCode && item.cif === finding.cif);
  if (customerFindings.some(item => item.workflowStatus !== 'PENDING' && item.workflowStatus !== 'REJECTED')) {
    throw new HttpProblem(409, 'SPECIAL_CASE_LOCKED_AFTER_SUBMISSION', 'Dấu sao đã khóa', 'Chỉ đánh dấu trường hợp đặc biệt khi hồ sơ đang chờ khắc phục hoặc đã bị trả về.');
  }
  const now = new Date().toISOString();
  for (const customerFinding of customerFindings) {
    customerFinding.isSpecialCase = dto.isSpecialCase;
    customerFinding.version += 1;
    customerFinding.updatedAt = now;
    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: customerFinding.id,
      command: 'SET_SPECIAL_CASE',
      fromStatus: customerFinding.workflowStatus,
      toStatus: customerFinding.workflowStatus,
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      notes: dto.isSpecialCase
        ? 'Đánh dấu khách hàng là trường hợp đặc biệt: bổ sung bước Lãnh đạo chi nhánh phê duyệt bắt buộc trước khi lên Hội sở.'
        : 'Bỏ đánh dấu khách hàng là trường hợp đặc biệt: Kiểm soát chi nhánh chuyển thẳng lên Hội sở.',
      createdAt: now,
    });
  }
  if (dto.isSpecialCase) {
    await addWorkspaceTarget(workspaceWatchTargets, {
      targetType: 'CUSTOMER',
      branchCode: finding.branchCode,
      cif: finding.cif,
    }, user);
  }
  await persistLocalState();
  return {
    ...finding,
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history: workflowEvents.filter(event => event.findingId === finding.id),
  };
});

/**
 * Tuyến duyệt hiển thị của một hồ sơ, dựng từ phiên bản loại báo cáo đã ghim trên hồ sơ nên tên
 * bước đúng với cấu hình ở "Luồng phê duyệt". Bước Lãnh đạo chi nhánh luôn có ở luồng ba cấp và chỉ
 * có ở luồng hai cấp khi hồ sơ có dấu sao; quy tắc này nằm ở `nextStatusAfterForward`, hàm này phải khớp.
 */
function buildFindingApprovalRoute(finding: Finding): FindingApprovalRouteView {
  const pinnedVersion = reportChannelVersions.find(version => version.id === finding.channelVersionId);
  const configuredType = configuredWorkflowTypeOf(finding);
  const workflowType = workflowTypeOf(finding);
  // Bước người nộp thêm vào không có trong cấu hình loại báo cáo nên lấy tên bước mặc định của loại luồng chặt hơn.
  const configured = workflowType === configuredType
    ? pinnedVersion?.snapshot.workflowConfig?.stages
      ?? reportChannels.find(channel => channel.id === finding.channelId)?.workflowConfig?.stages
      ?? defaultWorkflowConfig(finding.channelId, workflowType).stages
    : defaultWorkflowConfig(finding.channelId, workflowType).stages;

  const leaderApplies = workflowType === 'THREE_TIER'
    || (workflowType === 'TWO_TIER' && Boolean(finding.approvalRoute?.requiresBranchLeaderApproval || finding.isSpecialCase));
  const leaderStage = configured.find(stage => stage.statusCode === 'SUBMITTED_BRANCH_LEADER')
    ?? defaultWorkflowConfig(finding.channelId, 'THREE_TIER').stages.find(stage => stage.statusCode === 'SUBMITTED_BRANCH_LEADER')!;

  // A two-tier configuration has no leader stage of its own, so a starred finding needs one spliced
  // in ahead of head office; a three-tier one already has it in the configured order.
  const ordered = configured.filter(stage => stage.statusCode !== 'SUBMITTED_BRANCH_LEADER');
  const stages = leaderApplies
    ? [
      ...ordered.slice(0, Math.max(1, ordered.findIndex(stage => stage.statusCode === 'SUBMITTED_INTERNAL'))),
      leaderStage,
      ...ordered.slice(Math.max(1, ordered.findIndex(stage => stage.statusCode === 'SUBMITTED_INTERNAL'))),
    ]
    : ordered;

  const nameOf = (userId?: string): string | undefined => appUsers.find(candidate => candidate.id === userId)?.fullName;
  const assigneeFor = (statusCode: WorkflowStatus): string | undefined => {
    if (statusCode === 'SUBMITTED_BRANCH') return nameOf(finding.approvalRoute?.branchControllerUserId);
    if (statusCode === 'SUBMITTED_BRANCH_LEADER') return nameOf(finding.approvalRoute?.branchLeaderUserId);
    if (statusCode === 'SUBMITTED_INTERNAL') return nameOf(finding.approvalRoute?.internalApproverUserId);
    return undefined;
  };

  const history = workflowEvents.filter(event => event.findingId === finding.id);
  const isClosed = finding.workflowStatus === 'WAIVED_RESOLVED';
  const isReturned = finding.workflowStatus === 'REJECTED';
  // A returned finding is back in the branch's hands, which is the first step of the route.
  const activeStatus: WorkflowStatus = isReturned ? stages[0].statusCode : finding.workflowStatus;
  const activeIndex = stages.findIndex(stage => stage.statusCode === activeStatus);

  const steps: FindingApprovalStep[] = stages.map((stage, index) => {
    const completion = [...history].reverse().find(event => event.fromStatus === stage.statusCode && event.toStatus !== 'REJECTED');
    const state: FindingApprovalStep['state'] = isClosed || (activeIndex >= 0 && index < activeIndex)
      ? 'DONE'
      : index === activeIndex ? 'CURRENT' : 'UPCOMING';
    return {
      stageId: stage.stageId,
      stageName: stage.stageName,
      statusCode: stage.statusCode,
      allowedRoles: stage.allowedRoles,
      assigneeName: assigneeFor(stage.statusCode),
      state,
      conditional: stage.statusCode === 'SUBMITTED_BRANCH_LEADER' && workflowType !== 'THREE_TIER',
      completedAt: state === 'DONE' ? completion?.createdAt : undefined,
      completedByName: state === 'DONE' ? completion?.actorName : undefined,
    };
  });

  return {
    findingId: finding.id,
    workflowType,
    isSpecialCase: Boolean(finding.isSpecialCase),
    isClosed,
    returnedFromStageName: isReturned
      ? stages.find(stage => stage.statusCode === history.filter(event => event.toStatus === 'REJECTED').at(-1)?.fromStatus)?.stageName
      : undefined,
    currentStepIndex: isClosed ? -1 : activeIndex,
    steps,
  };
}

app.get('/api/v1/findings/:id/approval-route', async (req: FastifyRequest<{ Params: { id: string } }>) => {
  const user = getCurrentUser(req);
  return buildFindingApprovalRoute(getScopedFindingOrThrow(req.params.id, user));
});

/**
 * Giao lại đúng bước đang chờ phê duyệt. Tuyến không được sửa lặng lẽ qua DTO finding chung:
 * thay đổi phải có version, lý do và event kiểm toán, đồng thời không thể giao lại cho người nộp.
 */
app.post('/api/v1/findings/:id/approval-route/reassign', async (req: FastifyRequest<{
  Params: { id: string };
  Body: unknown;
}>) => {
  const actor = getCurrentUser(req);
  requireAdmin(actor);
  const dto = ReassignApprovalRouteSchema.parse(req.body);
  const finding = getScopedFindingOrThrow(req.params.id, actor);
  const route = finding.approvalRoute;
  if (!route) {
    throw new HttpProblem(409, 'APPROVAL_ROUTE_NOT_ASSIGNED', 'Chưa có tuyến duyệt', 'Chỉ giao lại hồ sơ đã được nộp và có tuyến duyệt cố định.');
  }
  if (finding.workflowStatus === 'WAIVED_RESOLVED') {
    throw new HttpProblem(409, 'FINDING_IS_TERMINAL', 'Hồ sơ đã kết thúc', 'Không thể giao lại tuyến duyệt của hồ sơ đã kết thúc.');
  }
  if (finding.version !== dto.expectedVersion) {
    throw new HttpProblem(409, 'VERSION_CONFLICT', 'Dữ liệu đã thay đổi', 'Hồ sơ vừa được cập nhật. Hãy tải lại rồi giao lại theo phiên bản mới.');
  }

  const activeStageByStatus: Partial<Record<WorkflowStatus, ApprovalAssignmentStage>> = {
    SUBMITTED_BRANCH: 'BRANCH_CONTROLLER',
    SUBMITTED_BRANCH_LEADER: 'BRANCH_LEADER',
    SUBMITTED_INTERNAL: 'INTERNAL_APPROVER',
  };
  const activeStage = activeStageByStatus[finding.workflowStatus];
  if (!activeStage || activeStage !== dto.stage) {
    throw new HttpProblem(409, 'APPROVAL_REASSIGNMENT_STAGE_INVALID', 'Bước giao lại không hợp lệ', 'Chỉ được giao lại đúng bước phê duyệt đang chờ xử lý.');
  }
  if (dto.stage === 'BRANCH_LEADER' && !route.requiresBranchLeaderApproval) {
    throw new HttpProblem(409, 'APPROVAL_REASSIGNMENT_STAGE_INVALID', 'Bước giao lại không hợp lệ', 'Hồ sơ này không có bước Lãnh đạo chi nhánh.');
  }

  const now = new Date().toISOString();
  if (dto.validUntil && Date.parse(dto.validUntil) <= Date.parse(now)) {
    throw new HttpProblem(422, 'APPROVAL_ASSIGNMENT_EXPIRY_INVALID', 'Thời hạn giao việc không hợp lệ', 'Thời hạn giao việc phải nằm sau thời điểm giao lại tuyến duyệt.');
  }

  // Cùng luật với bàn giao hàng loạt: loại người nộp, người đang giữ bước này và người đã giữ bước đứng trước.
  const eligible = eligibleRecipientsForStage(finding, dto.stage, pinnedApproverForStage(route, dto.stage) ?? '', route, appUsers);
  const assignee = eligible.find(candidate => candidate.id === dto.assigneeUserId);
  if (!assignee) {
    throw new HttpProblem(422, 'APPROVAL_ASSIGNEE_INELIGIBLE', 'Người nhận không phù hợp', 'Người nhận phải đang hoạt động, đúng vai trò và đúng phạm vi của bước phê duyệt.');
  }
  if (assignee.id === route.assignedByUserId) {
    throw new HttpProblem(409, 'APPROVAL_SELF_ASSIGNMENT_FORBIDDEN', 'Không thể tự duyệt', 'Không thể giao bước duyệt cho chính người đã nộp hồ sơ.');
  }

  finding.approvalRoute = reassignApprovalStage(route, dto.stage, assignee.id, {
    actorUserId: actor.id,
    reason: dto.reason,
    assignedAt: now,
    validUntil: dto.validUntil,
  });
  finding.version += 1;
  finding.updatedAt = now;
  const assignmentEventId = `evt-${crypto.randomUUID()}`;
  const assignment = finding.approvalRoute.assignmentHistory?.at(-1);
  if (!assignment) throw new Error('APPROVAL_ASSIGNMENT_HISTORY_MISSING');
  recordWorkflowEvent({
    id: assignmentEventId,
    findingId: finding.id,
    command: 'SET_APPROVAL_ROUTE',
    fromStatus: finding.workflowStatus,
    toStatus: finding.workflowStatus,
    actorUserId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.primaryRole,
    notes: `Giao lại ${dto.stage} cho ${assignee.fullName}: ${dto.reason}`,
    createdAt: now,
  });
  await persistLocalState({
    approvalAssignmentHistory: [{ eventId: assignmentEventId, findingId: finding.id, assignment }],
  });
  return finding;
});

app.post('/api/v1/findings/:id/actions/submit-branch', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = SubmitBranchCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;

  try {
    if (dto.expectedVersion !== finding.version) {
      throw new HttpProblem(409, 'VERSION_CONFLICT', 'Xung đột phiên bản', `Hồ sơ đã được cập nhật bởi người khác (version hiện tại: ${finding.version}, expected: ${dto.expectedVersion}).`);
    }
    const configuredType = configuredWorkflowTypeOf(finding);
    const selections = dto.approverSelections ?? {};
    // Người nộp chỉ thêm được bước kiểm soát, không bỏ được bước loại báo cáo đã bắt buộc.
    const workflowType = submitWorkflowType(configuredType, selections);
    // Kiểm tra bằng chứng trước để chi nhánh gặp lỗi này đầu tiên.
    requireAvailableEvidence(finding);
    validateApproverSelections(finding, workflowType, user, selections);
    // Không chọn người nhận thì lấy người mặc định. Dấu sao quyết định có bước Lãnh đạo chi nhánh hay không.
    if (workflowType !== 'ONE_TIER') {
      const controllerUserId = selections.BRANCH_CONTROLLER ?? requireEligibleRecipient(
        dto.nextApproverUserId,
        eligibleRecipientsForStage(finding, 'BRANCH_CONTROLLER', user.id, undefined, appUsers),
      );
      const approvalRoute = resolveApprovalRoute(finding, workflowType, user, appUsers, new Date().toISOString(), {
        controllerUserId,
        leaderUserId: selections.BRANCH_LEADER,
        internalApproverUserId: selections.INTERNAL_APPROVER,
        previous: finding.approvalRoute,
      });
      if (!approvalRoute) {
        throw new HttpProblem(409, 'APPROVAL_ROUTE_UNRESOLVED', 'Chưa xác định được tuyến duyệt', 'Chi nhánh chưa có người kiểm soát hoặc lãnh đạo phù hợp để nhận hồ sơ. Hãy bổ sung người phụ trách trước khi nộp.');
      }
      finding.approvalRoute = approvalRoute;
    }
    const updated = workflowService.executeSubmitBranch(finding, dto, user, workflowType);
    if (workflowType === 'ONE_TIER') {
      const headOfficeUserId = selections.INTERNAL_APPROVER ?? requireEligibleRecipient(
        dto.nextApproverUserId,
        eligibleRecipientsForStage(finding, 'INTERNAL_APPROVER', user.id, undefined, appUsers),
      );
      if (headOfficeUserId) {
        updated.approvalRoute = {
          ...pinStageApprover(finding.approvalRoute, 'INTERNAL_APPROVER', headOfficeUserId, new Date().toISOString()),
          assignedByUserId: user.id,
        };
      }
    }
    updated.routeWorkflowType = workflowType !== configuredType ? workflowType : undefined;
    Object.assign(finding, updated);

    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'SUBMIT_BRANCH',
      fromStatus,
      toStatus: updated.workflowStatus,
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      notes: `${dto.resolutionNotes}${recipientNote(updated)}`,
      createdAt: new Date().toISOString(),
    });

    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

// 2. Kiểm soát chi nhánh đồng ý xử lý lỗi
app.post('/api/v1/findings/:id/actions/branch-control-approve', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = BranchControlApproveCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;

  try {
    const updated = workflowService.executeBranchControlApprove(finding, dto, user);
    requireAvailableEvidence(finding);
    requireAllSubItemsAccepted(finding);
    pinChosenRecipient(updated, dto.nextApproverUserId, user);
    Object.assign(finding, updated);

    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'BRANCH_CONTROL_APPROVE',
      fromStatus,
      toStatus: updated.workflowStatus,
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      notes: `${dto.notes || 'Kiểm soát chi nhánh đồng ý hồ sơ khắc phục.'}${recipientNote(updated)}`,
      createdAt: new Date().toISOString(),
    });

    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

// 3. Kiểm soát chi nhánh chuyển trả hồ sơ
app.post('/api/v1/findings/:id/actions/branch-control-reject', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = BranchControlRejectCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;

  try {
    const updated = workflowService.executeBranchControlReject(finding, dto, user);
    Object.assign(finding, updated);

    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'BRANCH_CONTROL_REJECT',
      fromStatus,
      toStatus: 'REJECTED',
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      rejectionReason: dto.reason,
      rejectedFromStage: 'BRANCH_CONTROL_REVIEW',
      createdAt: new Date().toISOString(),
    });

    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

// 4. Lãnh đạo chi nhánh phê duyệt hoặc chuyển trả theo tuyến đã chọn
app.post('/api/v1/findings/:id/actions/branch-leader-approve', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = BranchLeaderApproveCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;
  try {
    const updated = workflowService.executeBranchLeaderApprove(finding, dto, user);
    requireAvailableEvidence(finding);
    requireAllSubItemsAccepted(finding);
    pinChosenRecipient(updated, dto.nextApproverUserId, user);
    Object.assign(finding, updated);
    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'BRANCH_LEADER_APPROVE',
      fromStatus,
      toStatus: updated.workflowStatus,
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      notes: `${dto.notes || 'Lãnh đạo chi nhánh đồng ý chuyển hồ sơ lên Khối Nội Bộ.'}${recipientNote(updated)}`,
      createdAt: new Date().toISOString(),
    });
    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

app.post('/api/v1/findings/:id/actions/branch-leader-reject', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = BranchLeaderRejectCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;
  try {
    const updated = workflowService.executeBranchLeaderReject(finding, dto, user);
    Object.assign(finding, updated);
    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'BRANCH_LEADER_REJECT',
      fromStatus,
      toStatus: updated.workflowStatus,
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      rejectionReason: dto.reason,
      rejectedFromStage: 'BRANCH_LEADER_REVIEW',
      createdAt: new Date().toISOString(),
    });
    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

// 5. Internal Waive (Khối Nội Bộ Phê duyệt bỏ lỗi - Terminal state)
app.post('/api/v1/findings/:id/actions/internal-waive', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = InternalWaiveCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;

  try {
    const updated = workflowService.executeInternalWaive(finding, dto, user);
    requireAvailableEvidence(finding);
    requireAllSubItemsAccepted(finding);
    Object.assign(finding, updated);

    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'INTERNAL_WAIVE',
      fromStatus,
      toStatus: 'WAIVED_RESOLVED',
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      notes: `Số công văn chấp thuận bỏ lỗi: ${dto.decisionNumber}. ${dto.notes || ''}`,
      createdAt: new Date().toISOString(),
    });

    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

// 5. Internal Reject (Khối Nội Bộ Từ chối bỏ lỗi)
app.post('/api/v1/findings/:id/actions/internal-reject', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.id, user);
  const dto = InternalRejectCommandSchema.parse(req.body);
  const idempotency = await idempotencyContext(req, user, dto);
  if (idempotency.replay) return idempotency.replay;
  const fromStatus = finding.workflowStatus;

  try {
    const updated = workflowService.executeInternalReject(finding, dto, user);
    Object.assign(finding, updated);

    recordWorkflowEvent({
      id: `evt-${crypto.randomUUID()}`,
      findingId: finding.id,
      command: 'INTERNAL_REJECT',
      fromStatus,
      toStatus: 'REJECTED',
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      rejectionReason: dto.reason,
      rejectedFromStage: 'INTERNAL_REVIEW',
      createdAt: new Date().toISOString(),
    });

    const response = withAllowedActions(finding, user);
    await persistLocalState({ completeIdempotency: { context: idempotency, response } });
    return response;
  } catch (err) {
    throw workflowErrorToProblem(err);
  }
});

// ----------------------------------------------------
// EVIDENCE & GOOGLE DRIVE API
// ----------------------------------------------------

function evidenceFolderPath(finding: Finding): string {
  const campaign = auditCampaigns.find(item => item.id === finding.campaignId);
  if (campaign?.driveProvisionStatus === 'READY' && campaign.driveRootFolderId) {
    return googleDriveService.generateCampaignEvidenceFolderPath({
      cif: finding.cif,
      customerName: finding.customerName,
      errorCode: finding.errorCode,
    });
  }
  return googleDriveService.generateFolderPath({
    campaignCode: campaign?.code,
    channelCode: finding.channelCode,
    year: Number((finding.auditDate || finding.createdAt).slice(0, 4)) || new Date().getFullYear(),
    clusterName: finding.clusterName,
    branchCode: finding.branchCode,
    cif: finding.cif,
    customerName: finding.customerName,
    errorCode: finding.errorCode,
  });
}

function requireProvisionedCampaignDriveRootFolderId(finding: Finding): string {
  const campaign = auditCampaigns.find(item => item.id === finding.campaignId);
  if (!campaign || campaign.driveProvisionStatus !== 'READY' || !campaign.driveRootFolderId) {
    throw new HttpProblem(409, 'CAMPAIGN_DRIVE_NOT_READY', 'Kho chuyên đề chưa sẵn sàng', 'Quản trị viên phải tạo kho dữ liệu Drive cho chuyên đề trước khi tải minh chứng.');
  }
  return campaign.driveRootFolderId;
}

function requireEvidenceUploadAccess(req: FastifyRequest, findingId: string): { user: UserProfile; finding: Finding } {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(findingId, user);
  requireRoles(user, ['BRANCH_INPUT']);
  if (!canManageEvidenceAtBranch(finding.workflowStatus)) throw new HttpProblem(409, 'EVIDENCE_LOCKED_AFTER_SUBMISSION', 'Tài liệu đã khóa', 'Chỉ được thay đổi tài liệu khi hồ sơ đang ở bước chi nhánh xử lý.');
  return { user, finding };
}

function registerEvidence(finding: Finding, user: UserProfile, uploadResult: { driveFileId: string; driveUrl: string; sha256Checksum: string; fileSize: number; mimeType: string }, fileName: string): EvidenceObject {
  const duplicate = evidences.find(item => item.findingId === finding.id && item.driveFileId === uploadResult.driveFileId && item.status !== 'REVOKED');
  if (duplicate) return duplicate;
  const now = new Date().toISOString();
  const scan = initialEvidenceScanDisposition();
  const evidence: EvidenceObject = {
    id: `evi-${crypto.randomUUID()}`, findingId: finding.id, fileName, fileSize: uploadResult.fileSize, mimeType: uploadResult.mimeType,
    driveFileId: uploadResult.driveFileId, driveUrl: uploadResult.driveUrl, sha256Checksum: uploadResult.sha256Checksum,
    status: scan.status, uploadedByUserId: user.id, uploadedByName: user.fullName, uploadedByRole: user.primaryRole,
    versionNumber: 1, createdAt: now, updatedAt: now, ...(scan.notes ? { notes: scan.notes } : {}),
  };
  evidences.push(evidence);
  finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
  return evidence;
}

function evidenceScanOutboxEvent(evidence: EvidenceObject): EnqueueOutboxEvent | undefined {
  if (evidence.status !== 'QUARANTINED') return undefined;
  return {
    eventType: 'EVIDENCE_SCAN_REQUEST',
    aggregateType: 'EVIDENCE',
    aggregateId: evidence.id,
    payload: {
      evidenceId: evidence.id,
      driveFileId: evidence.driveFileId,
      sha256Checksum: evidence.sha256Checksum,
      fileName: evidence.fileName,
      mimeType: evidence.mimeType,
    },
    dedupeKey: `evidence-scan:${evidence.id}:${evidence.sha256Checksum}`,
  };
}

function scannerCallbackToken(): string | undefined {
  return process.env.EVIDENCE_SCANNER_CALLBACK_TOKEN
    ?? (process.env.NODE_ENV === 'test' ? 'test-evidence-scanner-callback-token' : undefined);
}

function requireEvidenceScannerCallback(request: FastifyRequest): void {
  const expectedValue = scannerCallbackToken();
  if (!expectedValue) {
    throw new HttpProblem(503, 'EVIDENCE_SCANNER_NOT_CONFIGURED', 'Dịch vụ quét chưa sẵn sàng', 'Máy chủ chưa có EVIDENCE_SCANNER_CALLBACK_TOKEN.');
  }
  const expected = Buffer.from(expectedValue, 'utf8');
  const received = Buffer.from(String(request.headers['x-evidence-scanner-token'] ?? ''), 'utf8');
  if (expected.length === 0 || expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    throw new HttpProblem(401, 'EVIDENCE_SCANNER_CALLBACK_UNAUTHORIZED', 'Không thể xác thực scanner', 'Callback scanner không có mã xác thực hợp lệ.');
  }
}

function evidenceOrphanRetentionMs(): number {
  const configuredHours = Number(process.env.EVIDENCE_ORPHAN_RETENTION_HOURS ?? '24');
  const hours = Number.isFinite(configuredHours)
    ? Math.min(168, Math.max(1, Math.floor(configuredHours)))
    : 24;
  return hours * 60 * 60 * 1_000;
}

/**
 * Đưa tệp của minh chứng đã thu hồi vào vùng cách ly. Không ném lỗi: bản ghi đã thu hồi là sự thật
 * nghiệp vụ, còn việc dời tệp có thể thử lại bằng `sweepRevokedEvidenceQuarantine`.
 */
async function quarantineRevokedEvidenceFile(evidence: EvidenceObject): Promise<boolean> {
  try {
    await googleDriveService.quarantineEvidenceFile(evidence.driveFileId);
    evidence.storageQuarantinedAt = new Date().toISOString();
    return true;
  } catch (error) {
    app.log.warn({ err: error, evidenceId: evidence.id }, 'Chưa cách ly được tệp của minh chứng đã thu hồi; sẽ thử lại ở lượt bảo trì sau.');
    return false;
  }
}

async function sweepRevokedEvidenceQuarantine(): Promise<{ pendingCount: number; quarantinedCount: number; failedCount: number }> {
  const pending = evidences.filter(evidence => evidence.status === 'REVOKED' && !evidence.storageQuarantinedAt);
  let quarantinedCount = 0;
  for (const evidence of pending) {
    if (await quarantineRevokedEvidenceFile(evidence)) quarantinedCount += 1;
  }
  if (quarantinedCount > 0) await persistLocalState();
  return { pendingCount: pending.length, quarantinedCount, failedCount: pending.length - quarantinedCount };
}

async function cleanupExpiredEvidenceUploads(asOf = new Date()): Promise<{ expiredCount: number; deletedCount: number; alreadyRegisteredCount: number; failedCount: number }> {
  const expired = pendingEvidenceUploads.filter(upload => {
    const expiresAt = Date.parse(upload.expiresAt);
    return !Number.isFinite(expiresAt) || expiresAt <= asOf.getTime();
  });
  let deletedCount = 0;
  let alreadyRegisteredCount = 0;
  let failedCount = 0;

  for (const upload of expired) {
    if (evidences.some(evidence => evidence.driveFileId === upload.driveFileId)) {
      pendingEvidenceUploads = pendingEvidenceUploads.filter(candidate => candidate.id !== upload.id);
      alreadyRegisteredCount += 1;
      continue;
    }
    try {
      await googleDriveService.deleteEvidenceFile(upload.driveFileId);
      pendingEvidenceUploads = pendingEvidenceUploads.filter(candidate => candidate.id !== upload.id);
      deletedCount += 1;
    } catch (error) {
      failedCount += 1;
      app.log.warn({ error, uploadId: upload.id, findingId: upload.findingId }, 'Không thể dọn tệp Drive tải dở; sẽ thử lại ở lượt cron sau.');
    }
  }
  if (deletedCount > 0 || alreadyRegisteredCount > 0) await persistLocalState();
  return { expiredCount: expired.length, deletedCount, alreadyRegisteredCount, failedCount };
}

app.post('/api/v1/findings/:id/evidence/upload-session', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);
  const dto = CreateEvidenceUploadSessionSchema.parse(req.body);
  const fileName = googleDriveService.validateUploadMetadata(dto.fileName, dto.mimeType, dto.fileSize);
  const storageStatus = await googleDriveService.getStorageStatus();
  if (storageStatus.mode !== 'google-drive') return { uploadMode: 'local' as const };
  const session = await googleDriveService.createResumableUploadSession({ ...dto, fileName, folderPath: evidenceFolderPath(finding), rootFolderId: requireProvisionedCampaignDriveRootFolderId(finding), findingId: finding.id });
  const createdAt = new Date();
  const pendingUpload: PendingEvidenceUpload = {
    id: crypto.randomUUID(),
    findingId: finding.id,
    driveFileId: session.driveFileId,
    fileName,
    mimeType: dto.mimeType,
    fileSize: dto.fileSize,
    sha256Checksum: dto.sha256Checksum,
    uploadedByUserId: user.id,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + evidenceOrphanRetentionMs()).toISOString(),
  };
  pendingEvidenceUploads.push(pendingUpload);
  try {
    await persistLocalState();
  } catch (error) {
    pendingEvidenceUploads = pendingEvidenceUploads.filter(upload => upload.id !== pendingUpload.id);
    await googleDriveService.deleteEvidenceFile(session.driveFileId).catch(() => undefined);
    throw error;
  }
  return { ...session, expiresAt: pendingUpload.expiresAt };
});

app.post('/api/v1/findings/:id/evidence/complete', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);
  const dto = CompleteEvidenceDirectUploadSchema.parse(req.body);
  const fileName = googleDriveService.validateUploadMetadata(dto.fileName, dto.mimeType, dto.fileSize);
  const pendingUpload = pendingEvidenceUploads.find(upload => (
    upload.findingId === finding.id
    && upload.driveFileId === dto.driveFileId
    && upload.fileName === fileName
    && upload.mimeType === dto.mimeType
    && upload.fileSize === dto.fileSize
    && upload.sha256Checksum === dto.sha256Checksum
    && upload.uploadedByUserId === user.id
  ));
  if (!pendingUpload) {
    throw new HttpProblem(409, 'EVIDENCE_UPLOAD_SESSION_INVALID', 'Phiên tải minh chứng không hợp lệ', 'Tệp phải được hoàn tất bởi đúng người đã tạo phiên tải cho hồ sơ này.');
  }
  const expiresAt = Date.parse(pendingUpload.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new HttpProblem(409, 'EVIDENCE_UPLOAD_SESSION_EXPIRED', 'Phiên tải minh chứng đã hết hạn', 'Hãy tạo phiên tải mới; tệp tải dở sẽ được cron dọn theo chính sách lưu giữ.');
  }
  const uploadResult = await googleDriveService.completeResumableUpload({ ...dto, fileName, folderPath: evidenceFolderPath(finding), rootFolderId: requireProvisionedCampaignDriveRootFolderId(finding), findingId: finding.id });
  await googleDriveService.verifyCompletedEvidenceContent({
    driveFileId: uploadResult.driveFileId,
    fileName,
    mimeType: dto.mimeType,
    sha256Checksum: dto.sha256Checksum,
  });
  const evidence = registerEvidence(finding, user, uploadResult, fileName);
  pendingEvidenceUploads = pendingEvidenceUploads.filter(upload => upload.id !== pendingUpload.id);
  const scanEvent = evidenceScanOutboxEvent(evidence);
  await persistLocalState({ ...(scanEvent ? { outboxEvents: [scanEvent] } : {}) });
  return evidence;
});

app.post('/api/v1/findings/:id/evidence', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);

  const data = await req.file();
  if (!data) {
    throw new HttpProblem(422, 'EVIDENCE_REQUIRED', 'Thiếu tệp minh chứng', 'Yêu cầu phải chứa một tệp multipart.');
  }

  const buffer = await data.toBuffer();
  const safeFileName = googleDriveService.validateUploadMetadata(data.filename, data.mimetype, buffer.length);
  validateEvidenceContent(buffer, safeFileName, data.mimetype);
  const folderPath = evidenceFolderPath(finding);

  const uploadResult = await googleDriveService.uploadEvidenceFile({
    fileName: safeFileName,
    fileBuffer: buffer,
    mimeType: data.mimetype,
    folderPath,
    findingId: finding.id,
  });

  const newEvidence = registerEvidence(finding, user, uploadResult, safeFileName);
  const scanEvent = evidenceScanOutboxEvent(newEvidence);
  await persistLocalState({ ...(scanEvent ? { outboxEvents: [scanEvent] } : {}) });

  return newEvidence;
});

app.post('/api/v1/internal/evidence-scans/:id/complete', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  requireEvidenceScannerCallback(req);
  const dto = CompleteEvidenceScanSchema.parse(req.body);
  const evidence = evidences.find(item => item.id === req.params.id);
  if (!evidence) throw new HttpProblem(404, 'EVIDENCE_NOT_FOUND', 'Không tìm thấy minh chứng', 'Scanner gửi kết quả cho minh chứng không tồn tại.');
  if (evidence.sha256Checksum !== dto.sha256Checksum) {
    throw new HttpProblem(409, 'EVIDENCE_SCAN_CHECKSUM_MISMATCH', 'Kết quả quét không khớp', 'Checksum scanner trả về không khớp phiên bản minh chứng đang chờ.');
  }
  const targetStatus = dto.verdict === 'CLEAN' ? 'AVAILABLE' : 'REJECTED';
  if (evidence.status !== 'QUARANTINED' && evidence.status !== 'SCANNING') {
    if (evidence.status === targetStatus) return { id: evidence.id, status: evidence.status };
    throw new HttpProblem(409, 'EVIDENCE_SCAN_STATE_CONFLICT', 'Minh chứng không còn chờ quét', 'Kết quả scanner trễ không được phép ghi đè trạng thái hiện tại.');
  }
  const completedAt = new Date().toISOString();
  evidence.status = targetStatus;
  evidence.notes = dto.detail ?? (targetStatus === 'AVAILABLE' ? 'Scanner đã xác nhận tệp an toàn.' : 'Scanner từ chối tệp minh chứng.');
  evidence.scanResult = {
    verdict: dto.verdict,
    scannedAt: completedAt,
    ...(dto.provider ? { provider: dto.provider } : {}),
    ...(dto.scanReference ? { scanReference: dto.scanReference } : {}),
    ...(dto.detail ? { detail: dto.detail } : {}),
  };
  evidence.updatedAt = completedAt;
  const finding = findings.find(item => item.id === evidence.findingId);
  if (finding) {
    finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
    finding.updatedAt = completedAt;
  }
  await persistLocalState();
  return { id: evidence.id, status: evidence.status };
});

app.delete('/api/v1/findings/:findingId/evidence/:evidenceId', async (req: FastifyRequest<{
  Params: { findingId: string; evidenceId: string };
  Body: unknown;
}>, reply) => {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(req.params.findingId, user);
  requireRoles(user, ['BRANCH_INPUT']);
  if (!canManageEvidenceAtBranch(finding.workflowStatus)) {
    throw new HttpProblem(409, 'EVIDENCE_LOCKED_AFTER_SUBMISSION', 'Tài liệu đã khóa', 'Chỉ được thay đổi tài liệu khi hồ sơ đang ở bước chi nhánh xử lý.');
  }

  const dto = RevokeEvidenceSchema.parse(req.body);
  const evidence = evidences.find(item => (
    item.id === req.params.evidenceId
    && item.findingId === finding.id
    && item.status !== 'REVOKED'
  ));
  if (!evidence) {
    throw new HttpProblem(404, 'EVIDENCE_NOT_FOUND', 'Không tìm thấy tài liệu', 'Tài liệu không tồn tại hoặc đã được thu hồi.');
  }

  const revokedAt = new Date().toISOString();
  evidence.status = 'REVOKED';
  evidence.revokedAt = revokedAt;
  evidence.revokedReason = dto.reason;
  evidence.revokedByUserId = user.id;
  evidence.updatedAt = revokedAt;
  finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
  finding.updatedAt = revokedAt;
  // Thu hồi có hiệu lực ngay trong hồ sơ; chuyển tệp thất bại thì ghi nhận chưa cách ly và cron thử lại.
  await quarantineRevokedEvidenceFile(evidence);
  await persistLocalState();

  return reply.code(204).send();
});

// Evidence: Proxy stream content
app.get('/api/v1/evidence/:driveFileId/content', async (req: FastifyRequest<{ Params: { driveFileId: string } }>, reply) => {
  const user = getCurrentUser(req);
  const evidence = evidences.find(item => item.driveFileId === req.params.driveFileId && item.status === 'AVAILABLE');
  if (!evidence) {
    throw new HttpProblem(404, 'EVIDENCE_NOT_FOUND', 'Không tìm thấy minh chứng', 'Minh chứng không tồn tại hoặc đã bị thu hồi.');
  }
  getScopedFindingOrThrow(evidence.findingId, user);
  if (googleDriveService.usesGoogleDriveStorage()) {
    try {
      await googleDriveService.verifyCompletedEvidenceContent({
        driveFileId: evidence.driveFileId,
        fileName: evidence.fileName,
        mimeType: evidence.mimeType,
        sha256Checksum: evidence.sha256Checksum,
      });
    } catch (error) {
      if (error instanceof HttpProblem && ['EVIDENCE_CHECKSUM_MISMATCH', 'EVIDENCE_SIGNATURE_INVALID'].includes(error.code ?? '')) {
        const rejectedAt = new Date().toISOString();
        evidence.status = 'REJECTED';
        evidence.notes = 'Nội dung nguồn không còn khớp bản minh chứng đã được xác minh.';
        evidence.updatedAt = rejectedAt;
        const finding = findings.find(item => item.id === evidence.findingId);
        if (finding) {
          finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
          finding.updatedAt = rejectedAt;
        }
        await persistLocalState();
      }
      throw error;
    }
  }
  const result = await googleDriveService.getFileContentStream(req.params.driveFileId);
  if (!result) {
    throw new HttpProblem(404, 'EVIDENCE_CONTENT_NOT_FOUND', 'Không tìm thấy nội dung minh chứng', 'Metadata tồn tại nhưng nội dung tệp hiện không khả dụng.');
  }

  /**
   * Kiểu nội dung lấy từ bản ghi minh chứng đã qua validateUploadMetadata, KHÔNG lấy từ metadata
   * mà kho trả về. Thư mục Drive được chia sẻ cho người thật qua SYNC_CAMPAIGN_ACL, nên ai có
   * quyền ghi trên Drive đều có thể thay tệp bằng HTML; phục vụ nguyên kiểu do kho khai báo sẽ
   * biến một tệp minh chứng thành script chạy trên chính origin của ứng dụng. nosniff chặn nốt
   * đường trình duyệt tự đoán kiểu, và chỉ PDF/ảnh mới được mở inline.
   */
  const mimeType = evidence.mimeType;
  const fileName = evidence.fileName || result.fileName;
  reply.header('Content-Disposition', isInlineSafeMimeType(mimeType)
    ? buildInlineContentDisposition(fileName)
    : buildAttachmentContentDisposition(fileName));
  reply.header('Content-Type', mimeType);
  reply.header('X-Content-Type-Options', 'nosniff');

  recordUserSecurityEvent(req, user, {
    type: 'DATA_EVIDENCE_DOWNLOADED',
    outcome: 'SUCCESS',
    subject: evidence.findingId,
    detail: `Xem/tải minh chứng ${fileName} của hồ sơ ${evidence.findingId}.`,
  });
  // Endpoint này không đổi dữ liệu nghiệp vụ, chỉ để lại dấu vết. Ghi thẳng vào sổ an ninh thay vì
  // ghi đè cả snapshot — trước đây chỉ xem một tệp minh chứng cũng phải trả giá của một lượt ghi
  // toàn bộ state, và cái giá đó lớn dần theo số hồ sơ trong hệ thống.
  await flushSecurityEvents();

  return reply.send(result.stream);
});

// ----------------------------------------------------
// DASHBOARDS API
// ----------------------------------------------------

/**
 * Thẻ số tổng quan, ở hai chế độ.
 *
 * Không kèm tham số: toàn bộ phạm vi dữ liệu của người đang đăng nhập — cán bộ nội bộ thấy phần
 * mình phụ trách, đầu mối chi nhánh thấy chi nhánh mình, cán bộ QLKH thấy khách hàng mình quản lý.
 * Đây là con số "của tôi", không phụ thuộc màn hình đang mở.
 *
 * Có kèm tham số (chuyên đề, kênh, chi nhánh, khoảng ngày...): đúng tập hồ sơ mà lần tìm kiếm vừa
 * rồi trả về. Đây là con số "của chuyên đề này", và nó khớp với danh sách bên dưới vì cả hai chạy
 * qua cùng `applyFindingQueryFilters`.
 */
async function getDashboardSummaryForUser(user: UserProfile, query: Record<string, string | undefined> = {}): Promise<DashboardSummary> {
  const scoped = await readScopedFindingsForAnalytics(user, query);

  const active = scoped.filter(f => f.workflowStatus !== 'WAIVED_RESOLVED');
  const resolved = scoped.filter(f => f.workflowStatus === 'WAIVED_RESOLVED');

  const totalExposure = scoped.reduce((acc, f) => acc + (f.exposureAmount || 0), 0);
  const resolvedExposure = resolved.reduce((acc, f) => acc + (f.exposureAmount || 0), 0);

  const summary: DashboardSummary = {
    totalFindings: scoped.length,
    activeFindings: active.length,
    pendingRemediation: scoped.filter(f => f.workflowStatus === 'PENDING').length,
    submittedBranch: scoped.filter(f => f.workflowStatus === 'SUBMITTED_BRANCH').length,
    submittedInternal: scoped.filter(f => f.workflowStatus === 'SUBMITTED_INTERNAL').length,
    rejected: scoped.filter(f => f.workflowStatus === 'REJECTED').length,
    waivedResolved: resolved.length,
    onTrackCount: scoped.filter(f => f.slaStatus === 'ON_TRACK').length,
    dueSoonCount: scoped.filter(f => f.slaStatus === 'DUE_SOON').length,
    // `isOverdue` là cờ suy ra lúc chạy và có thể bật trước khi `slaStatus` được ghi lại; giao diện
    // đọc cả hai, nên thẻ số cũng phải đọc cả hai, nếu không con số sẽ chỏi với danh sách bên dưới.
    overdueCount: scoped.filter(f => f.isOverdue || f.slaStatus === 'OVERDUE').length,
    totalExposureAmount: totalExposure,
    resolvedExposureAmount: resolvedExposure,
    remediationRatePercent: scoped.length ? Math.round((resolved.length / scoped.length) * 100) : 0,
  };

  return summary;
}

app.get('/api/v1/dashboards/summary', async (req: FastifyRequest<{ Querystring: any }>) => {
  const query = (req.query ?? {}) as Record<string, string | undefined>;
  return getDashboardSummaryForUser(getCurrentUser(req), query);
});

/**
 * Initial workspace data is intentionally returned in one authenticated response. The client used
 * to make five parallel calls here; on serverless each one could independently pay the runtime
 * state hydration and cold-start cost even though all five values are needed for the same shell.
 */
app.get('/api/v1/bootstrap', async (req) => {
  const user = getCurrentUser(req);
  return {
    channels: reportChannels.filter(channel => channel.isActive),
    campaigns: auditCampaigns.filter(campaign => canAccessCampaign(user, campaign)),
    branches: getScopedBranchesForUser(user),
    summary: await getDashboardSummaryForUser(user),
    work: getMyWorkForUser(user),
  };
});

app.get('/api/v1/reports/definitions', async (req) => {
  const user = getCurrentUser(req);
  return reportDefinitions.filter(definition => canAccessReportDefinition(user, definition));
});

app.post('/api/v1/reports/definitions', async (req: FastifyRequest<{ Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const body = CreateReportDefinitionSchema.parse(req.body);
  if (body.query) assertReportConfigurationAvailable(body.query, body.exportColumns);
  assertSharedRolesCanRun(body.query, body.exportColumns, body.visibility === 'ROLE_SHARED' ? body.sharedWithRoles : []);
  const now = new Date().toISOString();
  const definition: ReportDefinition = {
    id: `report-${crypto.randomUUID()}`,
    name: body.name,
    description: body.description,
    filters: body.filters,
    columns: body.columns,
    query: body.query,
    exportColumns: body.exportColumns,
    presentation: body.presentation,
    visibility: body.visibility,
    sharedWithRoles: body.sharedWithRoles,
    sourceReportDefinitionId: body.sourceReportDefinitionId,
    createdByUserId: user.id,
    createdByName: user.fullName,
    createdAt: now,
    updatedAt: now,
  };
  reportDefinitions.unshift(definition);
  await persistLocalState();
  return reply.code(201).send(definition);
});

/** Chỉ người tạo hoặc quản trị viên được đổi hay xóa một báo cáo đã lưu. */
function reportDefinitionOwnedBy(user: UserProfile, definition: ReportDefinition): boolean {
  return user.roles.includes('ADMIN') || definition.createdByUserId === user.id;
}

function requireManagedReportDefinition(id: string, user: UserProfile): ReportDefinition {
  const definition = reportDefinitions.find(item => item.id === id);
  if (!definition || !canAccessReportDefinition(user, definition)) {
    throw new HttpProblem(404, 'REPORT_DEFINITION_NOT_FOUND', 'Không tìm thấy báo cáo', 'Báo cáo không tồn tại hoặc bạn không có quyền xem.');
  }
  if (definition.isStandard && !user.roles.includes('ADMIN')) {
    throw new HttpProblem(403, 'REPORT_DEFINITION_STANDARD_LOCKED', 'Báo cáo chuẩn do quản trị viên quản lý', 'Báo cáo chuẩn chỉ quản trị viên được sửa hay xóa. Hãy lưu một bản sao của riêng bạn nếu cần chỉnh.');
  }
  if (!reportDefinitionOwnedBy(user, definition)) {
    throw new HttpProblem(403, 'REPORT_DEFINITION_NOT_OWNER', 'Không có quyền sửa báo cáo', 'Chỉ người tạo hoặc quản trị viên được sửa hay xóa báo cáo này.');
  }
  return definition;
}

app.patch('/api/v1/reports/definitions/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
  const user = getCurrentUser(req);
  const definition = requireManagedReportDefinition(req.params.id, user);
  const body = UpdateReportDefinitionSchema.parse(req.body);
  if (body.isStandard !== undefined && !user.roles.includes('ADMIN')) {
    throw new HttpProblem(403, 'REPORT_STANDARD_ADMIN_ONLY', 'Chỉ quản trị viên đặt báo cáo chuẩn', 'Chỉ quản trị viên được xuất bản hoặc thu hồi báo cáo chuẩn.');
  }
  // Build the next state on a copy and validate it whole; the stored report only changes once
  // every rule has passed, so a refused edit can never leave a half-applied report behind.
  const next: ReportDefinition = { ...definition };
  if (body.name !== undefined) next.name = body.name;
  if (body.description !== undefined) next.description = body.description;
  if (body.visibility !== undefined) {
    next.visibility = body.visibility;
    next.sharedWithRoles = body.visibility === 'PRIVATE' ? [] : body.sharedWithRoles ?? definition.sharedWithRoles;
  } else if (body.sharedWithRoles !== undefined && definition.visibility === 'ROLE_SHARED') {
    next.sharedWithRoles = body.sharedWithRoles;
  }
  if (next.visibility === 'ROLE_SHARED' && next.sharedWithRoles.length === 0) {
    throw new HttpProblem(422, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', 'Chọn ít nhất một vai trò được xem báo cáo chia sẻ.');
  }
  if (body.isStandard === true && next.visibility !== 'ROLE_SHARED') {
    throw new HttpProblem(422, 'REPORT_STANDARD_NEEDS_ROLES', 'Chọn vai trò được xem', 'Báo cáo chuẩn phải được chia sẻ cho ít nhất một vai trò.');
  }
  if (body.isStandard !== undefined) next.isStandard = body.isStandard || undefined;
  // A standard report is published to roles by definition, so making it private withdraws it.
  if (next.visibility !== 'ROLE_SHARED') next.isStandard = undefined;
  if (next.visibility === 'ROLE_SHARED') assertSharedRolesCanRun(next.query, next.exportColumns, next.sharedWithRoles);
  next.updatedAt = new Date().toISOString();
  Object.assign(definition, next);
  if (!next.isStandard) delete definition.isStandard;
  await persistLocalState();
  return definition;
});

app.delete('/api/v1/reports/definitions/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
  const user = getCurrentUser(req);
  const definition = requireManagedReportDefinition(req.params.id, user);
  reportDefinitions = reportDefinitions.filter(item => item.id !== definition.id);
  await persistLocalState();
  return reply.code(204).send();
});

app.get('/api/v1/reports/dashboards', async (req) => {
  const user = getCurrentUser(req);
  return dashboardDefinitions
    .filter(definition => canAccessDashboardDefinition(user, definition))
    .map(definition => ({
      ...definition,
      reportDefinitionIds: definition.reportDefinitionIds.filter(id => {
        const report = reportDefinitions.find(item => item.id === id);
        return report ? canAccessReportDefinition(user, report) : false;
      }),
    }))
    .filter(definition => definition.reportDefinitionIds.length > 0);
});

app.post('/api/v1/reports/dashboards', async (req: FastifyRequest<{ Body: any }>, reply) => {
  const user = getCurrentUser(req);
  const body = CreateDashboardDefinitionSchema.parse(req.body);
  const reports = body.reportDefinitionIds.map(id => reportDefinitions.find(definition => definition.id === id));
  if (reports.some(report => !report || !canAccessReportDefinition(user, report))) {
    throw new HttpProblem(403, 'DASHBOARD_REPORT_ACCESS_DENIED', 'Không có quyền tạo dashboard', 'Chỉ có thể thêm các báo cáo bạn được phép xem vào dashboard.');
  }
  const now = new Date().toISOString();
  const definition: DashboardDefinition = {
    id: `dashboard-${crypto.randomUUID()}`,
    name: body.name,
    reportDefinitionIds: body.reportDefinitionIds,
    visibility: body.visibility,
    sharedWithRoles: body.sharedWithRoles,
    createdByUserId: user.id,
    createdByName: user.fullName,
    createdAt: now,
    updatedAt: now,
  };
  dashboardDefinitions.unshift(definition);
  await persistLocalState();
  return reply.code(201).send(definition);
});

app.get('/api/v1/admin/report-catalog', async (req) => {
  requireAdmin(getCurrentUser(req));
  return normalizedReportCatalogConfiguration();
});

app.put('/api/v1/admin/report-catalog', async (req: FastifyRequest<{ Body: any }>) => {
  const user = getCurrentUser(req);
  requireAdmin(user);
  const body = UpdateReportCatalogConfigurationSchema.parse(req.body);
  if (body.expectedVersion !== reportCatalogConfiguration.version) {
    throw new HttpProblem(409, 'REPORT_CATALOG_VERSION_CONFLICT', 'Cấu hình đã thay đổi', 'Hãy tải lại cấu hình mới nhất trước khi lưu.');
  }
  const baseFields = new Map(REPORT_FIELD_CATALOG.map(field => [field.key, field]));
  const baseMetrics = new Map(REPORT_METRIC_CATALOG.map(metric => [metric.key, metric]));
  reportCatalogConfiguration = {
    version: reportCatalogConfiguration.version + 1,
    updatedAt: new Date().toISOString(),
    updatedByUserId: user.id,
    fields: body.fields.map(field => ({ ...baseFields.get(field.key)!, ...field })),
    metrics: body.metrics.map(metric => ({ ...baseMetrics.get(metric.key)!, ...metric })),
  };
  await persistLocalState();
  return normalizedReportCatalogConfiguration();
});

app.get('/api/v1/reports/catalog', async (req) => {
  const scoped = await readScopedFindingsForAnalytics(getCurrentUser(req));
  return buildReportCatalog(scoped, getCurrentUser(req).roles);
});

app.post('/api/v1/reports/runs', async (req: FastifyRequest<{ Body: any }>) => {
  const query = ReportRunRequestSchema.parse(req.body);
  const runningUser = getCurrentUser(req);
  assertReportConfigurationAvailable(query, undefined, runningUser.roles);
  const scoped = await readScopedFindingsForAnalytics(runningUser);
  return executeReportRun(scoped, query);
});

app.post('/api/v1/reports/drill', async (req: FastifyRequest<{ Body: any }>) => {
  const request = ReportDrillRequestSchema.parse(req.body);
  const drillingUser = getCurrentUser(req);
  assertReportConfigurationAvailable(request.query, undefined, drillingUser.roles);
  const scoped = await readScopedFindingsForAnalytics(drillingUser);
  return executeReportDrill(scoped, request, drillingUser.roles);
});

app.post('/api/v1/reports/exports', async (req: FastifyRequest<{ Body: any }>, reply) => {
  const exportingUser = getCurrentUser(req);
  const request = ReportExportRequestSchema.parse(req.body);
  assertReportConfigurationAvailable(request.query, request.columns, exportingUser.roles);
  const scoped = await readScopedFindingsForAnalytics(exportingUser);
  const rows = applyCanonicalReportRules(scoped, request.query.rules, request.query.match);
  // A serverless response body is capped (~4.5MB on Vercel) and the function has a wall clock, so
  // an unbounded export fails opaquely in production. Refuse with a count the user can act on
  // rather than truncating: a silently short audit export is worse than no export.
  if (rows.length > REPORT_EXPORT_MAX_ROWS) {
    throw new HttpProblem(
      422,
      'REPORT_EXPORT_TOO_LARGE',
      'Báo cáo quá lớn để xuất',
      `Bộ lọc đang khớp ${rows.length.toLocaleString('vi-VN')} dòng, vượt mức ${REPORT_EXPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng cho một lần xuất. Hãy thu hẹp điều kiện lọc (theo chi nhánh, đoàn kiểm tra hoặc khoảng thời gian) rồi xuất lại.`,
    );
  }
  // Xuất dữ liệu là đường mang hồ sơ ra khỏi hệ thống nhiều nhất trong một thao tác, nên nó phải
  // để lại dấu vết với đúng số dòng và định dạng đã lấy.
  recordUserSecurityEvent(req, exportingUser, {
    type: 'DATA_REPORT_EXPORTED',
    outcome: 'SUCCESS',
    detail: `Xuất báo cáo ${request.format.toUpperCase()} gồm ${rows.length} dòng trong phạm vi dữ liệu được cấp.`,
  });
  // Chỉ để lại dấu vết, không đổi dữ liệu nghiệp vụ nên không ghi lại cả snapshot.
  await flushSecurityEvents();

  const configuration = normalizedReportCatalogConfiguration();
  const configuredFields = configuration.fields;
  const configuredMetrics = configuration.metrics;
  const columns = request.columns.map(key => configuredFields.find(field => field.key === key)!);
  const dateStamp = fileNameDate();
  // ENUM/BOOLEAN keys hold raw codes; every export format shows the human label for them.
  const exportValue = (key: ReportFieldKey, finding: Finding): ReportFieldValue => {
    const field = configuredFields.find(item => item.key === key)!;
    const value = reportFieldAccessors[key](finding);
    return field.valueType === 'ENUM' || field.valueType === 'BOOLEAN' ? reportValueLabel(key, value, finding) : value;
  };

  const run = executeReportRun(scoped, request.query);
  /**
   * Thuộc tính trình bày người dùng đặt trên màn hình đi thẳng vào tệp: đổi tên một cột rồi tải về
   * mà tệp vẫn mang tên cũ thì đúng lại cái lỗi "tệp không giống màn hình" vừa sửa ở phần thiết kế.
   */
  const presentation = request.presentation;
  const metricFormat = (key: ReportMetricKey) => presentation?.metrics?.[key];
  const metricLabel = (key: ReportMetricKey): string => {
    const custom = metricFormat(key)?.label;
    if (custom) return custom;
    const metric = configuredMetrics.find(item => item.key === key)!;
    if (metric.unit === 'MILLION_VND') return `${metric.label} (triệu đồng)`;
    if (metric.unit === 'PERCENT') return `${metric.label} (%)`;
    return metric.label;
  };
  const groupFieldLabel = presentation?.rowLabel
    || configuredFields.find(item => item.key === request.query.groupBy)!.label;
  const ruleValue = (rule: ReportFilterRule): string => {
    if (rule.operator === 'op.is_true' || rule.operator === 'op.is_false') return '';
    const isDateRule = configuredFields.find(item => item.key === rule.key)?.valueType === 'DATE';
    if (rule.operator === 'op.between') return isDateRule ? `${formatFilterBound(rule.from as string | undefined)} đến ${formatFilterBound(rule.to as string | undefined)}` : `${String(rule.from ?? '')} đến ${String(rule.to ?? '')}`;
    if (rule.operator === 'op.in') return (rule.values || []).join(', ');
    // Nhãn của giá trị lọc: lấy từ đúng một hồ sơ có giá trị đó, không quét danh mục của mọi trường.
    if (isDateRule) return rule.value === undefined ? '' : formatDate(String(rule.value));
    const sample = scoped.find(finding => String(reportFieldAccessors[rule.key](finding)) === String(rule.value));
    return sample ? reportValueLabel(rule.key, reportFieldAccessors[rule.key](sample), sample) : String(rule.value ?? '');
  };
  const additiveMetrics = new Set<ReportMetricKey>([
    'metric.finding_count', 'metric.exposure_sum', 'metric.credit_balance_sum', 'metric.collateral_value_sum',
    'metric.quantity_sum', 'metric.overdue_count', 'metric.resolved_count',
  ]);
  const metricUnit = (key: ReportMetricKey) => configuredMetrics.find(item => item.key === key)!.unit;
  const metricCode = (key: ReportMetricKey) => metricNumberFormat(metricUnit(key), metricFormat(key)?.decimals, metricFormat(key)?.suffix);
  const title = presentation?.title?.trim()
    || request.reportName?.trim()
    || (request.section === 'detail' ? 'Danh sách hồ sơ chi tiết' : `Báo cáo theo ${groupFieldLabel}`);

  const pivotAccessor = request.query.pivotBy ? reportFieldAccessors[request.query.pivotBy] : undefined;
  const pivotMetric = run.pivot?.metric;
  const pivotColumnTotals = run.pivot && pivotMetric && pivotAccessor && additiveMetrics.has(pivotMetric)
    ? run.pivot.columns.map(column => calculateReportMetric(rows.filter(finding => String(pivotAccessor(finding) || 'UNASSIGNED') === column.key), pivotMetric))
    : undefined;

  const report: FullReportExport = {
    generatedAt: run.generatedAt,
    generatedBy: exportingUser.fullName,
    scope: describeUserScope(exportingUser),
    matchedCount: run.matchedFindingCount,
    section: request.section,
    filters: request.query.rules.map(rule => {
      const field = configuredFields.find(item => item.key === rule.key)!;
      const operator = REPORT_OPERATOR_CATALOG.find(item => item.key === rule.operator)!;
      const value = ruleValue(rule);
      return `${field.label}: ${operator.label}${value ? ` ${value}` : ''}`;
    }),
    summary: [
      { label: 'Dòng dữ liệu phù hợp', value: run.matchedFindingCount, numFmt: '#,##0' },
      ...request.query.metrics.map(key => ({ label: metricLabel(key), value: run.metricValues[key] || 0, numFmt: metricCode(key) })),
    ],
    title,
    groupLabel: groupFieldLabel,
    groupColumns: [
      { label: groupFieldLabel, kind: 'text' },
      ...request.query.metrics.map(key => ({ label: metricLabel(key), kind: 'number' as const, numFmt: metricCode(key) })),
    ],
    // Số đi ra dưới dạng chuỗi đã định dạng khi người dùng có đặt số lẻ hoặc hậu tố; nếu không thì
    // giữ nguyên kiểu số để Excel còn tính toán được trên đó.
    groupRows: run.groups.map(row => [row.label, ...request.query.metrics.map(key => {
      const value = row.metricValues[key] || 0;
      const format = metricFormat(key);
      return format?.decimals !== undefined || format?.suffix
        ? formatReportMetricValue(value, format)
        : value;
    })]),
    // Excel luôn nhận số thật; số lẻ và hậu tố đi vào mã định dạng ô chứ không vào chuỗi.
    groupValues: run.groups.map(row => [row.label, ...request.query.metrics.map(key => row.metricValues[key] || 0)]),
    groupTones: run.groups.map(row => [
      undefined,
      ...request.query.metrics.map(key => reportHighlightTone(row.metricValues[key] || 0, metricFormat(key)) as ReportExportTone | undefined),
    ]),
    groupTotals: ['Tổng cộng', ...request.query.metrics.map(key => run.metricValues[key] || 0)],
    // Trường ở vùng "Cột" đi vào tệp thay vì bị bỏ rơi. Không có phần này thì mọi thiết kế bảng chéo
    // đều xuất ra đúng một bảng một chiều, và người dùng không có dấu hiệu nào để nhận ra.
    pivot: run.pivot && {
      rowLabel: groupFieldLabel,
      columnLabel: configuredFields.find(item => item.key === run.pivot!.columnField)!.label,
      metricLabel: metricLabel(run.pivot.metric),
      columns: run.pivot.columns.map(column => column.label),
      numFmt: metricCode(run.pivot.metric),
      rows: run.pivot.rows.map(row => ({
        label: row.label,
        values: run.pivot!.columns.map(column => row.values[column.key] || 0),
        total: row.total,
      })),
      ...(pivotColumnTotals && pivotMetric ? { totals: pivotColumnTotals, grandTotal: calculateReportMetric(rows, pivotMetric) } : {}),
    },
    detailColumns: columns.map(column => ({
      label: column.label,
      kind: column.valueType === 'NUMBER' ? 'number' : column.valueType === 'DATE' ? 'date' : column.valueType === 'BOOLEAN' ? 'boolean' : 'text',
      ...(column.valueType === 'NUMBER' ? { numFmt: column.key === 'measure.quantity' ? '#,##0' : '#,##0.0' } : {}),
    })),
    detailRows: rows.map(finding => request.columns.map(key => exportValue(key, finding))),
  };

  const sendFile = (extension: 'csv' | 'html' | 'xlsx', contentType: string) => reply
    .header('content-type', contentType)
    .header('content-disposition', buildAttachmentContentDisposition(reportFileName(title, dateStamp, extension)));

  if (request.format === 'csv') {
    /**
     * CSV chỉ chứa được một bảng, nên nó phải chứa đúng bảng người dùng đang nhìn.
     *
     * Bản cũ luôn đổ dòng thô theo danh sách `columns` cấu hình sẵn: kéo thả thiết kế thế nào thì
     * tệp CSV vẫn y hệt nhau. Nay `section=design` (mặc định) xuất bảng chéo nếu có trường Cột, nếu
     * không thì xuất bảng phân nhóm kèm đúng những chỉ số đã chọn; `section=detail` giữ lại đường
     * xuất dòng chi tiết cho việc đối chiếu hồ sơ.
     */
    const grid = request.section === 'detail'
      ? { columns: report.detailColumns, rows: report.detailRows.map(row => row.map((value, index) => report.detailColumns[index]?.kind === 'date' ? formatDate(value as string | null | undefined) : value)) }
      : report.pivot
        ? {
          columns: [
            { label: report.pivot.rowLabel },
            ...report.pivot.columns.map(label => ({ label })),
            { label: 'Tổng' },
          ],
          rows: report.pivot.rows.map(row => [row.label, ...row.values, row.total]),
        }
        : { columns: report.groupColumns, rows: report.groupRows };
    const header = grid.columns.map(column => csvCell(column.label)).join(',');
    const csvRows = grid.rows.map(row => row.map(csvCell).join(','));
    const csv = `\uFEFF${[header, ...csvRows].join('\r\n')}`;
    return sendFile('csv', 'text/csv; charset=utf-8').send(csv);
  }

  if (request.format === 'html') {
    return sendFile('html', 'text/html; charset=utf-8').send(renderReportHtml(report));
  }

  return sendFile('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await renderReportXlsx(report));
});

/** Phạm vi dữ liệu của người dùng, viết cho người đọc tệp báo cáo. */
function describeUserScope(user: UserProfile): string {
  const parts = user.scopes.map(scope => scope.scopeType === 'ALL'
    ? 'Toàn bộ dữ liệu'
    : [scope.clusterName, scope.branchName ? `Chi nhánh ${scope.orgUnitCode ?? ''} ${scope.branchName}`.replace(/\s+/g, ' ').trim() : undefined, scope.departmentName]
      .filter(Boolean).join(' / ') || scope.scopeType);
  return [...new Set(parts)].join('; ') || 'Chưa xác định';
}

/** Tên tệp theo tên báo cáo: bỏ ký tự Windows không cho phép trong tên tệp, giữ nguyên tiếng Việt có dấu. */
function reportFileName(title: string, dateStamp: string, extension: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Báo cáo';
  return `${cleaned} - ${dateStamp}.${extension}`;
}

app.get('/api/v1/reports/summary', async (req: FastifyRequest<{ Querystring: any }>) => {
  const filters = ReportFilterSchema.parse(req.query);
  const scoped = applyReportFilters(await readScopedFindingsForAnalytics(getCurrentUser(req)), filters);
  const breakdown = (keyOf: (finding: Finding) => string, labelOf: (finding: Finding) => string) => {
    const groups = new Map<string, Finding[]>();
    for (const finding of scoped) {
      const key = keyOf(finding);
      const group = groups.get(key);
      if (group) group.push(finding);
      else groups.set(key, [finding]);
    }
    return [...groups.entries()].map(([key, items]) => ({
      key,
      label: labelOf(items[0]),
      customerCount: uniqueCustomerCount(items),
      findingCount: items.length,
      exposureAmount: items.reduce((sum, item) => sum + item.exposureAmount, 0),
    })).sort((a, b) => b.findingCount - a.findingCount || a.label.localeCompare(b.label));
  };
  const summary: ReportSummary = {
    generatedAt: new Date().toISOString(),
    totalCustomers: uniqueCustomerCount(scoped),
    totalFindings: scoped.length,
    totalExposure: scoped.reduce((sum, finding) => sum + finding.exposureAmount, 0),
    byBranch: breakdown(finding => finding.branchCode, finding => `${finding.branchCode} · ${finding.branchName}`)
      .map(row => ({ ...row, branchCode: row.key })),
    byDepartment: breakdown(finding => `${finding.branchCode}:${finding.department || 'UNASSIGNED'}`, finding => finding.department || 'Chưa phân phòng')
      .map(row => ({ ...row, department: row.label })),
    byStatus: breakdown(finding => finding.workflowStatus, finding => workflowStatusLabels[finding.workflowStatus])
      .map(row => ({ ...row, workflowStatus: row.key })),
  };
  return summary;
});

app.get('/api/v1/reports/findings.csv', async (req: FastifyRequest<{ Querystring: any }>, reply) => {
  const exportingUser = getCurrentUser(req);
  const filters = ReportFilterSchema.parse(req.query);
  const scoped = applyReportFilters(await readScopedFindingsForAnalytics(exportingUser), filters);
  // Cùng trần với POST /reports/exports, và cùng lý do: thân phản hồi của hàm serverless bị cắt ở
  // khoảng 4,5 MB, nên một lần xuất không giới hạn sẽ hỏng mà không có thông báo nào cho người dùng
  // — họ bấm nút, chờ, rồi không có gì xảy ra. Từ chối kèm con số vẫn hơn im lặng hỏng.
  if (scoped.length > REPORT_EXPORT_MAX_ROWS) {
    throw new HttpProblem(
      422,
      'REPORT_EXPORT_TOO_LARGE',
      'Báo cáo quá lớn để xuất',
      `Bộ lọc đang khớp ${scoped.length.toLocaleString('vi-VN')} dòng, vượt mức ${REPORT_EXPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng cho một lần xuất. Hãy thu hẹp điều kiện lọc (theo chi nhánh, phòng hoặc khoảng thời gian) rồi xuất lại.`,
    );
  }
  recordUserSecurityEvent(req, exportingUser, {
    type: 'DATA_REPORT_EXPORTED',
    outcome: 'SUCCESS',
    detail: `Xuất CSV danh sách hồ sơ gồm ${scoped.length} dòng trong phạm vi dữ liệu được cấp.`,
  });
  await flushSecurityEvents();
  // Mỗi cột gắn với trường báo cáo tương ứng; cột nào trường đó bị ẩn với vai trò này hoặc bị tắt xuất thì bỏ.
  const exportable = reportFieldKeysOfferedTo(exportingUser.roles, 'export');
  const allLegacyColumns: Array<{ label: string; field: ReportFieldKey; value: (item: Finding) => unknown }> = [
    { label: 'CIF', field: 'dimension.cif', value: item => item.cif },
    { label: 'Tên khách hàng', field: 'dimension.customer', value: item => item.customerName },
    { label: 'Cụm', field: 'dimension.cluster', value: item => item.clusterName },
    { label: 'Chi nhánh', field: 'dimension.branch', value: item => item.branchName },
    { label: 'Phòng', field: 'dimension.department', value: item => item.department },
    { label: 'Mã chi nhánh', field: 'dimension.branch', value: item => item.branchCode },
    { label: 'Cán bộ', field: 'dimension.officer', value: item => item.officerName },
    { label: 'Mã lỗi', field: 'dimension.error_code', value: item => item.errorCode },
    { label: 'Tiêu đề lỗi', field: 'dimension.error_code', value: item => item.errorTitle },
    { label: 'Chi tiết lỗi', field: 'dimension.error_code', value: item => item.description },
    { label: 'Trạng thái', field: 'dimension.workflow_status', value: item => item.workflowStatus },
    { label: 'Dư nợ', field: 'measure.credit_balance', value: item => item.creditBalance },
    { label: 'Giá trị ảnh hưởng', field: 'measure.exposure', value: item => item.exposureAmount },
  ];
  const legacyColumns = allLegacyColumns.filter(column => exportable.has(column.field));
  const header = legacyColumns.map(column => column.label).join(',');
  const rows = scoped.map(item => legacyColumns.map(column => column.value(item)));
  const csv = `\uFEFF${header}\r\n${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}`;
  return reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="audit-bgs-findings-${fileNameDate()}.csv"`)
    .send(csv);
});

// Start listening if run directly
const PORT = Number(process.env.PORT) || 3001;

function isProductionScannerEndpoint(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === 'https:'
      && !endpoint.username
      && !endpoint.password
      && !endpoint.search
      && !endpoint.hash;
  } catch {
    return false;
  }
}

function hasProductionScannerToken(value: string | undefined): boolean {
  return Boolean(value?.trim()) && Buffer.byteLength(value!, 'utf8') >= 32;
}

type EvidenceScannerConfigurationStatus = 'absent' | 'configured' | 'invalid';

function evidenceScannerConfigurationStatus(env: NodeJS.ProcessEnv): EvidenceScannerConfigurationStatus {
  const values = [
    env.EVIDENCE_SCANNER_WEBHOOK_URL,
    env.EVIDENCE_SCANNER_WEBHOOK_TOKEN,
    env.EVIDENCE_SCANNER_CALLBACK_BASE_URL,
    env.EVIDENCE_SCANNER_CALLBACK_TOKEN,
  ];
  if (values.every(value => !value?.trim())) return 'absent';
  return isProductionScannerEndpoint(env.EVIDENCE_SCANNER_WEBHOOK_URL)
    && isProductionScannerEndpoint(env.EVIDENCE_SCANNER_CALLBACK_BASE_URL)
    && hasProductionScannerToken(env.EVIDENCE_SCANNER_WEBHOOK_TOKEN)
    && hasProductionScannerToken(env.EVIDENCE_SCANNER_CALLBACK_TOKEN)
    ? 'configured'
    : 'invalid';
}

export function assertSafeRuntimeConfiguration(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;

  const violations: string[] = [];
  const credentialAuth = env.AUTH_MODE === 'credentials' || env.AUTH_MODE === 'local-credential-session';
  const supabaseAuth = env.AUTH_MODE === 'supabase';
  if (!credentialAuth && env.AUTH_MODE !== 'oidc' && !supabaseAuth) violations.push('AUTH_MODE phải là credentials, supabase hoặc oidc');
  if (env.SEED_DEMO_DATA === 'true' || env.SEED_DEMO_USERS === 'true') violations.push('SEED_DEMO_DATA không được bật ở production');
  // Không seed demo thì phải có đúng một tài khoản quản trị khởi tạo, nếu không sẽ không ai vào được.
  if (!supabaseAuth && (!env.BOOTSTRAP_ADMIN_USERNAME || !env.BOOTSTRAP_ADMIN_PASSWORD_HASH)) {
    violations.push('thiếu BOOTSTRAP_ADMIN_USERNAME/BOOTSTRAP_ADMIN_PASSWORD_HASH');
  }
  if (!supabaseAuth && !env.BOOTSTRAP_ADMIN_EMAIL?.trim()) {
    violations.push('thiếu BOOTSTRAP_ADMIN_EMAIL');
  }
  if (supabaseAuth) {
    if (!env.SUPABASE_URL || !(env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY) || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) {
      violations.push('thiếu SUPABASE_URL/SUPABASE_PUBLISHABLE_KEY/SUPABASE_SECRET_KEY');
    }
  } else if (!credentialAuth) {
    if (!env.OIDC_ISSUER_URL || !env.OIDC_AUDIENCE) violations.push('thiếu OIDC_ISSUER_URL/OIDC_AUDIENCE');
    if (!env.GOOGLE_OIDC_CLIENT_ID || !env.GOOGLE_OIDC_CLIENT_SECRET || !env.GOOGLE_OIDC_REDIRECT_URI || !env.GOOGLE_OIDC_STATE_SECRET) {
      violations.push('thiếu cấu hình Google OIDC');
    }
  } else if (!env.AUTHENTICATOR_ENCRYPTION_KEY) {
    violations.push('thiếu AUTHENTICATOR_ENCRYPTION_KEY cho mã hóa secret Authenticator');
  }
  if (env.DATA_STORE_MODE !== 'postgres' || !env.DATABASE_URL) violations.push('DATA_STORE_MODE=postgres và DATABASE_URL là bắt buộc');
  if (!env.CRON_SECRET) violations.push('thiếu CRON_SECRET');
  if (env.EVIDENCE_STORAGE_MODE !== 'google-drive') violations.push('EVIDENCE_STORAGE_MODE phải là google-drive');
  if (evidenceScannerConfigurationStatus(env) === 'invalid') {
    violations.push('cấu hình scanner minh chứng phải có webhook/callback HTTPS không kèm credential hoặc query và hai token tối thiểu 32 byte');
  }
  const oauthUserDrive = env.GOOGLE_DRIVE_AUTH_MODE === 'oauth-user';
  const googleDriveConfigured = oauthUserDrive
    ? Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REDIRECT_URI && env.GOOGLE_OAUTH_STATE_SECRET && env.GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY)
    : Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON || env.GOOGLE_SERVICE_ACCOUNT_KEY);
  if (!googleDriveConfigured || !env.GOOGLE_DRIVE_ROOT_FOLDER_ID) violations.push('thiếu cấu hình Google Drive');
  if (violations.length > 0) {
    throw new Error(`UNSAFE_PRODUCTION_CONFIGURATION: ${violations.join('; ')}`);
  }
}

export async function buildApp(): Promise<FastifyInstance> {
  // Chạy cả trên đường serverless, không chỉ khi listen(): production thật đi qua buildApp() nên
  // trước đây guard cấu hình không bao giờ chạy đúng ở nơi nó cần chạy nhất.
  assertSafeRuntimeConfiguration();
  await app.ready();
  return app;
}

export async function startServer() {
  try {
    assertSafeRuntimeConfiguration();
    const instance = await buildApp();
    await instance.listen({ port: PORT, host: '0.0.0.0' });
    console.log(`🚀 Audit BGS Backend API Server running at http://localhost:${PORT}/api/v1/`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (process.argv[1] && process.argv[1].includes('app.ts')) {
  startServer();
}
