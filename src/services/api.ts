import {
  UserProfile, Finding, CustomerCase, ReportChannel, OrgUnit, DashboardSummary, ReportSummary,
  SubmitBranchCommandDTO, BranchControlApproveCommandDTO, BranchControlRejectCommandDTO,
  BranchLeaderApproveCommandDTO, BranchLeaderRejectCommandDTO, SetFindingSpecialCaseDTO,
  InternalWaiveCommandDTO, InternalRejectCommandDTO, WebFormFindingDTO, BulkFindingImportDTO, StageFindingImportDTO, CommitStagedFindingImportDTO, ScheduleStagedFindingImportDTO, ImportBatch, StagingRow,
  EvidenceObject, CreateReportDefinitionDTO, ReportDefinition, CreateDashboardDefinitionDTO, DashboardDefinition, ReportFilterQuery,
  AuditLogPage, MyWorkQueue, FindingFollowResult, CreateFindingSubItemDTO, ReviewFindingSubItemsDTO,
  FindingApprovalRouteView, NextApprovalRecipients, SubmitRouteOptions, UpdateReportDefinitionDTO, ExecuteHandoverDTO, HandoverResult, UserOpenItems,
  WorkspaceTarget, WorkspaceTargetCommandDTO, CreateUserDTO,
  ReportCatalog, ReportRunRequest, ReportRunResult, ReportExportRequest, ReportDrillRequest, ReportDrillResult,
  CreateReportChannelDTO, UpdateReportChannelDTO, ReportChannelVersion, ReportChannelIntegrationReadiness, CreateReportSpreadsheetDTO, ReportSpreadsheetResult,
  ReportCatalogConfiguration, UpdateReportCatalogConfigurationDTO, CreatedUserResponse, ResetUserPasswordDTO,
  BulkUserImportDTO, BulkUserImportResult, SecuritySettingsDTO, SecuritySettingsResponse, UpdateAuthenticatorDTO, UpdateAuthenticatorResponse, ConfirmAuthenticatorEnrollmentDTO, ConfirmAuthenticatorEnrollmentResponse,
  LoginDTO, LoginResponse, StepUpDTO,
  AuditCampaign, CampaignImportDraft, CreateAuditCampaignDTO, UpdateAuditCampaignDTO, UpdateOrgUnitDTO, UpdateUserDTO,
  BulkOrgUnitImportDTO, BulkOrgUnitImportResult,
} from '../../shared/contracts';
import { EvidenceLoadError, describeEvidenceFailure, evidenceNetworkFailure } from '../lib/evidence-errors';
import { markCachedResponse, markLiveResponse } from './connection-state';
import type { DraftChange, DraftEntry } from './grid-drafts';

export interface StagedFindingImportView {
  batch: ImportBatch;
  items: StagingRow[];
  total: number;
}

export interface StagedFindingImportCheckpoint extends ImportBatch {
  remainingRows: number;
  committedThisCheckpoint?: number;
  duplicateThisCheckpoint?: number;
  idempotentReplay?: boolean;
}

export interface BootstrapResponse {
  channels: ReportChannel[];
  campaigns: AuditCampaign[];
  branches: OrgUnit[];
  summary: DashboardSummary;
  work: MyWorkQueue;
}

export interface AdminBootstrapResponse {
  users: UserProfile[];
  orgUnits: OrgUnit[];
  channels: ReportChannel[];
}

const configuredApiBase = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '');
const API_BASE = `${configuredApiBase || '/api'}/v1`;

async function sha256File(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Firefox ignores a click on an anchor that is not in the document, and revoking the object URL in
 * the same tick can cancel the download before the browser has read the blob.
 */
function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Trần thời gian cho mỗi lần gọi API.
 *
 * Hàm serverless bị Vercel cắt ở 60 giây, nên không có request thành công nào vượt được mốc này —
 * chờ lâu hơn chỉ là đang chờ một câu trả lời không bao giờ tới. Trước khi có nó, một request treo
 * để nguyên vòng xoay trên màn hình mãi mãi: người dùng không có lỗi nào để đọc, không biết nên
 * chờ tiếp hay thử lại, và cái nút họ vừa bấm thì đã bị khoá.
 */
const REQUEST_TIMEOUT_MS = 60_000;
const unsafeHttpMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function readBrowserCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  for (const part of document.cookie.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); }
    catch { return undefined; }
  }
  return undefined;
}

export class ApiService {
  private readonly pendingCommandKeys = new Map<string, string>();
  private refreshInFlight: Promise<boolean> | undefined;
  private refreshUnavailable = false;

  private async request<T>(endpoint: string, options: RequestInit = {}, allowRefresh = true): Promise<T> {
    const providedHeaders = options.headers as Record<string, string> || {};
    const headers: Record<string, string> = options.body === undefined || options.body === null
      ? providedHeaders
      : { 'Content-Type': 'application/json', ...providedHeaders };
    const csrfToken = unsafeHttpMethods.has((options.method ?? 'GET').toUpperCase())
      ? readBrowserCookie('audit_bgs_csrf')
      : undefined;
    if (csrfToken && !headers['x-csrf-token']) headers['x-csrf-token'] = csrfToken;
    const timeoutController = new AbortController();
    const timeout = setTimeout(() => timeoutController.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      // `include` keeps the session when VITE_API_BASE_URL points to a separate API origin; it is
      // equivalent to same-origin on the Vercel deployment and the API already opts into credentials.
      res = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        credentials: 'include',
        headers,
        signal: timeoutController.signal,
      });
    } catch (reason) {
      clearTimeout(timeout);
      if (timeoutController.signal.aborted) {
        throw new ApiError(`Máy chủ không trả lời sau ${REQUEST_TIMEOUT_MS / 1000} giây. Thử lại sau ít phút.`, 0, 'API_TIMEOUT');
      }
      throw new ApiError('Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.', 0, 'API_NETWORK_ERROR');
    }
    // Đồng hồ chỉ được tắt sau khi đã đọc xong thân phản hồi, không phải ngay khi có header:
    // `fetch` trả về từ lúc header về tới nơi, phần thân vẫn còn đang chảy và vẫn treo được.
    try {
      if (!res.ok) {
        const problem = await res.json().catch(() => ({ detail: res.statusText }));
        const error = new ApiError(problem.detail || problem.title || problem.error || `HTTP ${res.status}`, res.status, problem.code);
        if (res.status === 401 && allowRefresh && endpoint !== '/auth/login' && endpoint !== '/auth/refresh') {
          if (await this.tryRefreshSession()) return this.request<T>(endpoint, options, false);
        }
        throw error;
      }
      // Cổng nội bộ gắn dấu lên phản hồi lấy từ bộ nhớ đệm khi bản web không với tới được.
      const cachedAt = res.headers.get('x-gateway-cached-at');
      if (cachedAt) markCachedResponse(cachedAt); else markLiveResponse();
      if (res.status === 204) return undefined as T;
      return await res.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Multipart uploads and binary downloads cannot use `request()` because their
   * bodies and responses are not JSON. They still target our authenticated API,
   * so they must carry the same double-submit CSRF token as every other write.
   */
  private csrfHeaders(headers: Record<string, string> = {}): Record<string, string> {
    const csrfToken = readBrowserCookie('audit_bgs_csrf');
    return csrfToken && !headers['x-csrf-token'] ? { ...headers, 'x-csrf-token': csrfToken } : headers;
  }

  private async tryRefreshSession(): Promise<boolean> {
    // Credentials mode has no refresh endpoint. Cache the documented 404 after the first probe so
    // an expired/cleared credentials session cannot add a failing round trip to every protected
    // request (including the two requests sent by a queue search).
    if (this.refreshUnavailable) return false;
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.request('/auth/refresh', { method: 'POST' }, false)
        .then(() => true)
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 404 && error.code === 'SUPABASE_AUTH_NOT_ENABLED') {
            this.refreshUnavailable = true;
          }
          return false;
        })
        .finally(() => { this.refreshInFlight = undefined; });
    }
    return this.refreshInFlight;
  }

  public login = (credentials: LoginDTO): Promise<LoginResponse> => this.request('/auth/login', {
    method: 'POST', body: JSON.stringify(credentials),
  });
  public refreshSession = (): Promise<LoginResponse> => this.request('/auth/refresh', { method: 'POST' }, false);
  public logout = (): Promise<void> => this.request('/auth/logout', { method: 'POST' });
  public getMe = (): Promise<{ user: UserProfile }> => this.request('/me');
  public getBootstrap = (): Promise<BootstrapResponse> => this.request('/bootstrap');
  public getCampaigns = (): Promise<AuditCampaign[]> => this.request('/campaigns');
  public createCampaign = (data: CreateAuditCampaignDTO): Promise<AuditCampaign> => this.request('/admin/campaigns', { method: 'POST', body: JSON.stringify(data) });
  public updateCampaign = (id: string, data: UpdateAuditCampaignDTO): Promise<AuditCampaign> => this.request(`/admin/campaigns/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  public deleteCampaign = (id: string): Promise<void> => this.request(`/admin/campaigns/${id}`, { method: 'DELETE' });
  public async importCampaignDraft(file: File): Promise<CampaignImportDraft> {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`${API_BASE}/admin/campaigns/import-draft`, { method: 'POST', credentials: 'same-origin', headers: this.csrfHeaders(), body: formData });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({ detail: response.statusText }));
      throw new ApiError(problem.detail || problem.title || `HTTP ${response.status}`, response.status, problem.code);
    }
    return response.json();
  }
  public provisionCampaignDrive = (id: string): Promise<AuditCampaign> => this.request(`/admin/campaigns/${id}/provision-drive`, { method: 'POST' });
  public getOrgUnits = (): Promise<OrgUnit[]> => this.request('/admin/org-units');
  /** Branches inside the caller's data scope; available to every role that can create a hồ sơ. */
  public getScopedBranches = (): Promise<OrgUnit[]> => this.request('/org-units/branches');
  public getUsers = (): Promise<UserProfile[]> => this.request('/admin/users');
  public getAdminBootstrap = (): Promise<AdminBootstrapResponse> => this.request('/admin/bootstrap');
  public getChannels = (): Promise<ReportChannel[]> => this.request('/admin/channels');
  public getActiveChannels = (): Promise<ReportChannel[]> => this.request('/channels/active');
  public getAuditEvents = (params: { page?: number; limit?: number; query?: string } = {}): Promise<AuditLogPage> => {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    if (params.query?.trim()) search.set('query', params.query.trim());
    return this.request(`/admin/audit-events${search.size ? `?${search}` : ''}`);
  };
  public async downloadAuditEventsCsv(query = ''): Promise<void> {
    const params = new URLSearchParams();
    if (query.trim()) params.set('query', query.trim());
    const response = await fetch(`${API_BASE}/admin/audit-events/export${params.size ? `?${params}` : ''}`, {
      credentials: 'same-origin',
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({ detail: response.statusText }));
      throw new ApiError(problem.detail || problem.title || 'Không thể tải nhật ký CSV.', response.status, problem.code);
    }
    saveBlob(await response.blob(), `nhat-ky-xu-ly-${new Date().toISOString().slice(0, 10)}.csv`);
  }
  public clearTestAuditEvents = (): Promise<{ cleared: number }> => this.request('/admin/audit-events', { method: 'DELETE' });
  /**
   * Không truyền tham số: thẻ số cho toàn bộ phạm vi dữ liệu của người đăng nhập.
   * Truyền tham số: thẻ số cho đúng tập hồ sơ mà cùng bộ lọc đó trả về ở `getFindings`.
   */
  public getDashboardSummary = (params: Record<string, string> = {}): Promise<DashboardSummary> => {
    const query = new URLSearchParams(params).toString();
    return this.request(`/dashboards/summary${query ? `?${query}` : ''}`);
  };
  private reportQuery(filters: ReportFilterQuery = {}): string {
    return new URLSearchParams(
      Object.entries(filters).filter((entry): entry is [string, string] => Boolean(entry[1])),
    ).toString();
  }

  public getReportSummary = (filters: ReportFilterQuery = {}): Promise<ReportSummary> => {
    const query = this.reportQuery(filters);
    return this.request(`/reports/summary${query ? `?${query}` : ''}`);
  };
  public getReportDefinitions = (): Promise<ReportDefinition[]> => this.request('/reports/definitions');
  public getReportCatalog = (): Promise<ReportCatalog> => this.request('/reports/catalog');
  public getReportCatalogConfiguration = (): Promise<ReportCatalogConfiguration> => this.request('/admin/report-catalog');
  public updateReportCatalogConfiguration = (data: UpdateReportCatalogConfigurationDTO): Promise<ReportCatalogConfiguration> => (
    this.request('/admin/report-catalog', { method: 'PUT', body: JSON.stringify(data) })
  );
  public runReport = (query: ReportRunRequest): Promise<ReportRunResult> => (
    this.request('/reports/runs', { method: 'POST', body: JSON.stringify(query) })
  );
  public drillReport = (request: ReportDrillRequest): Promise<ReportDrillResult> => (
    this.request('/reports/drill', { method: 'POST', body: JSON.stringify(request) })
  );
  public createReportDefinition = (data: CreateReportDefinitionDTO): Promise<ReportDefinition> => (
    this.request('/reports/definitions', { method: 'POST', body: JSON.stringify(data) })
  );
  public updateReportDefinition = (id: string, data: UpdateReportDefinitionDTO): Promise<ReportDefinition> => (
    this.request(`/reports/definitions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) })
  );
  public deleteReportDefinition = (id: string): Promise<void> => (
    this.request(`/reports/definitions/${encodeURIComponent(id)}`, { method: 'DELETE' })
  );
  public getFindingApprovalRoute = (findingId: string): Promise<FindingApprovalRouteView> => (
    this.request(`/findings/${encodeURIComponent(findingId)}/approval-route`)
  );
  public getDashboardDefinitions = (): Promise<DashboardDefinition[]> => this.request('/reports/dashboards');
  public createDashboardDefinition = (data: CreateDashboardDefinitionDTO): Promise<DashboardDefinition> => (
    this.request('/reports/dashboards', { method: 'POST', body: JSON.stringify(data) })
  );

  public createOrgUnit(data: Partial<OrgUnit>): Promise<OrgUnit> {
    return this.request('/admin/org-units', { method: 'POST', body: JSON.stringify(data) });
  }
  public updateOrgUnit(id: string, data: UpdateOrgUnitDTO): Promise<OrgUnit> {
    return this.request(`/admin/org-units/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  }
  public deleteOrgUnit(id: string): Promise<void> {
    return this.request(`/admin/org-units/${id}`, { method: 'DELETE' });
  }
  public importOrgUnits(data: BulkOrgUnitImportDTO): Promise<BulkOrgUnitImportResult> {
    return this.request('/admin/org-units/imports/commit', { method: 'POST', body: JSON.stringify(data) });
  }
  public createUser(data: CreateUserDTO): Promise<CreatedUserResponse> {
    return this.request('/admin/users', { method: 'POST', body: JSON.stringify(data) });
  }
  public updateUser(id: string, data: UpdateUserDTO): Promise<{ user: UserProfile }> {
    return this.request(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  }
  public deleteUser(id: string): Promise<void> {
    return this.request(`/admin/users/${id}`, { method: 'DELETE' });
  }
  public getUserOpenItems(id: string, toUserId?: string): Promise<UserOpenItems> {
    const query = toUserId ? `?toUserId=${encodeURIComponent(toUserId)}` : '';
    return this.request(`/admin/users/${encodeURIComponent(id)}/open-items${query}`);
  }
  public executeHandover(data: ExecuteHandoverDTO): Promise<HandoverResult> {
    return this.request('/admin/handovers', { method: 'POST', body: JSON.stringify(data) });
  }
  public importUsers(data: BulkUserImportDTO): Promise<BulkUserImportResult> {
    return this.request('/admin/users/imports/commit', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(data),
    });
  }
  public resetUserPassword(id: string, data: ResetUserPasswordDTO = {}): Promise<CreatedUserResponse> {
    return this.request(`/admin/users/${id}/password`, { method: 'POST', body: JSON.stringify(data) });
  }
  public sendUserPasswordResetEmail(id: string): Promise<void> {
    return this.request(`/admin/users/${id}/password-reset-email`, { method: 'POST' });
  }
  public updateUserAuthenticator(id: string, data: UpdateAuthenticatorDTO): Promise<UpdateAuthenticatorResponse> {
    return this.request(`/admin/users/${id}/authenticator`, { method: 'PUT', body: JSON.stringify(data) });
  }
  public confirmUserAuthenticatorEnrollment(id: string, data: ConfirmAuthenticatorEnrollmentDTO): Promise<ConfirmAuthenticatorEnrollmentResponse> {
    return this.request(`/admin/users/${id}/authenticator/confirm`, { method: 'POST', body: JSON.stringify(data) });
  }
  public issueUserAuthenticatorRecoveryCodes(id: string): Promise<{ codes: string[] }> {
    return this.request(`/admin/users/${id}/authenticator/recovery-codes`, { method: 'POST' });
  }
  public getSecuritySettings(): Promise<SecuritySettingsResponse> {
    return this.request('/admin/security-settings');
  }
  public updateSecuritySettings(data: SecuritySettingsDTO): Promise<SecuritySettingsResponse> {
    return this.request('/admin/security-settings', { method: 'PUT', body: JSON.stringify(data) });
  }
  public stepUp(data: StepUpDTO): Promise<void> {
    return this.request('/auth/step-up', { method: 'POST', body: JSON.stringify(data) });
  }
  public changePassword(data: { currentPassword?: string; password: string }): Promise<{ user: UserProfile }> {
    return this.request('/auth/password', { method: 'POST', body: JSON.stringify(data) });
  }
  public forgotPassword(email: string, redirectTo?: string): Promise<void> {
    return this.request('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email, redirectTo }) });
  }
  public createChannel(data: Partial<CreateReportChannelDTO>): Promise<ReportChannel> {
    return this.request('/admin/channels', { method: 'POST', body: JSON.stringify(data) });
  }
  public updateChannel(id: string, data: UpdateReportChannelDTO): Promise<ReportChannel> {
    return this.request(`/admin/channels/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  }
  public deleteChannel(id: string): Promise<void> {
    return this.request(`/admin/channels/${id}`, { method: 'DELETE', body: '{}' });
  }
  public getChannelVersions(id: string): Promise<ReportChannelVersion[]> {
    return this.request(`/admin/channels/${id}/versions`);
  }
  public getChannelIntegrationReadiness(id: string): Promise<ReportChannelIntegrationReadiness> {
    return this.request(`/admin/channels/${id}/integration-readiness`);
  }
  public createReportSpreadsheet(data: CreateReportSpreadsheetDTO): Promise<ReportSpreadsheetResult> {
    return this.request('/admin/report-spreadsheets', { method: 'POST', body: JSON.stringify(data) });
  }
  public getFindings(params: Record<string, string> = {}): Promise<{ items: Finding[]; total: number; page: number; limit: number; hasMore: boolean; nextCursor?: string }> {
    return this.request(`/findings?${new URLSearchParams(params).toString()}`);
  }
  public getFindingById(id: string): Promise<Finding> { return this.request(`/findings/${id}`); }
  public getNextApprovers(id: string): Promise<NextApprovalRecipients> { return this.request(`/findings/${id}/next-approvers`); }
  public getSubmitRouteOptions(id: string): Promise<SubmitRouteOptions> { return this.request(`/findings/${id}/submit-route-options`); }
  /** Bật/tắt dấu sao "trường hợp đặc biệt"; dấu sao quyết định hồ sơ có qua bước Lãnh đạo chi nhánh hay không. */
  public setSpecialCase(id: string, dto: SetFindingSpecialCaseDTO): Promise<Finding> {
    return this.request(`/findings/${id}/special-case`, { method: 'PUT', body: JSON.stringify(dto) });
  }
  public getMyWork = (): Promise<MyWorkQueue> => this.request('/workspace/my-work');

  /** Nháp đang soạn của chính người dùng, lưu ở máy chủ để không mất khi đóng trình duyệt hay đổi máy. */
  public getDrafts = (scope: string): Promise<{ scope: string; drafts: Record<string, DraftEntry> }> =>
    this.request(`/me/drafts/${encodeURIComponent(scope)}`);

  public saveDrafts = (scope: string, drafts: Record<string, DraftChange>): Promise<{ scope: string; drafts: Record<string, DraftEntry> }> =>
    this.request(`/me/drafts/${encodeURIComponent(scope)}`, { method: 'PUT', body: JSON.stringify({ drafts }) });

  /**
   * Gửi nháp lúc trang đang đóng. `keepalive` cho phép yêu cầu chạy nốt sau khi trang biến mất; không đọc
   * được kết quả, nên phần chưa lên vẫn nằm ở máy này và được gửi lại lần mở sau.
   */
  public saveDraftsOnClose(scope: string, drafts: Record<string, DraftChange>): void {
    try {
      void fetch(`${API_BASE}/me/drafts/${encodeURIComponent(scope)}`, {
        method: 'PUT',
        keepalive: true,
        credentials: 'include',
        headers: this.csrfHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ drafts }),
      }).catch(() => undefined);
    } catch {
      // Thân yêu cầu quá lớn cho keepalive: bỏ qua, nháp vẫn nằm ở máy này.
    }
  }
  public followFinding = (id: string): Promise<FindingFollowResult> => this.request(`/findings/${id}/follow`, { method: 'PUT' });
  public unfollowFinding = (id: string): Promise<FindingFollowResult> => this.request(`/findings/${id}/follow`, { method: 'DELETE' });
  public acceptWork = (dto: WorkspaceTargetCommandDTO): Promise<WorkspaceTarget> => this.request('/workspace/accepted', { method: 'PUT', body: JSON.stringify(dto) });
  public releaseWork = (id: string): Promise<void> => this.request(`/workspace/accepted/${id}`, { method: 'DELETE' });
  public watchTarget = (dto: WorkspaceTargetCommandDTO): Promise<WorkspaceTarget> => this.request('/workspace/watch-targets', { method: 'PUT', body: JSON.stringify(dto) });
  public unwatchTarget = (id: string): Promise<void> => this.request(`/workspace/watch-targets/${id}`, { method: 'DELETE' });
  public setWatchPriority = (id: string, isPriority: boolean): Promise<WorkspaceTarget> => this.request(`/workspace/watch-targets/${id}/priority`, { method: 'PATCH', body: JSON.stringify({ isPriority }) });
  public createFindingSubItem = (id: string, dto: CreateFindingSubItemDTO): Promise<Finding> => (
    this.request(`/findings/${id}/sub-items`, { method: 'POST', body: JSON.stringify(dto) })
  );
  public reviewFindingSubItems = (id: string, dto: ReviewFindingSubItemsDTO): Promise<Finding> => (
    this.request(`/findings/${id}/sub-items/review`, { method: 'POST', body: JSON.stringify(dto) })
  );
  public getCustomerCase(cif: string, branchCode?: string): Promise<CustomerCase> {
    const query = branchCode ? `?branchCode=${encodeURIComponent(branchCode)}` : '';
    return this.request(`/customers/${encodeURIComponent(cif)}/case${query}`);
  }
  public createFinding(data: WebFormFindingDTO): Promise<Finding> {
    return this.request('/findings', { method: 'POST', body: JSON.stringify(data) });
  }
  public createFindings(rows: WebFormFindingDTO[]): Promise<{ batchId: string; customerCount: number; findingCount: number; duplicateCount: number; findings: Finding[] }> {
    return this.importFindings({ sourceFileName: 'web-form-batch', sourceType: 'WEB_FORM', atomic: true, rows });
  }
  public importFindings(data: BulkFindingImportDTO): Promise<{ batchId: string; customerCount: number; findingCount: number; duplicateCount: number; findings: Finding[] }> {
    return this.request('/imports/findings', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(data),
    });
  }
  public stageFindingImport(data: StageFindingImportDTO, idempotencyKey = crypto.randomUUID()): Promise<ImportBatch> {
    return this.request('/imports/findings/stage', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(data),
    });
  }
  public getStagedFindingImport(batchId: string): Promise<StagedFindingImportView> {
    return this.request(`/imports/findings/${encodeURIComponent(batchId)}/staging`);
  }
  public commitStagedFindingImport(batchId: string, data: CommitStagedFindingImportDTO, idempotencyKey = crypto.randomUUID()): Promise<StagedFindingImportCheckpoint> {
    return this.request(`/imports/findings/${encodeURIComponent(batchId)}/commit`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(data),
    });
  }
  public scheduleStagedFindingImportBackground(batchId: string, data: ScheduleStagedFindingImportDTO, idempotencyKey = crypto.randomUUID()): Promise<StagedFindingImportCheckpoint> {
    return this.request(`/imports/findings/${encodeURIComponent(batchId)}/background`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(data),
    });
  }
  public async previewFindingDocx(file: File): Promise<{ fileName: string; rows: Array<{ rowNumber: number; cif: string; customerName: string; branchCode: string; branchName: string; errorCode: string; errorTitle: string; description: string; department?: string; decisionNo?: string }> }> {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`${API_BASE}/imports/findings/docx-preview`, { method: 'POST', credentials: 'same-origin', headers: this.csrfHeaders(), body: formData });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({ detail: response.statusText }));
      throw new ApiError(problem.detail || problem.title || 'Không thể đọc DOCX.', response.status, problem.code);
    }
    return response.json();
  }
  public async previewFindingDocument(file: File): Promise<{ fileName: string; rows: Array<{ rowNumber: number; cif: string; customerName: string; branchCode: string; branchName: string; errorCode: string; errorTitle: string; description: string; department?: string; decisionNo?: string }> }> {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`${API_BASE}/imports/findings/document-preview`, { method: 'POST', credentials: 'same-origin', headers: this.csrfHeaders(), body: formData });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({ detail: response.statusText }));
      throw new ApiError(problem.detail || problem.title || 'Không thể đọc tiểu biên bản.', response.status, problem.code);
    }
    return response.json();
  }

  private async workflowCommand<T extends { expectedVersion: number }>(endpoint: string, dto: T): Promise<Finding> {
    const operationKey = `${endpoint}:${dto.expectedVersion}`;
    const idempotencyKey = this.pendingCommandKeys.get(operationKey) ?? crypto.randomUUID();
    this.pendingCommandKeys.set(operationKey, idempotencyKey);
    try {
      const response = await this.request<Finding>(endpoint, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(dto),
      });
      // A definitive server response (including 4xx/5xx) means this browser can begin a fresh
      // operation. A timeout/network failure is ambiguous: the server may have committed just
      // before the connection broke, so retain this key for the exact retry.
      this.pendingCommandKeys.delete(operationKey);
      return response;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 0) {
        this.pendingCommandKeys.delete(operationKey);
      }
      throw error;
    }
  }

  public submitBranch(id: string, dto: SubmitBranchCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/submit-branch`, dto);
  }
  public branchControlApprove(id: string, dto: BranchControlApproveCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/branch-control-approve`, dto);
  }
  public branchControlReject(id: string, dto: BranchControlRejectCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/branch-control-reject`, dto);
  }
  public branchLeaderApprove(id: string, dto: BranchLeaderApproveCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/branch-leader-approve`, dto);
  }
  public branchLeaderReject(id: string, dto: BranchLeaderRejectCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/branch-leader-reject`, dto);
  }
  public internalWaive(id: string, dto: InternalWaiveCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/internal-waive`, dto);
  }
  public internalReject(id: string, dto: InternalRejectCommandDTO): Promise<Finding> {
    return this.workflowCommand(`/findings/${id}/actions/internal-reject`, dto);
  }

  public async uploadEvidence(id: string, file: File): Promise<EvidenceObject> {
    const sha256Checksum = await sha256File(file);
    const session = await this.request<{ uploadMode: 'local' } | { uploadMode: 'google-drive'; uploadUrl: string; driveFileId: string; fileName: string; mimeType: string; fileSize: number; sha256Checksum: string }>(`/findings/${id}/evidence/upload-session`, {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, mimeType: file.type, fileSize: file.size, sha256Checksum }),
    });
    if (session.uploadMode === 'google-drive') {
      const uploaded = await fetch(session.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type, 'Content-Range': `bytes 0-${file.size - 1}/${file.size}` },
        body: file,
      });
      if (!uploaded.ok) throw new Error(`Không thể tải tệp lên Google Drive (HTTP ${uploaded.status}).`);
      return this.request(`/findings/${id}/evidence/complete`, {
        method: 'POST',
        body: JSON.stringify({ driveFileId: session.driveFileId, fileName: session.fileName, mimeType: session.mimeType, fileSize: session.fileSize, sha256Checksum: session.sha256Checksum }),
      });
    }
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${API_BASE}/findings/${id}/evidence`, { method: 'POST', credentials: 'same-origin', headers: this.csrfHeaders(), body: formData });
    if (!res.ok) {
      const problem = await res.json().catch(() => ({ detail: res.statusText }));
      throw new Error(problem.detail || problem.title || `HTTP ${res.status}`);
    }
    return res.json();
  }
  public revokeEvidence(findingId: string, evidenceId: string, reason: string): Promise<void> {
    return this.request(`/findings/${findingId}/evidence/${evidenceId}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    });
  }
  public async getEvidenceBlob(evidence: EvidenceObject): Promise<Blob> {
    let res: Response;
    try {
      res = await fetch(evidence.driveUrl, { credentials: 'same-origin' });
    } catch {
      throw new EvidenceLoadError(evidenceNetworkFailure);
    }
    if (!res.ok) {
      const problem = await res.json().catch(() => ({})) as { code?: string };
      throw new EvidenceLoadError(describeEvidenceFailure(res.status, problem.code));
    }
    return res.blob();
  }
  public async getEvidenceBlobUrl(evidence: EvidenceObject): Promise<string> {
    return URL.createObjectURL(await this.getEvidenceBlob(evidence));
  }
  public async downloadFindingsCsv(filters: ReportFilterQuery = {}): Promise<void> {
    const query = this.reportQuery(filters);
    const res = await fetch(`${API_BASE}/reports/findings.csv${query ? `?${query}` : ''}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Không thể xuất báo cáo CSV.');
    saveBlob(await res.blob(), `audit-bgs-findings-${new Date().toISOString().slice(0, 10)}.csv`);
  }
  private async downloadReport(request: Omit<ReportExportRequest, 'format'>, format: ReportExportRequest['format']): Promise<void> {
    const res = await fetch(`${API_BASE}/reports/exports`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: this.csrfHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ...request, format }),
    });
    if (!res.ok) {
      const problem = await res.json().catch(() => ({ detail: 'Không thể xuất báo cáo.' }));
      throw new Error(problem.detail || problem.title || 'Không thể xuất báo cáo.');
    }
    // Tên tệp do máy chủ đặt theo tên báo cáo; thiếu thì dùng tên chung để vẫn tải được.
    saveBlob(await res.blob(), filenameFromDisposition(res.headers.get('content-disposition')) ?? `audit-bgs-report-${new Date().toISOString().slice(0, 10)}.${format}`);
  }
  public async downloadReportCsv(request: Omit<ReportExportRequest, 'format'>): Promise<void> {
    return this.downloadReport(request, 'csv');
  }
  public async downloadReportHtml(request: Omit<ReportExportRequest, 'format'>): Promise<void> {
    return this.downloadReport(request, 'html');
  }
  public async downloadReportXlsx(request: Omit<ReportExportRequest, 'format'>): Promise<void> {
    return this.downloadReport(request, 'xlsx');
  }
}

/** Tên tệp trong Content-Disposition, ưu tiên dạng filename* (UTF-8) để giữ tiếng Việt có dấu. */
export function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded.trim()); } catch { /* rơi xuống tên thường */ }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1];
}

export const api = new ApiService();
