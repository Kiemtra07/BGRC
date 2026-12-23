/**
 * Các hàm dùng chung để dựng, chuẩn hoá và trình bày hồ sơ phát hiện.
 */
import {
  Finding,
  UserProfile,
  ReportChannel,
  WebFormFindingDTO,
} from '../../../shared/contracts';
import { appState } from './state';
import { hasFindingAccess } from '../security/access-control';
import { HttpProblem } from '../http/problem';
import { reportPresentationForFinding, availableEvidencesForFinding, visibleEvidencesForFinding } from './finding-views';
import { workflowService } from '../modules/workflow/workflow-service';
import crypto from 'node:crypto';
import { canAccessCampaign } from '../modules/campaigns/campaign-service';
import { addSlaDays, toCalendarDateString, slaWorker } from '../worker/sla-worker';
import { appsScriptDriveGateway } from '../adapters/apps-script-drive';
import { findingStore } from './finding-store';

/** Hồ sơ cũ chỉ có cờ `approvalRoute.requiresBranchLeaderApproval`; chuyển cờ đó sang dấu sao `isSpecialCase` cho hồ sơ chưa có. */
export function normalizeFindingSpecialCase(finding: Finding): Finding {
  if (typeof finding.isSpecialCase === 'boolean') return finding;
  return { ...finding, isSpecialCase: Boolean(finding.approvalRoute?.requiresBranchLeaderApproval) };
}

export function getScopedFindingOrThrow(id: string, user: UserProfile): Finding {
  const finding = findingStore.get(id);
  if (!finding || !hasFindingAccess(user, finding)) {
    throw new HttpProblem(404, 'FINDING_NOT_FOUND', 'Không tìm thấy hồ sơ', 'Hồ sơ không tồn tại hoặc nằm ngoài phạm vi dữ liệu được cấp.');
  }
  return finding;
}

export function ensureFindingSubItems(finding: Finding): Finding {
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

export function withEvidenceProjection(finding: Finding): Finding {
  return { ...finding, ...reportPresentationForFinding(finding), evidenceCount: availableEvidencesForFinding(finding.id).length };
}

/** Gắn danh sách lệnh người xem làm được vào bản trả về cho giao diện. Không ghi vào state. */
export function withAllowedActions<T extends Finding>(finding: T, user: UserProfile) {
  return { ...finding, allowedActions: workflowService.allowedCommands(finding, user) };
}

/** Bản đầy đủ của một hồ sơ như `GET /findings/:id` trả, dùng chung với bản chụp đồng bộ để hai nơi không lệch. */
export function findingDetailFor(finding: Finding, user: UserProfile) {
  return {
    ...finding,
    ...reportPresentationForFinding(finding),
    allowedActions: workflowService.allowedCommands(finding, user),
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history: appState.workflowEvents.filter(event => event.findingId === finding.id),
  };
}

export function validateDynamicPayload(channel: ReportChannel, dto: WebFormFindingDTO): void {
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

export function createFindingFromDto(dto: WebFormFindingDTO, user: UserProfile, id = `find-${crypto.randomUUID()}`): Finding {
  const channel = appState.reportChannels.find(item => item.id === dto.channelId && item.isActive);
  if (!channel) {
    throw new HttpProblem(422, 'CHANNEL_NOT_ACTIVE', 'Kênh báo cáo không hợp lệ', 'Kênh báo cáo không tồn tại hoặc đã ngừng hoạt động.');
  }
  const campaign = dto.campaignId ? appState.auditCampaigns.find(item => item.id === dto.campaignId) : undefined;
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

export function assertFindingCreationAccess(user: UserProfile, finding: Finding): void {
  if (user.roles.includes('ADMIN')) return;
  if (user.scopes.length === 0) {
    throw new HttpProblem(403, 'USER_ASSIGNMENT_REQUIRED', 'Tài khoản chưa được phân luồng', 'Tài khoản đã tạo nhưng chưa được phân vào nhóm, cụm, chi nhánh hoặc phòng ban nên chưa thể tạo hồ sơ.');
  }
  if (!hasFindingAccess(user, finding)) {
    throw new HttpProblem(403, 'FINDING_SCOPE_FORBIDDEN', 'Ngoài phạm vi dữ liệu', 'Hồ sơ thuộc cụm, chi nhánh hoặc phòng ban ngoài phạm vi được phân công.');
  }
  const campaign = appState.auditCampaigns.find(item => item.id === finding.campaignId);
  if (campaign && !canAccessCampaign(user, campaign)) {
    throw new HttpProblem(403, 'CAMPAIGN_NOT_AVAILABLE', 'Chuyên đề chưa được phân công', 'Tài khoản chưa được cấp quyền trên chuyên đề này.');
  }
}

export async function ensureFindingDriveFolder(finding: Finding): Promise<void> {
  const campaign = appState.auditCampaigns.find(item => item.id === finding.campaignId);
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

export function uniqueCustomerCount(items: Finding[]): number {
  return new Set(items.map(item => `${item.branchCode}:${item.cif}`)).size;
}

/**
 * A bulk import may contain hundreds of findings. Do not fan out one Drive/App Script call per row
 * at once: that can exhaust a remote quota before the batch reaches its state-write boundary.
 */
export async function ensureFindingDriveFolders(findingsToProvision: readonly Finding[]): Promise<void> {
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

