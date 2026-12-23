/**
 * Kiểu dữ liệu của trạng thái máy chủ, trước đây khai báo ngay trong app.ts.
 */
import {
  WorkspaceTargetCommandDTO,
  OrgUnit,
  UserProfile,
  ReportChannel,
  ReportChannelVersion,
  Finding,
  WorkflowEvent,
  EvidenceObject,
  ImportBatch,
  StagingRow,
  SlaExtensionRequest,
  ReportDefinition,
  DashboardDefinition,
  ReportCatalogConfiguration,
  SecuritySettings,
  AuthSessionRecord,
  AuditCampaign,
} from '../../../shared/contracts';
import type { ApprovalAssignmentHistoryWrite } from '../repositories/approval-assignment-history';
import type { EnqueueOutboxEvent } from '../repositories/outbox';

export interface PendingEvidenceUpload {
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

export interface IdempotencyEntry {
  requestHash: string;
  response: unknown;
  /** Thời điểm ghi, để dọn theo hạn. Bản ghi từ phiên bản cũ không có trường này. */
  storedAt?: string;
}

export interface FindingFollow {
  userId: string;
  findingId: string;
  createdAt: string;
}

export interface WorkspaceTargetRecord extends WorkspaceTargetCommandDTO {
  id: string;
  userId: string;
  createdAt: string;
  isPriority?: boolean;
  prioritizedAt?: string;
}

export interface AuthenticatorCredential {
  userId: string;
  encryptedSecret: string;
  /** `configuredAt` is retained to treat secrets written before two-step enrolment as confirmed. */
  configuredAt?: string;
  issuedAt?: string;
  confirmedAt?: string;
}

export interface GoogleDriveOAuthCredential {
  encryptedRefreshToken: string;
  connectedByUserId: string;
  connectedAt: string;
}

/**
 * Nhật ký an ninh, tách khỏi workflowEvents.
 *
 * workflowEvents chỉ ghi việc hồ sơ đi qua các bước duyệt. Những hành vi có sức phá hoại lớn nhất
 * lại nằm ngoài đó: đăng nhập, cấp tài khoản, đặt lại mật khẩu, đấu nối Google Drive, và đặc biệt
 * là **xuất dữ liệu**: một tài khoản phạm vi ALL có thể tải toàn bộ hồ sơ mà trước đây không để
 * lại dấu vết nào. Với hệ thống kiểm toán nội bộ ngân hàng đó là khoảng trống tuân thủ.
 */
export type SecurityEventType =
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
  | 'DATA_EVIDENCE_DOWNLOADED'
  | 'OFFLINE_ACTION_SYNCED';

export interface SecurityEvent {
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

/**
 * Đếm số lần đăng nhập sai theo **tên đăng nhập đã chuẩn hoá, bất kể tài khoản có tồn tại hay
 * không**: nếu chỉ đếm cho tài khoản có thật thì phản hồi 429 sẽ trở thành máy dò xem username
 * nào tồn tại. Bộ đếm nằm trong state bền vững nên khoá vẫn có hiệu lực khi Vercel dựng instance
 * mới; đây là lý do không dùng bộ đếm trong RAM cho lớp bảo vệ này.
 */
export interface LoginAttemptRecord {
  key: string;
  failedCount: number;
  firstFailedAt: string;
  lastFailedAt: string;
  lockedUntil?: string;
}

/** A successfully used OTP must not be accepted a second time during its validity window. */
export interface UsedTotpCounterRecord {
  userId: string;
  counter: number;
  usedAt: string;
}

export interface RecoveryCodeSet {
  userId: string;
  codeHashes: string[];
  issuedAt: string;
}

export interface LocalAppState {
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

export interface CredentialEntry { userId: string; username: string; passwordHash: string }

/** Dữ liệu một lần ghi trạng thái xuống kho, kèm các việc phải làm cùng giao dịch. */
export interface PersistLocalStateOptions {
  completeIdempotency?: {
    context: IdempotencyContext<unknown>;
    response: unknown;
    status?: number;
  };
  approvalAssignmentHistory?: readonly ApprovalAssignmentHistoryWrite[];
  outboxEvents?: readonly EnqueueOutboxEvent[];
}

/** Ngữ cảnh khoá chống lặp của một yêu cầu ghi. */
export interface IdempotencyContext<T> {
  cacheKey?: string;
  requestHash?: string;
  claimToken?: string;
  method: string;
  path: string;
  replay?: T;
  claimed?: boolean;
}

/** Kết quả một lần chạy checkpoint nhập dữ liệu: lô nhập cùng số dòng còn lại. */
export type StagedFindingImportCheckpointResponse = ImportBatch & {
  remainingRows: number;
  committedThisCheckpoint?: number;
  duplicateThisCheckpoint?: number;
  idempotentReplay?: boolean;
};

/** Phần của phản hồi mà code đặt cookie cần: chỉ việc ghi header. */
export type CookieReply = { header(name: string, value: string | string[]): unknown };
