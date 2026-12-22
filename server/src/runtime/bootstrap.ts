
import { PostgresStateRepository } from '../repositories/postgres-state';
import { AuthSessionStore } from '../security/session-store';
import { SnapshotSessionBackend, TableSessionBackend } from '../security/session-backend';
import { appState, createHeadOfficeOrgUnit, createDefaultSecuritySettings } from './state';
import type { LocalAppState, SecurityEvent } from './types';
import { stateRepository } from './repositories';
import { DEMO_SEED_ENABLED } from './config';
import { normalizedReportChannel, normalizedSlaConfig } from './report-channels';
import { ensureFindingSubItems } from './finding-support';
import { applyAuthenticatorProjection } from './credentials';
import { app } from './app-instance';
import {
  findingRecords,
  findingsReadPath,
  findingsStorage,
  postgresAuthSessions,
  securityEventLedger,
  usesSessionTable,
  workflowEventLedger,
} from './ledgers';
import {
  SECURITY_EVENT_RETENTION,
  applyBranchScopeProjection,
  assertSnapshotCarriesFindings,
  hydrateGoogleDriveOAuthCredential,
  hydrateReportCatalogConfiguration,
  initializeDurableState,
  normalizeDashboardDefinition,
  normalizeReportDefinition,
  withoutLedgerArrays,
} from './persistence';
import { sessionIdleMs } from './session-lifecycle';
import { DEMO_SEED_IDS, backfillChannelFormTemplates, backfillFindingProvenance, backfillFindingSpecialCase, backfillUserCoPlusIdentity, bootstrapAdministratorFromEnvironment, ensureHeadOfficeOrgUnit, synchronizeUserDirectoryModel } from './startup-backfill';
import { persistStartupCompatibilityState } from './startup-state';
import { bootstrapFindingsFromRecords } from './finding-storage';

/** Bước đồng bộ trước khi nạp kho: xoá dữ liệu mẫu nếu tắt demo và dựng backend phiên. */
export function prepareRuntimeState(): void {
  if (!DEMO_SEED_ENABLED) {
    appState.appUsers = [];
    // Keep the structural root while excluding all fabricated production/demo units.
    appState.orgUnits = [createHeadOfficeOrgUnit()];
    appState.auditCampaigns = [];
    appState.findings = [];
    appState.workflowEvents = [];
    appState.evidences = [];
    appState.credentialDirectory = [];
  }
  if (stateRepository instanceof PostgresStateRepository && !usesSessionTable) {
    app.log.warn('Chưa có bảng auth_sessions (migration 0132): phiên đăng nhập tạm thời nằm trong snapshot.');
  }

  appState.sessionBackend = postgresAuthSessions
    ? new TableSessionBackend(postgresAuthSessions, { idleMs: sessionIdleMs() })
    : new SnapshotSessionBackend(() => appState.authSessionStore, records => { appState.authSessions = records; });
}

/** Nạp snapshot từ kho, gán vào `appState`, chiếu lại quyền và dựng bộ điều phối ghi bền. */
export async function hydrateRuntimeState(): Promise<{ channelSlaBackfilled: boolean }> {
  const hydratedState = await stateRepository.load({
    orgUnits: appState.orgUnits, appUsers: appState.appUsers, reportChannels: appState.reportChannels, reportChannelVersions: appState.reportChannelVersions, findings: appState.findings, workflowEvents: appState.workflowEvents, evidences: appState.evidences,
    importBatches: appState.importBatches, slaExtensions: appState.slaExtensions, reportDefinitions: appState.reportDefinitions, dashboardDefinitions: appState.dashboardDefinitions, reportCatalogConfiguration: appState.reportCatalogConfiguration, securitySettings: appState.securitySettings, idempotencyRecords: appState.idempotencyRecords, findingFollows: appState.findingFollows,
    workspaceAccepted: appState.workspaceAccepted, workspaceWatchTargets: appState.workspaceWatchTargets, authSessions: appState.authSessions, auditCampaigns: appState.auditCampaigns,
    credentials: appState.credentialDirectory,
    authenticatorCredentials: appState.authenticatorCredentials,
    googleDriveOAuthCredential: appState.googleDriveOAuthCredential, securityEvents: appState.securityEvents, loginAttempts: appState.loginAttempts, usedTotpCounters: appState.usedTotpCounters, recoveryCodeSets: appState.recoveryCodeSets,
  });
  if (findingsStorage === 'records') {
    // `findingsStorage === 'records'` chỉ có khi kho là PostgreSQL.
    const postgresRepository = stateRepository as PostgresStateRepository<LocalAppState>;
    hydratedState.findings = await bootstrapFindingsFromRecords(
      hydratedState,
      await postgresRepository.hasSnapshot(),
      postgresRepository.currentVersion(),
    );
  }
  assertSnapshotCarriesFindings(hydratedState);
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
      appState.pendingWorkflowEvents = structuredClone(snapshotEvents);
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
      appState.pendingSecurityEvents = structuredClone(snapshotEvents);
    }
  }
  // Keep the exact repository snapshot as the merge base. Startup compatibility projections below
  // may remove demo records or restore structural fields before DurableStateCoordinator is created;
  // using that already-projected state as the merge base would make the first startup backfill look
  // like a concurrent edit and crash a serverless module during initialization.
  appState.repositoryHydrationBaseline = withoutLedgerArrays(hydratedState);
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
  appState.orgUnits = ensureHeadOfficeOrgUnit(hydratedState.orgUnits);
  // Older production snapshots may predate the organization baseline and contain no root at all.
  // Restore only the structural head office; real admins can then add clusters, branches and
  // departments in order without silently restoring any demo records.
  appState.appUsers = hydratedState.appUsers;
  // Mật khẩu đã lưu thắng danh sách seed: tài khoản do quản trị viên tạo phải sống qua restart.
  // Nếu state còn dữ liệu demo cũ thì nó quay lại cùng tài khoản demo: dùng npm run demo:purge để xoá hẳn.
  if (hydratedState.credentials?.length) appState.credentialDirectory = hydratedState.credentials;
  appState.reportChannels = hydratedState.reportChannels.map(normalizedReportChannel);
  appState.reportChannelVersions = hydratedState.reportChannelVersions ?? [];
  if (!appState.reportChannelVersions.length) {
    appState.reportChannelVersions = appState.reportChannels.map(channel => ({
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
    appState.reportChannels = appState.reportChannels.map(channel => {
      const slaConfig = normalizedSlaConfig(channel.slaConfig);
      if (JSON.stringify(channel.slaConfig) === JSON.stringify(slaConfig)) return channel;
      changed = true;
      return { ...channel, slaConfig };
    });
    return changed;
  })();
  appState.findings = hydratedState.findings;
  appState.findings = appState.findings.map(ensureFindingSubItems);
  appState.workflowEvents = hydratedState.workflowEvents;

  appState.evidences = hydratedState.evidences;
  if (findingsReadPath === 'sql' && findingRecords && findingsStorage !== 'records') {
    const evidenceCountById = new Map<string, number>();
    for (const evidence of appState.evidences) {
      if (evidence.status !== 'AVAILABLE') continue;
      evidenceCountById.set(evidence.findingId, (evidenceCountById.get(evidence.findingId) ?? 0) + 1);
    }
    // Không phục vụ danh sách từ một bảng chiếu thiếu dữ liệu: thiếu một phần hồ sơ là sai nghiệp vụ,
    // không phải một kết quả rỗng hợp lệ. Lệnh backfill riêng có dry-run để đối chiếu trước khi bật cờ.
    await findingRecords.assertCoverage(appState.findings, evidenceCountById);
  }
  appState.importBatches = hydratedState.importBatches;
  appState.stagingRows = hydratedState.stagingRows ?? [];
  appState.pendingEvidenceUploads = hydratedState.pendingEvidenceUploads ?? [];
  appState.slaExtensions = hydratedState.slaExtensions;
  appState.reportDefinitions = hydratedState.reportDefinitions.map(normalizeReportDefinition);
  appState.dashboardDefinitions = (hydratedState.dashboardDefinitions ?? []).map(normalizeDashboardDefinition);
  appState.reportCatalogConfiguration = hydrateReportCatalogConfiguration(hydratedState.reportCatalogConfiguration);
  appState.securitySettings = hydratedState.securitySettings ?? createDefaultSecuritySettings();
  appState.idempotencyRecords = hydratedState.idempotencyRecords ?? {};
  appState.findingFollows = hydratedState.findingFollows ?? [];
  appState.workspaceAccepted = hydratedState.workspaceAccepted ?? [];
  appState.workspaceWatchTargets = hydratedState.workspaceWatchTargets ?? [];
  appState.authSessions = usesSessionTable ? [] : hydratedState.authSessions ?? [];
  appState.authenticatorCredentials = hydratedState.authenticatorCredentials ?? [];
  appState.securityEvents = hydratedState.securityEvents ?? [];
  appState.loginAttempts = hydratedState.loginAttempts ?? [];
  appState.usedTotpCounters = hydratedState.usedTotpCounters ?? [];
  appState.recoveryCodeSets = hydratedState.recoveryCodeSets ?? [];
  appState.authSessionStore = new AuthSessionStore({ records: appState.authSessions });
  appState.auditCampaigns = hydratedState.auditCampaigns?.length ? hydratedState.auditCampaigns : appState.auditCampaigns;
  appState.googleDriveOAuthCredential = hydratedState.googleDriveOAuthCredential;

  applyAuthenticatorProjection();
  applyBranchScopeProjection();

  hydrateGoogleDriveOAuthCredential(appState.googleDriveOAuthCredential);

  initializeDurableState();
  return { channelSlaBackfilled };
}

/** Vá dữ liệu cũ lúc khởi động; ghi lại một lần nếu có bước nào đổi trạng thái. */
export async function runStartupBackfills(channelSlaBackfilled: boolean): Promise<void> {
  if ([
    channelSlaBackfilled,
    synchronizeUserDirectoryModel(),
    backfillUserCoPlusIdentity(),
    backfillChannelFormTemplates(),
    backfillFindingProvenance(),
    backfillFindingSpecialCase(),
    await bootstrapAdministratorFromEnvironment(),
  ].some(Boolean)) await persistStartupCompatibilityState();
}
