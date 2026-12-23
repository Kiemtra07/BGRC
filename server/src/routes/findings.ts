import { FastifyRequest, FastifyInstance } from 'fastify';
import { getCurrentUser } from '../runtime/access';
import {
  getScopedFindingOrThrow,
  findingDetailFor,
  withAllowedActions,
  withEvidenceProjection,
  createFindingFromDto,
  ensureFindingDriveFolder,
} from '../runtime/finding-support';
import { appState } from '../runtime/state';
import {
  PaginationQuerySchema,
  CreateFindingSubItemSchema,
  ReviewFindingSubItemsSchema,
  WebFormFindingSchema,
  SubmitRouteOptions,
  ApprovalAssignmentStage,
  SubmitRouteStep,
  NextApprovalRecipients,
  WorkflowStatus,
  UserRole,
  SetFindingSpecialCaseSchema,
  ReassignApprovalRouteSchema,
  SubmitBranchCommandSchema,
  BranchControlApproveCommandSchema,
  BranchControlRejectCommandSchema,
  BranchLeaderApproveCommandSchema,
  BranchLeaderRejectCommandSchema,
  InternalWaiveCommandSchema,
  InternalRejectCommandSchema,
  CreateEvidenceUploadSessionSchema,
  CompleteEvidenceDirectUploadSchema,
  canManageEvidenceAtBranch,
  RevokeEvidenceSchema,
  Finding,
  UserProfile,
  ApproverSelectionsDTO,
  SubmitBranchCommandDTO,
  FindingApprovalRoute,
  FindingApprovalRouteView,
  FindingApprovalStep,
  EvidenceObject,
  WorkflowEvent,
} from '../../../shared/contracts';
import { decodeFindingListCursor, encodeFindingListCursor } from '../repositories/finding-records';
import { HttpProblem, workflowErrorToProblem } from '../http/problem';
import { visibleEvidencesForFinding, reportPresentationForFinding, availableEvidencesForFinding } from '../runtime/finding-views';
import { workflowService } from '../modules/workflow/workflow-service';
import { requireRoles, requireAdmin } from '../security/access-control';
import crypto from 'node:crypto';
import {
  approvalStageForStatus,
  pinnedApproverForStage,
  eligibleRecipientsForStage,
  routeStagesFor,
  addableStagesFor,
  reassignApprovalStage,
  submitWorkflowType,
  resolveApprovalRoute,
  pinStageApprover,
  strictestWorkflowType,
} from '../modules/workflow/approval-assignment';
import { requireAppCapability } from '../runtime/capabilities';
import { defaultWorkflowConfig } from '../runtime/report-channels';
import { handoverStageLabels } from '../runtime/handover';
import { googleDriveService } from '../adapters/google-drive';
import type { PendingEvidenceUpload } from '../runtime/types';
import { validateEvidenceContent } from '../security/evidence-content';
import { initialEvidenceScanDisposition } from '../security/evidence-scan-policy';
import { type EnqueueOutboxEvent } from '../repositories/outbox';
import { applyFindingQueryFilters } from '../runtime/finding-query';
import { findingRecords, findingsReadPath } from '../runtime/ledgers';
import { idempotencyContext } from '../runtime/idempotency';
import { persistLocalState, recordWorkflowEvent } from '../runtime/persistence';
import { commitFindings } from '../runtime/finding-commit';
import { addWorkspaceTarget } from '../runtime/workspace-targets';
import { quarantineRevokedEvidenceFile } from '../runtime/evidence-cleanup';
import { findingStore } from '../runtime/finding-store';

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

// ----------------------------------------------------
// WORKFLOW COMMAND ACTIONS (P0-01 to P0-09)
// ----------------------------------------------------

/** Loại luồng theo phiên bản loại báo cáo đã ghim, chưa tính bước người nộp thêm. */
export function configuredWorkflowTypeOf(finding: Finding): 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' {
  const pinnedVersion = appState.reportChannelVersions.find(version => version.id === finding.channelVersionId);
  return pinnedVersion?.snapshot.workflowConfig?.workflowType
    ?? appState.reportChannels.find(channel => channel.id === finding.channelId)?.workflowConfig?.workflowType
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
  const eligible = eligibleRecipientsForStage(next, stage, actor.id, next.approvalRoute, appState.appUsers);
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
  const name = appState.appUsers.find(candidate => candidate.id === userId)?.fullName;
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
    requireEligibleRecipient(selected, eligibleRecipientsForStage(finding, stage, actor.id, chosen, appState.appUsers));
    chosen = pinStageApprover(chosen, stage, selected, assignedAt);
  }
}

/**
 * Tuyến duyệt hiển thị của một hồ sơ, dựng từ phiên bản loại báo cáo đã ghim trên hồ sơ nên tên
 * bước đúng với cấu hình ở "Luồng phê duyệt". Bước Lãnh đạo chi nhánh luôn có ở luồng ba cấp và chỉ
 * có ở luồng hai cấp khi hồ sơ có dấu sao; quy tắc này nằm ở `nextStatusAfterForward`, hàm này phải khớp.
 */
export function buildFindingApprovalRoute(
  finding: Finding,
  history: WorkflowEvent[] = appState.workflowEvents.filter(event => event.findingId === finding.id),
): FindingApprovalRouteView {
  const pinnedVersion = appState.reportChannelVersions.find(version => version.id === finding.channelVersionId);
  const configuredType = configuredWorkflowTypeOf(finding);
  const workflowType = workflowTypeOf(finding);
  // Bước người nộp thêm vào không có trong cấu hình loại báo cáo nên lấy tên bước mặc định của loại luồng chặt hơn.
  const configured = workflowType === configuredType
    ? pinnedVersion?.snapshot.workflowConfig?.stages
      ?? appState.reportChannels.find(channel => channel.id === finding.channelId)?.workflowConfig?.stages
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

  const nameOf = (userId?: string): string | undefined => appState.appUsers.find(candidate => candidate.id === userId)?.fullName;
  const assigneeFor = (statusCode: WorkflowStatus): string | undefined => {
    if (statusCode === 'SUBMITTED_BRANCH') return nameOf(finding.approvalRoute?.branchControllerUserId);
    if (statusCode === 'SUBMITTED_BRANCH_LEADER') return nameOf(finding.approvalRoute?.branchLeaderUserId);
    if (statusCode === 'SUBMITTED_INTERNAL') return nameOf(finding.approvalRoute?.internalApproverUserId);
    return undefined;
  };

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

// ----------------------------------------------------
// EVIDENCE & GOOGLE DRIVE API
// ----------------------------------------------------

function evidenceFolderPath(finding: Finding): string {
  const campaign = appState.auditCampaigns.find(item => item.id === finding.campaignId);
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
  const campaign = appState.auditCampaigns.find(item => item.id === finding.campaignId);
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
  const duplicate = appState.evidences.find(item => item.findingId === finding.id && item.driveFileId === uploadResult.driveFileId && item.status !== 'REVOKED');
  if (duplicate) return duplicate;
  const now = new Date().toISOString();
  const scan = initialEvidenceScanDisposition();
  const evidence: EvidenceObject = {
    id: `evi-${crypto.randomUUID()}`, findingId: finding.id, fileName, fileSize: uploadResult.fileSize, mimeType: uploadResult.mimeType,
    driveFileId: uploadResult.driveFileId, driveUrl: uploadResult.driveUrl, sha256Checksum: uploadResult.sha256Checksum,
    status: scan.status, uploadedByUserId: user.id, uploadedByName: user.fullName, uploadedByRole: user.primaryRole,
    versionNumber: 1, createdAt: now, updatedAt: now, ...(scan.notes ? { notes: scan.notes } : {}),
  };
  appState.evidences.push(evidence);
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

function evidenceOrphanRetentionMs(): number {
  const configuredHours = Number(process.env.EVIDENCE_ORPHAN_RETENTION_HOURS ?? '24');
  const hours = Number.isFinite(configuredHours)
    ? Math.min(168, Math.max(1, Math.floor(configuredHours)))
    : 24;
  return hours * 60 * 60 * 1_000;
}

// ----------------------------------------------------
// DÙNG CHUNG GIỮA CÁC ĐƯỜNG GHI VÀ BẢN CHỤP CHO ỨNG DỤNG TRÊN MÁY
// ----------------------------------------------------

const SUB_ITEM_AUTHORS: UserRole[] = ['INTERNAL_OFFICER', 'SUPERVISOR'];
const SPECIAL_CASE_ROLES: UserRole[] = ['ADMIN', 'SUPERVISOR', 'INTERNAL_OFFICER', 'INTERNAL_APPROVER', 'BRANCH_INPUT'];

export function canAddSubItem(finding: Finding, user: UserProfile): boolean {
  return SUB_ITEM_AUTHORS.some(role => user.roles.includes(role)) && finding.workflowStatus !== 'WAIVED_RESOLVED';
}

export function canAddEvidence(finding: Finding, user: UserProfile): boolean {
  return user.roles.includes('BRANCH_INPUT') && canManageEvidenceAtBranch(finding.workflowStatus);
}

/** Dấu sao chỉ đổi được khi mọi mã lỗi của khách hàng còn ở bước chi nhánh. `finding` thay cho bản đang lưu. */
export function canToggleSpecialCase(finding: Finding, user: UserProfile): boolean {
  return SPECIAL_CASE_ROLES.some(role => user.roles.includes(role)) && findingStore.byCustomer(finding.branchCode, finding.cif)
    .map(item => (item.id === finding.id ? finding : item))
    .every(item => item.workflowStatus === 'PENDING' || item.workflowStatus === 'REJECTED');
}

/** Lý do người này chưa đánh giá được ý sai sót của hồ sơ, hoặc null khi được. */
export function subItemReviewDenial(finding: Finding, user: UserProfile): HttpProblem | null {
  const branchReview = user.roles.includes('BRANCH_CONTROLLER') && finding.workflowStatus === 'SUBMITTED_BRANCH';
  const branchLeaderReview = user.roles.includes('BRANCH_LEADER') && finding.workflowStatus === 'SUBMITTED_BRANCH_LEADER';
  const internalReview = user.roles.some(role => ['SUPERVISOR', 'INTERNAL_APPROVER'].includes(role)) && finding.workflowStatus === 'SUBMITTED_INTERNAL';
  if (!branchReview && !branchLeaderReview && !internalReview) {
    return new HttpProblem(409, 'SUB_ITEM_REVIEW_NOT_ALLOWED', 'Chưa đến bước đánh giá ý sai sót', 'Tài khoản hoặc trạng thái hồ sơ không phù hợp để đánh giá từng ý sai sót.');
  }
  const reviewStage = approvalStageForStatus(finding.workflowStatus);
  const assignedReviewer = reviewStage ? pinnedApproverForStage(finding.approvalRoute, reviewStage) : undefined;
  if (assignedReviewer && assignedReviewer !== user.id) {
    return new HttpProblem(403, 'APPROVER_NOT_ASSIGNED', 'Hồ sơ đã giao cho người khác', 'Chỉ người được giao duyệt bước này mới đánh giá được các ý sai sót.');
  }
  return null;
}

export function submitRouteOptionsFor(finding: Finding, user: UserProfile): SubmitRouteOptions {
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
    const eligible = eligibleRecipientsForStage(finding, stage, user.id, undefined, appState.appUsers);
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
}

/** Danh sách người nhận chỉ dành cho người đang được chuyển bước này; người khác chỉ xem được hồ sơ thì không cần biết ai là người duyệt kế tiếp. */
export function nextApproversFor(finding: Finding, user: UserProfile): NextApprovalRecipients {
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

  const eligible = eligibleRecipientsForStage(finding, stage, user.id, finding.approvalRoute, appState.appUsers);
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
}

/** Hồ sơ sau khi nộp theo lựa chọn người duyệt, chưa ghi gì. */
export function submittedFinding(finding: Finding, dto: SubmitBranchCommandDTO, user: UserProfile): Finding {
  const configuredType = configuredWorkflowTypeOf(finding);
  const selections = dto.approverSelections ?? {};
  // Người nộp chỉ thêm được bước kiểm soát, không bỏ được bước loại báo cáo đã bắt buộc.
  const workflowType = submitWorkflowType(configuredType, selections);
  // Không chọn người nhận thì lấy người mặc định. Dấu sao quyết định có bước Lãnh đạo chi nhánh hay không.
  // Tuyến mới chỉ đặt lên bản nháp: hồ sơ đang sống chỉ nhận nó sau khi bước chuyển được chấp nhận,
  // để lệnh bị từ chối không đổi người duyệt (không tăng phiên bản, không ghi sự kiện).
  let candidate = finding;
  if (workflowType !== 'ONE_TIER') {
    const controllerUserId = selections.BRANCH_CONTROLLER ?? requireEligibleRecipient(
      dto.nextApproverUserId,
      eligibleRecipientsForStage(finding, 'BRANCH_CONTROLLER', user.id, undefined, appState.appUsers),
    );
    const approvalRoute = resolveApprovalRoute(finding, workflowType, user, appState.appUsers, new Date().toISOString(), {
      controllerUserId,
      leaderUserId: selections.BRANCH_LEADER,
      internalApproverUserId: selections.INTERNAL_APPROVER,
      previous: finding.approvalRoute,
    });
    if (!approvalRoute) {
      throw new HttpProblem(409, 'APPROVAL_ROUTE_UNRESOLVED', 'Chưa xác định được tuyến duyệt', 'Chi nhánh chưa có người kiểm soát hoặc lãnh đạo phù hợp để nhận hồ sơ. Hãy bổ sung người phụ trách trước khi nộp.');
    }
    candidate = { ...finding, approvalRoute };
  }
  const updated = workflowService.executeSubmitBranch(candidate, dto, user, workflowType);
  if (workflowType === 'ONE_TIER') {
    const headOfficeUserId = selections.INTERNAL_APPROVER ?? requireEligibleRecipient(
      dto.nextApproverUserId,
      eligibleRecipientsForStage(finding, 'INTERNAL_APPROVER', user.id, undefined, appState.appUsers),
    );
    if (headOfficeUserId) {
      updated.approvalRoute = {
        ...pinStageApprover(finding.approvalRoute, 'INTERNAL_APPROVER', headOfficeUserId, new Date().toISOString()),
        assignedByUserId: user.id,
      };
    }
  }
  updated.routeWorkflowType = workflowType !== configuredType ? workflowType : undefined;
  return updated;
}

/** Hồ sơ đầy đủ mà các đường ghi ý sai sót và dấu sao trả về. */
function writtenFinding(finding: Finding, history: WorkflowEvent[] = appState.workflowEvents.filter(event => event.findingId === finding.id)) {
  return {
    ...finding,
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history,
  };
}

/** Khóa chống lặp cho đường ghi mà giao diện web không gửi khóa: chỉ dùng khi lời gọi có gửi. */
async function optionalIdempotency(request: FastifyRequest, user: UserProfile, body: unknown) {
  return request.headers['idempotency-key'] ? idempotencyContext<ReturnType<typeof writtenFinding>>(request, user, body) : undefined;
}

export function registerFindingRoutes(app: FastifyInstance): void {

  app.put('/api/v1/findings/:id/follow', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    if (!appState.findingFollows.some(item => item.userId === user.id && item.findingId === finding.id)) {
      appState.findingFollows.push({ userId: user.id, findingId: finding.id, createdAt: new Date().toISOString() });
      await persistLocalState();
    }
    return { findingId: finding.id, isFollowing: true };
  });

  app.delete('/api/v1/findings/:id/follow', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    appState.findingFollows = appState.findingFollows.filter(item => item.userId !== user.id || item.findingId !== finding.id);
    await persistLocalState();
    return { findingId: finding.id, isFollowing: false };
  });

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

    const result = applyFindingQueryFilters(findingStore.inScope(user), query);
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
    return findingDetailFor(getScopedFindingOrThrow(req.params.id, user), user);
  });

  app.post('/api/v1/findings/:id/sub-items', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    requireRoles(user, SUB_ITEM_AUTHORS);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = CreateFindingSubItemSchema.parse(req.body);
    const idempotency = await optionalIdempotency(req, user, dto);
    if (idempotency?.replay) return reply.code(201).send(idempotency.replay);
    if (finding.workflowStatus === 'WAIVED_RESOLVED') {
      throw new HttpProblem(409, 'FINDING_ALREADY_RESOLVED', 'Hồ sơ đã đóng', 'Không thể bổ sung ý sai sót vào hồ sơ đã đóng.');
    }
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
    const response = writtenFinding(finding);
    await commitFindings(idempotency ? { completeIdempotency: { context: idempotency, response } } : {});
    return reply.code(201).send(response);
  });

  app.post('/api/v1/findings/:id/sub-items/review', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = ReviewFindingSubItemsSchema.parse(req.body);
    const idempotency = await optionalIdempotency(req, user, dto);
    if (idempotency?.replay) return idempotency.replay;
    const denial = subItemReviewDenial(finding, user);
    if (denial) throw denial;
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
    const reviewEvent: WorkflowEvent = {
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
    };
    // Sự kiện vào sổ ngay trong lần ghi dưới đây, nên câu trả lời kể luôn nó.
    const response = writtenFinding(finding, [...appState.workflowEvents.filter(event => event.findingId === finding.id), reviewEvent]);
    await commitFindings({ events: [reviewEvent], ...(idempotency ? { completeIdempotency: { context: idempotency, response } } : {}) });
    return response;
  });

  // Finding: Create via Web Form (Direct Ingestion)
  app.post('/api/v1/findings', async (req: FastifyRequest<{ Body: any }>) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, 'CREATE_FINDING');
    const b = WebFormFindingSchema.parse(req.body);
    const newFinding = createFindingFromDto(b, user, `find-${crypto.randomUUID()}`);
    await ensureFindingDriveFolder(newFinding);

    findingStore.addNewest(newFinding);
    await commitFindings();
    return newFinding;
  });

  app.get('/api/v1/findings/:id/submit-route-options', async (req: FastifyRequest<{ Params: { id: string } }>): Promise<SubmitRouteOptions> => {
    const user = getCurrentUser(req);
    return submitRouteOptionsFor(getScopedFindingOrThrow(req.params.id, user), user);
  });

  app.get('/api/v1/findings/:id/next-approvers', async (req: FastifyRequest<{ Params: { id: string } }>): Promise<NextApprovalRecipients> => {
    const user = getCurrentUser(req);
    return nextApproversFor(getScopedFindingOrThrow(req.params.id, user), user);
  });

  // Dấu sao thuộc về khách hàng trong một chi nhánh, không thuộc riêng từng mã lỗi.
  // Chỉ đổi được khi toàn bộ mã lỗi của khách hàng vẫn ở bước chi nhánh; bật dấu sao cũng
  // tự đưa khách hàng vào danh sách Theo dõi của chính người thao tác.
  app.put('/api/v1/findings/:id/special-case', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    requireRoles(user, SPECIAL_CASE_ROLES);
    const dto = SetFindingSpecialCaseSchema.parse(req.body);
    const idempotency = await optionalIdempotency(req, user, dto);
    if (idempotency?.replay) return idempotency.replay;
    if (dto.expectedVersion !== finding.version) {
      throw new HttpProblem(409, 'VERSION_CONFLICT', 'Xung đột phiên bản', `Hồ sơ đã được cập nhật (version hiện tại: ${finding.version}, expected: ${dto.expectedVersion}). Hãy tải lại rồi đánh dấu.`);
    }
    // Dấu sao thuộc về cả khách hàng trong chi nhánh, nên khóa và áp dụng cho mọi hồ sơ của họ chứ không
    // chỉ phần người gọi nhìn thấy. Nếu không, người chỉ có phạm vi một phòng đổi được luồng duyệt của
    // những hồ sơ ở phòng khác đã nộp.
    const customerFindings = findingStore.byCustomer(finding.branchCode, finding.cif);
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
      await addWorkspaceTarget(appState.workspaceWatchTargets, {
        targetType: 'CUSTOMER',
        branchCode: finding.branchCode,
        cif: finding.cif,
      }, user);
    }
    const response = writtenFinding(finding);
    await commitFindings(idempotency ? { completeIdempotency: { context: idempotency, response } } : {});
    return response;
  });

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
    const eligible = eligibleRecipientsForStage(finding, dto.stage, pinnedApproverForStage(route, dto.stage) ?? '', route, appState.appUsers);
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
    const assignmentEvent: WorkflowEvent = {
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
    };
    await commitFindings({
      events: [assignmentEvent],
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
      const updated = submittedFinding(finding, dto, user);
      Object.assign(finding, updated);

      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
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

      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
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

      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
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
      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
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
      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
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

      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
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

      const workflowEvent: WorkflowEvent = {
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
      };

      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });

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
    appState.pendingEvidenceUploads.push(pendingUpload);
    try {
      await persistLocalState();
    } catch (error) {
      appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter(upload => upload.id !== pendingUpload.id);
      await googleDriveService.deleteEvidenceFile(session.driveFileId).catch(() => undefined);
      throw error;
    }
    return { ...session, expiresAt: pendingUpload.expiresAt };
  });

  app.post('/api/v1/findings/:id/evidence/complete', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);
    const dto = CompleteEvidenceDirectUploadSchema.parse(req.body);
    const fileName = googleDriveService.validateUploadMetadata(dto.fileName, dto.mimeType, dto.fileSize);
    const pendingUpload = appState.pendingEvidenceUploads.find(upload => (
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
    appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter(upload => upload.id !== pendingUpload.id);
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
    const evidence = appState.evidences.find(item => (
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
}
