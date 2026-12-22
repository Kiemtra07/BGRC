/**
 * Ghi và khôi phục trạng thái máy chủ: chụp snapshot, ghi bền có gộp ba chiều, dấu vết an ninh đang chờ và sự kiện quy trình.
 */
import {
  Finding,
  ReportCatalogConfiguration,
  ReportDefinition,
  DashboardDefinition,
  WorkflowEvent,
  UserProfile,
} from '../../../shared/contracts';
import { createDefaultReportCatalogConfiguration, appState, createDefaultSecuritySettings } from './state';
import { branchScopeTypeForRole } from '../security/access-control';
import type {
  GoogleDriveOAuthCredential,
  LocalAppState,
  PersistLocalStateOptions,
  SecurityEvent,
} from './types';
import { googleDriveService } from '../adapters/google-drive';
import { decryptGoogleDriveRefreshToken } from '../security/google-drive-oauth-state';
import { googleOAuthEncryptionKey, applyAuthenticatorProjection } from './credentials';
import { DurableStateCoordinator } from '../state/durable-state-coordinator';
import { ensureFindingSubItems, normalizeFindingSpecialCase } from './finding-support';
import { AuthSessionStore } from '../security/session-store';
import { stateRepository } from './repositories';
import { PostgresStateRepository, type PostgresClientLike } from '../repositories/postgres-state';
import { threeWayMergeState } from '../state/three-way-state-merge';
import { completeIdempotencyClaim } from '../repositories/idempotency-store';
import { insertApprovalAssignmentHistory } from '../repositories/approval-assignment-history';
import { insertOutboxEvents } from '../repositories/outbox';
import crypto from 'node:crypto';
import { flushPendingEventIds } from '../state/security-event-queue';
import { FastifyRequest } from 'fastify';
import { findingRecords, findingsStorage, findingsWritePath, securityEventLedger, usesPostgresIdempotency, usesSessionTable, workflowEventLedger } from './ledgers';
import { app } from './app-instance';
import { rememberIdempotentResponse } from './idempotency';
import {
  adoptFindingOutcome,
  availableEvidenceCounts,
  localFindingDiff,
  mergeFindingsWithin,
  revertLocalFindings,
  writeFindingsWithin,
} from './finding-storage';
import type { FindingMergeOutcome } from '../state/finding-record-merge';

/**
 * A stored catalogue no administrator has ever saved is just a snapshot of the defaults of the day
 * it was written, so it must not freeze a deployment on an older default set: that is what hides
 * the built-in report presets after the metric defaults widen. A configuration carrying
 * `updatedByUserId` is a real human choice and is always kept as it is.
 *
 * The regenerated defaults keep the stored `updatedAt`. This function runs after every write and every
 * reload, so stamping "now" each time made the in-memory copy differ from the one just saved in exactly
 * that field, and the three-way merge reported a conflict between two instances that never touched the
 * same data (`reportCatalogConfiguration.updatedAt`). A catalogue nobody saved has no meaningful edit
 * time anyway; the first stamp stays until an administrator saves one.
 */
export function hydrateReportCatalogConfiguration(stored?: ReportCatalogConfiguration): ReportCatalogConfiguration {
  if (!stored) return createDefaultReportCatalogConfiguration();
  if (stored.updatedByUserId) return stored;
  const defaults = createDefaultReportCatalogConfiguration();
  return stored.updatedAt ? { ...defaults, updatedAt: stored.updatedAt } : defaults;
}

/**
 * Giữ lại bao nhiêu bản ghi an ninh gần nhất trong bộ nhớ. Mảng này là bản chiếu cho màn hình
 * Nhật ký, nên nó phải có trần: không giới hạn thì mỗi lần dựng lại state là một lần nạp toàn bộ
 * lịch sử. Toàn bộ nhật ký vẫn nằm nguyên trong `security_event_ledger` và tra được bằng SQL.
 */
export const SECURITY_EVENT_RETENTION = 5_000;

export function normalizeReportDefinition(definition: ReportDefinition): ReportDefinition {
  return {
    ...definition,
    visibility: definition.visibility ?? 'PRIVATE',
    sharedWithRoles: definition.sharedWithRoles ?? [],
  };
}

export function normalizeDashboardDefinition(definition: DashboardDefinition): DashboardDefinition {
  return {
    ...definition,
    visibility: definition.visibility ?? 'PRIVATE',
    sharedWithRoles: definition.sharedWithRoles ?? [],
  };
}

export function recordWorkflowEvent(event: WorkflowEvent): void {
  appState.workflowEvents.push(event);
  if (workflowEventLedger) appState.pendingWorkflowEvents.push(structuredClone(event));
}

/**
 * Branch scope is derived from the role, every boot.
 *
 * Accounts created before department scoping existed were all stored as `BRANCH`, which let a
 * cán bộ of one phòng read every phòng in the branch. Deriving instead of migrating once keeps
 * the stored data and the rule from drifting apart, and no UI sets scopeType by hand for it to
 * overwrite.
 */
export function applyBranchScopeProjection(): void {
  appState.appUsers = appState.appUsers.map(user => {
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

export function hydrateGoogleDriveOAuthCredential(credential: GoogleDriveOAuthCredential | undefined): void {
  appState.googleDriveOAuthCredential = credential;
  if (!credential) return;
  try { googleDriveService.setOAuthRefreshToken(decryptGoogleDriveRefreshToken(credential.encryptedRefreshToken, googleOAuthEncryptionKey())); }
  catch { googleDriveService.setOAuthRefreshToken(undefined); }
}

export function currentLocalState(): LocalAppState {
  return {
    orgUnits: appState.orgUnits, appUsers: appState.appUsers, reportChannels: appState.reportChannels, reportChannelVersions: appState.reportChannelVersions, findings: appState.findings, workflowEvents: appState.workflowEvents, evidences: appState.evidences,
    importBatches: appState.importBatches, stagingRows: appState.stagingRows, pendingEvidenceUploads: appState.pendingEvidenceUploads, slaExtensions: appState.slaExtensions, reportDefinitions: appState.reportDefinitions, dashboardDefinitions: appState.dashboardDefinitions, reportCatalogConfiguration: appState.reportCatalogConfiguration, securitySettings: appState.securitySettings, idempotencyRecords: appState.idempotencyRecords, findingFollows: appState.findingFollows,
    workspaceAccepted: appState.workspaceAccepted, workspaceWatchTargets: appState.workspaceWatchTargets, authSessions: appState.authSessions, auditCampaigns: appState.auditCampaigns,
    credentials: appState.credentialDirectory,
    authenticatorCredentials: appState.authenticatorCredentials,
    googleDriveOAuthCredential: appState.googleDriveOAuthCredential, securityEvents: appState.securityEvents, loginAttempts: appState.loginAttempts, usedTotpCounters: appState.usedTotpCounters, recoveryCodeSets: appState.recoveryCodeSets,
  };
}

/**
 * Bỏ khỏi snapshot những mảng đã có sổ append-only riêng.
 *
 * Cả ba nơi dùng (mốc gộp lúc khởi động, ảnh chụp đem đi ghi, và bản `latest` đọc lên để gộp)
 * bắt buộc bỏ đúng cùng một tập. Nếu một bên còn mảng còn bên kia đã bỏ, phép gộp ba chiều sẽ thấy
 * "một bên xoá, một bên sửa" và ném STATE_MERGE_CONFLICT cho một thao tác hoàn toàn bình thường.
 */
export function withoutLedgerArrays(state: LocalAppState): LocalAppState {
  // Bỏ trước khi sao chép: mảng bị bỏ (sổ sự kiện, và hồ sơ ở chế độ `records`) không đáng một lần sao chép sâu.
  return structuredClone(omitLedgerArrays(state));
}

/**
 * Như `withoutLedgerArrays` nhưng không sao chép sâu: trả một đối tượng gốc mới, bỏ đúng các mảng đó
 * và dùng chung mọi mảng còn lại với `state`. Chỉ dùng cho bản `state` mà người gọi sở hữu riêng và
 * sẽ không dùng nữa, như bản `latest` vừa đọc từ database để đem đi gộp.
 */
export function omitLedgerArrays(state: LocalAppState): LocalAppState {
  const persisted: Partial<LocalAppState> = { ...state };
  if (workflowEventLedger) delete persisted.workflowEvents;
  if (securityEventLedger) delete persisted.securityEvents;
  if (usesPostgresIdempotency) delete persisted.idempotencyRecords;
  // Ở chế độ `records` hồ sơ nằm ở bảng riêng; snapshot, mốc gộp và bản `latest` đều phải bỏ cùng một tập.
  if (findingsStorage === 'records') delete (persisted as Partial<LocalAppState>).findings;
  return persisted as LocalAppState;
}

export function persistedLocalState(): LocalAppState {
  return withoutLedgerArrays(currentLocalState());
}

export let durableState: DurableStateCoordinator<LocalAppState>;

/**
 * Dựng bộ điều phối ghi bền sau khi nạp kho: nó chụp trạng thái hiện tại làm mốc gộp ba chiều,
 * nên phải gọi đúng một lần và chỉ sau khi nạp và vá trạng thái xong.
 */
export function initializeDurableState(): void {
  durableState = new DurableStateCoordinator<LocalAppState>(persistedLocalState());
}

/**
 * Chế độ `snapshot` gặp bản lưu đã bỏ hồ sơ nghĩa là triển khai đang lẫn hai chế độ, hoặc cờ bị gỡ mà chưa đưa
 * hồ sơ về bản lưu. Ghi tiếp từ đó có thể đè lên hồ sơ đã chuyển sang bảng, nên dừng với lỗi nói rõ.
 */
export function assertSnapshotCarriesFindings(state: { findings?: unknown }): void {
  if (findingsStorage !== 'records' && !Array.isArray(state.findings)) {
    throw new Error('FINDINGS_STORAGE_MISMATCH: bản lưu không còn mảng hồ sơ (đã chuyển sang bảng finding_records). '
      + 'Đặt FINDINGS_STORAGE=records, hoặc đưa hồ sơ về bản lưu theo runbook trước khi dùng chế độ snapshot.');
  }
}

export function restoreDurableLocalState(restored: LocalAppState, workflowEventsOverride?: WorkflowEvent[]): void {
  assertSnapshotCarriesFindings(restored);
  appState.orgUnits = restored.orgUnits;
  appState.appUsers = restored.appUsers;
  appState.reportChannels = restored.reportChannels;
  appState.reportChannelVersions = restored.reportChannelVersions ?? [];
  // Ở chế độ `records` hồ sơ không đi qua snapshot: bộ nhớ nhận chúng từ `finding-storage`, không từ `restored`.
  if (findingsStorage !== 'records') appState.findings = restored.findings.map(finding => ensureFindingSubItems(normalizeFindingSpecialCase(finding)));
  appState.workflowEvents = workflowEventsOverride ?? restored.workflowEvents ?? [];
  appState.evidences = restored.evidences;
  appState.importBatches = restored.importBatches;
  appState.stagingRows = restored.stagingRows ?? [];
  appState.pendingEvidenceUploads = restored.pendingEvidenceUploads ?? [];
  appState.slaExtensions = restored.slaExtensions;
  appState.reportDefinitions = restored.reportDefinitions.map(normalizeReportDefinition);
  appState.dashboardDefinitions = (restored.dashboardDefinitions ?? []).map(normalizeDashboardDefinition);
  appState.reportCatalogConfiguration = hydrateReportCatalogConfiguration(restored.reportCatalogConfiguration);
  appState.securitySettings = restored.securitySettings ?? createDefaultSecuritySettings();
  // Ở chế độ postgres, snapshot không mang bộ nhớ chống lặp nữa; bảng riêng mới là nguồn thật.
  appState.idempotencyRecords = usesPostgresIdempotency ? {} : (restored.idempotencyRecords ?? {});
  appState.findingFollows = restored.findingFollows ?? [];
  appState.workspaceAccepted = restored.workspaceAccepted ?? [];
  appState.workspaceWatchTargets = restored.workspaceWatchTargets ?? [];
  appState.authSessions = usesSessionTable ? [] : restored.authSessions ?? [];
  appState.authenticatorCredentials = restored.authenticatorCredentials ?? [];
  // Khi sổ an ninh đang hoạt động, snapshot không mang mảng này nữa: lấy theo `restored` sẽ xoá
  // sạch bản chiếu trong bộ nhớ và làm màn hình Nhật ký trống sau mỗi lần ghi.
  appState.securityEvents = securityEventLedger ? appState.securityEvents : (restored.securityEvents ?? []);
  appState.loginAttempts = restored.loginAttempts ?? [];
  appState.usedTotpCounters = restored.usedTotpCounters ?? [];
  appState.recoveryCodeSets = restored.recoveryCodeSets ?? [];
  appState.authSessionStore = new AuthSessionStore({ records: appState.authSessions });
  appState.auditCampaigns = restored.auditCampaigns?.length ? restored.auditCampaigns : appState.auditCampaigns;
  if (restored.credentials?.length) appState.credentialDirectory = restored.credentials;
  applyAuthenticatorProjection();
  applyBranchScopeProjection();
  hydrateGoogleDriveOAuthCredential(restored.googleDriveOAuthCredential);
}

export function currentSourceRevision(): string {
  const sourceRevision = stateRepository instanceof PostgresStateRepository
    ? stateRepository.currentVersion()
    : undefined;
  if (!sourceRevision) throw new Error('FINDING_RECORDS_SOURCE_REVISION_MISSING');
  return sourceRevision;
}

/**
 * Ghi bản chiếu hồ sơ trên giao dịch đang mở của snapshot (`FINDINGS_WRITE_PATH=dual`). Gọi từ finalizer,
 * lúc `state` là bản vừa ghi và `currentVersion()` đã là phiên bản mới. Lỗi nổi lên để hủy cả giao dịch.
 */
export async function projectFindingRecordsWithin(
  client: PostgresClientLike,
  state: { findings: readonly Finding[]; evidences: readonly { findingId: string; status: string }[] },
): Promise<void> {
  if (findingsStorage === 'records' || findingsWritePath !== 'dual' || !findingRecords) return;
  await findingRecords.syncWithin(client, state.findings, availableEvidenceCounts(state.evidences), currentSourceRevision());
}

/**
 * Cập nhật bảng chiếu hồ sơ sau khi state đã ghi xong.
 *
 * Chạy sau chứ không chạy cùng transaction ghi snapshot, vì đây là bản chiếu chứ không phải nguồn
 * sự thật: chiếu lỡ nhịp một lượt thì lượt ghi sau tự bắt kịp (vân tay nội dung sẽ khác), còn để
 * nó làm hỏng lượt ghi nghiệp vụ thì người dùng mất việc vừa làm. Lỗi ở đây chỉ ghi log.
 */
export async function syncFindingRecords(): Promise<void> {
  if (!findingRecords || findingsStorage === 'records') return;
  try {
    await findingRecords.sync(appState.findings, availableEvidenceCounts(appState.evidences), currentSourceRevision());
  } catch (error) {
    app.log.warn({ err: error }, 'Không cập nhật được bảng chiếu hồ sơ; lượt ghi sau sẽ bắt kịp.');
  }
}

export async function persistLocalState(options: PersistLocalStateOptions = {}): Promise<void> {
  // Sổ an ninh độc lập với snapshot, nên ghi trước và ghi riêng. Nếu lần ghi state phía dưới hỏng,
  // dấu vết an ninh vẫn còn: với nhật ký kiểm toán thì ghi thừa an toàn hơn ghi thiếu.
  await appendPendingSecurityEvents();
  // Chỉ đọc: `base` đi vào `threeWayMergeState`, nơi chụp JSON riêng rồi mới gộp, và điểm kiểm tra chỉ
  // bị thay cả đối tượng chứ không bao giờ sửa tại chỗ, nên không cần sao chép trước.
  const base = durableState.peek();
  const completion = options.completeIdempotency;
  const approvalAssignments = options.approvalAssignmentHistory ?? [];
  const outboxEvents = options.outboxEvents ?? [];
  if (completion && !usesPostgresIdempotency) {
    await rememberIdempotentResponse(completion.context, completion.response, completion.status);
  }
  const snapshot = persistedLocalState();
  const mergeBase = appState.repositoryHydrationBaseline ?? base;
  // Chế độ `records`: hồ sơ không đi qua snapshot. Biết trước hồ sơ nào đã đổi để gộp đúng những hồ sơ đó trong
  // giao dịch, và để hoàn lại bộ nhớ nếu lượt ghi hỏng.
  const findingDiff = findingsStorage === 'records' ? localFindingDiff() : undefined;
  let findingOutcome: FindingMergeOutcome | undefined;
  const events = workflowEventLedger ? structuredClone(appState.pendingWorkflowEvents) : [];
  const eventIds = new Set(events.map(event => event.id));
  let saved: LocalAppState;
  try {
    saved = await durableState.persistAsync(
      async () => stateRepository instanceof PostgresStateRepository
        ? stateRepository.updateWithWorkflowEvents(
          snapshot,
          async (latest, client) => {
            assertSnapshotCarriesFindings(latest);
            const merged = threeWayMergeState(mergeBase, snapshot, omitLedgerArrays(latest));
            // Gộp hồ sơ SAU phần còn lại: số minh chứng của từng hồ sơ phải tính từ minh chứng đã gộp.
            if (findingDiff) findingOutcome = await mergeFindingsWithin(client, findingDiff, merged.evidences);
            return merged;
          },
          events,
          completion?.context.cacheKey && completion.context.requestHash || approvalAssignments.length || outboxEvents.length
            || findingsWritePath === 'dual' || findingDiff
            ? async (client, state) => {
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
              await projectFindingRecordsWithin(client, state);
              if (findingOutcome) await writeFindingsWithin(client, findingOutcome, currentSourceRevision());
            }
            : undefined,
        )
        : stateRepository.update(snapshot, latest => threeWayMergeState(mergeBase, snapshot, latest)),
      restored => restoreDurableLocalState(
        restored,
        workflowEventLedger
          ? appState.workflowEvents.filter(event => !eventIds.has(event.id))
          : undefined,
      ),
    );
  } catch (error) {
    if (eventIds.size > 0) appState.pendingWorkflowEvents = appState.pendingWorkflowEvents.filter(event => !eventIds.has(event.id));
    if (findingDiff) revertLocalFindings(findingDiff);
    throw error;
  }
  appState.repositoryHydrationBaseline = undefined;
  if (completion) completion.context.claimed = false;
  if (eventIds.size > 0) appState.pendingWorkflowEvents = appState.pendingWorkflowEvents.filter(event => !eventIds.has(event.id));
  restoreDurableLocalState(saved, workflowEventLedger ? appState.workflowEvents : undefined);
  if (findingOutcome) adoptFindingOutcome(findingOutcome, currentSourceRevision());
  // Ở chế độ `dual` bản chiếu đã nằm trong giao dịch trên, ghi thêm lần nữa chỉ tốn một lượt so vân tay.
  if (findingsWritePath !== 'dual') await syncFindingRecords();
}

export function recordSecurityEvent(event: Omit<SecurityEvent, 'id' | 'occurredAt'>): void {
  const recorded: SecurityEvent = {
    ...event,
    id: `sec-${crypto.randomUUID()}`,
    occurredAt: new Date().toISOString(),
  };
  appState.securityEvents.push(recorded);
  // Khi có sổ riêng, mảng trong bộ nhớ chỉ là bản chiếu để màn hình Nhật ký đọc; nguồn thật là sổ.
  if (securityEventLedger) appState.pendingSecurityEvents.push(structuredClone(recorded));
  if (appState.securityEvents.length > SECURITY_EVENT_RETENTION) {
    appState.securityEvents = appState.securityEvents.slice(-SECURITY_EVENT_RETENTION);
  }
}

/**
 * Ghi những sự kiện an ninh đang chờ vào sổ, KHÔNG đụng tới snapshot.
 *
 * Đây là đường dành cho các endpoint chỉ đọc. Trước đây chúng gọi `persistLocalState()` chỉ để lưu
 * một dòng nhật ký, tức trả cái giá đọc + gộp + ghi đè cả snapshot: chi phí lớn dần theo số hồ sơ
 * trong hệ thống chứ không theo việc chúng vừa làm. Một lần INSERT vào sổ có kích thước cố định.
 *
 */
export async function appendPendingSecurityEvents(): Promise<void> {
  if (!securityEventLedger || appState.pendingSecurityEvents.length === 0) return;
  // Bản sao cục bộ: biến nhập từ module khác không được TypeScript thu hẹp kiểu bên trong callback.
  const ledger = securityEventLedger;
  const flushedIds = await flushPendingEventIds(appState.pendingSecurityEvents, events => ledger.append(events));
  // Chỉ bỏ những event đã được append thành công; event mới chen vào trong lúc await vẫn còn nguyên.
  appState.pendingSecurityEvents = appState.pendingSecurityEvents.filter(event => !flushedIds.has(event.id));
}

/**
 * Ở chế độ local-json/memory không có sổ riêng, nên vẫn phải quay về đường ghi state cũ: hành vi
 * ở môi trường phát triển không được lệch khỏi production chỉ vì thiếu một bảng.
 */
export async function flushSecurityEvents(): Promise<void> {
  if (!securityEventLedger) {
    await persistLocalState();
    return;
  }
  await appendPendingSecurityEvents();
}

/** Ghi lại nhật ký an ninh cho một người dùng đã xác thực, kèm IP để lần vết được. */
export function recordUserSecurityEvent(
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

