/**
 * Trạng thái dùng chung của máy chủ: danh sách đơn vị, người dùng, chuyên đề, hồ sơ, sự kiện, minh
 * chứng và các sổ ghi. Trước đây là 36 biến `let` cấp module nằm trong app.ts; gom vào một đối tượng
 * để mô-đun route tách khỏi app.ts truy cập được cùng một trạng thái, và để việc thay biến toàn cục
 * bằng kho (repository) sau này chỉ phải đổi một chỗ.
 *
 * Mô-đun này chỉ dựng giá trị ban đầu (dữ liệu mẫu và mặc định). Việc nạp từ kho lưu trữ, xoá dữ liệu
 * demo và vá bù vẫn chạy theo thứ tự cũ trong app.ts, ghi thẳng vào `appState`.
 */
import { AuthSessionStore } from '../security/session-store';
import { type SessionBackend } from '../security/session-backend';
import {
  OrgUnit,
  UserProfile,
  AuditCampaign,
  ReportChannel,
  Finding,
  WorkflowEvent,
  EvidenceObject,
  ImportBatch,
  StagingRow,
  SlaExtensionRequest,
  ReportDefinition,
  DashboardDefinition,
  SecuritySettings,
  ReportChannelVersion,
  AuthSessionRecord,
  ReportFieldKey,
  REPORT_FIELD_CATALOG,
  ReportMetricKey,
  REPORT_METRIC_CATALOG,
  ReportCatalogConfiguration,
} from '../../../shared/contracts';
import type {
  PendingEvidenceUpload,
  IdempotencyEntry,
  FindingFollow,
  WorkspaceTargetRecord,
  AuthenticatorCredential,
  GoogleDriveOAuthCredential,
  SecurityEvent,
  LoginAttemptRecord,
  UsedTotpCounterRecord,
  RecoveryCodeSet,
  CredentialEntry,
  LocalAppState,
} from './types';

// ----------------------------------------------------
// STATE REPOSITORY (In-memory seeded state synced with schema)
// ----------------------------------------------------

/**
 * The head office is the non-demo root of the organization tree. Production deliberately starts
 * without fabricated branches/users/findings, but the admin organization form still needs a stable
 * parent before a real cluster can be created. Keep this root deterministic so an empty Postgres
 * snapshot can bootstrap the real organization tree without re-enabling demo data.
 */
export function createHeadOfficeOrgUnit(): OrgUnit {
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

// Password hashes are salt$digest of the password alone, so renaming an account keeps its password.
const localCredentialDirectory = [
  { userId: 'user-admin', username: 'admin.hethong', passwordHash: 'scrypt$Iz-9-bO6hiTIOLX98U_7eA$EVcAruaxiY8MajQHWtmaspzx4cYKGqHQZ0FRYT3t8w2mRXhmv89aFfhTA6Y0FXTllT_AEz-5jPN4JLhg1xfORw' },
  { userId: 'user-internal-supervisor', username: 'linhlbk', passwordHash: 'scrypt$zAXoKo_uSEcAI8Dvpv8hRw$UJzSMH8-o7huRxrV6WFS_d_GMTCmGGbhk5HyIKGuMkZj7R5s__dIHpQyAGMyKWkbdTIwijGhdGYoUOTKzNc7QA' },
  { userId: 'user-internal-officer', username: 'bachtd', passwordHash: 'scrypt$lVdTI3PuwA54RehGTQZBxQ$IGT21IRWsvZrqmdrQ-zUJXRkaDq0YXAWN13QHvp_EcYWMcS4z6DHoTDTmJT0xT54dBLUR6Fl4C5gWOSvwTBKcw' },
  { userId: 'user-branch-635', username: 'cbht635', passwordHash: 'scrypt$UXll5zvffNMvKlxnna_zug$BtNbTsIRF1lwmfw_v6XMmUp6QlIUYNflrLcWv-za0kWtFhWN_U37jvUnqLWp_NY3jKC17qBD4Ww4cRlp5EhlrA' },
  { userId: 'user-branch-controller-635', username: 'lyltk1', passwordHash: 'scrypt$nvyImPhtUF9nPkzkyy23Mg$420xPsZvvCZdtmQphbG8SyekPNOhR4rR_BOk-LX5eLydqrAj6HnagKgple4hUgZ6IFBPMamSKwqcJj6l3Xx9xw' },
] as const;

export const defaultSlaConfig = () => ({
  defaultDays: 15,
  highRiskDays: 7,
  mediumRiskDays: 15,
  lowRiskDays: 30,
  escalationAfterDaysOverdue: 1,
  reminderDaysBefore: [3, 1],
  businessDaysOnly: false,
  holidayDates: [],
});

export const DEFAULT_REPORT_EXPORT_FIELDS = new Set<ReportFieldKey>([
  'dimension.campaign', 'dimension.campaign_decision', 'dimension.cif', 'dimension.customer', 'dimension.cluster', 'dimension.branch', 'dimension.department',
  'dimension.officer', 'dimension.error_code', 'dimension.workflow_status', 'measure.credit_balance', 'measure.exposure', 'date.deadline',
]);

// Keep every existing report rule usable after the filter-setting upgrade. Administrators can
// narrow this list in the report catalog without invalidating legacy report templates on upgrade.
export const DEFAULT_REPORT_FILTER_FIELDS = new Set<ReportFieldKey>(REPORT_FIELD_CATALOG.map(field => field.key));

// Every metric in the catalogue is derived from fields the finding already carries, so there is no
// cost to offering all of them. Keeping the built-in report presets runnable out of the box matters
// more than a conservative default; an administrator can still switch any of them off.
export const DEFAULT_REPORT_METRICS = new Set<ReportMetricKey>(REPORT_METRIC_CATALOG.map(metric => metric.key));

export function createDefaultReportCatalogConfiguration(): ReportCatalogConfiguration {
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

/**
 * System-wide security policy. MFA is deliberately not a per-account preference: the account
 * that opts out is the one an attacker picks. Enrolment stays per user because TOTP needs one
 * secret per person, but the requirement is decided here.
 */
export function createDefaultSecuritySettings(): SecuritySettings {
  return { mfaPolicy: 'DISABLED', updatedAt: new Date(0).toISOString() };
}

export interface RuntimeState {
  lastSuccessfulSlaRunAt: string | null;
  authSessionStore: AuthSessionStore;
  sessionBackend: SessionBackend;
  orgUnits: OrgUnit[];
  appUsers: UserProfile[];
  auditCampaigns: AuditCampaign[];
  reportChannels: ReportChannel[];
  findings: Finding[];
  workflowEvents: WorkflowEvent[];
  pendingWorkflowEvents: WorkflowEvent[];
  evidences: EvidenceObject[];
  importBatches: ImportBatch[];
  stagingRows: StagingRow[];
  pendingEvidenceUploads: PendingEvidenceUpload[];
  slaExtensions: SlaExtensionRequest[];
  reportDefinitions: ReportDefinition[];
  dashboardDefinitions: DashboardDefinition[];
  reportCatalogConfiguration: ReportCatalogConfiguration;
  securitySettings: SecuritySettings;
  idempotencyRecords: Record<string, IdempotencyEntry>;
  findingFollows: FindingFollow[];
  workspaceAccepted: WorkspaceTargetRecord[];
  workspaceWatchTargets: WorkspaceTargetRecord[];
  reportChannelVersions: ReportChannelVersion[];
  authSessions: AuthSessionRecord[];
  authenticatorCredentials: AuthenticatorCredential[];
  googleDriveOAuthCredential: GoogleDriveOAuthCredential | undefined;
  securityEvents: SecurityEvent[];
  pendingSecurityEvents: SecurityEvent[];
  loginAttempts: LoginAttemptRecord[];
  usedTotpCounters: UsedTotpCounterRecord[];
  recoveryCodeSets: RecoveryCodeSet[];
  credentialDirectory: CredentialEntry[];
  repositoryHydrationBaseline: LocalAppState | undefined;
  loginBurstWindowStartedAt: number;
  loginBurstCount: number;
}

export const appState: RuntimeState = {
  lastSuccessfulSlaRunAt: null,
  authSessionStore: undefined as unknown as AuthSessionStore,
  sessionBackend: undefined as unknown as SessionBackend,
  orgUnits: [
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
  ],
  appUsers: [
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
  ],
  auditCampaigns: [{
    id: 'campaign-regular-2026', code: 'TX-2026', name: 'Kiểm tra thường xuyên 2026',
    decisionNo: 'QĐ-KTNB-2026', startDate: '2026-01-01', endDate: '2026-12-31', status: 'ACTIVE',
    leadUserId: 'user-internal-supervisor',
    members: [
      { userId: 'user-internal-supervisor', memberRole: 'LEAD', assignedBranchCodes: ['635', '428', '102'] },
      { userId: 'user-internal-officer', memberRole: 'MEMBER', assignedBranchCodes: ['635', '428', '102'] },
    ],
    branchCodes: ['635', '428', '102'], reportChannelIds: ['chan-audit-bgs'], driveProvisionStatus: 'NOT_CONFIGURED',
    version: 1, createdByUserId: 'user-admin', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }],
  reportChannels: [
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
  ],
  findings: [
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
  ],
  workflowEvents: [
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
  ],
  pendingWorkflowEvents: [],
  evidences: [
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
  ],
  importBatches: [],
  stagingRows: [],
  pendingEvidenceUploads: [],
  slaExtensions: [],
  reportDefinitions: [],
  dashboardDefinitions: [],
  reportCatalogConfiguration: createDefaultReportCatalogConfiguration(),
  securitySettings: createDefaultSecuritySettings(),
  idempotencyRecords: {},
  findingFollows: [],
  workspaceAccepted: [],
  workspaceWatchTargets: [],
  reportChannelVersions: [],
  authSessions: [],
  authenticatorCredentials: [],
  googleDriveOAuthCredential: undefined,
  securityEvents: [],
  pendingSecurityEvents: [],
  loginAttempts: [],
  usedTotpCounters: [],
  recoveryCodeSets: [],
  credentialDirectory: [...localCredentialDirectory],
  repositoryHydrationBaseline: undefined,
  loginBurstWindowStartedAt: 0,
  loginBurstCount: 0,
};
