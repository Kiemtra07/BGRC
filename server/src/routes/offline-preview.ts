/**
 * Phần bản chụp cho ứng dụng làm việc khi mất mạng. Web tính sẵn hồ sơ và tuyến duyệt sau từng lệnh
 * người dùng được phép, bằng đúng hàm của các đường ghi, để ứng dụng chỉ việc áp vào mà không phải
 * giữ một bộ luật thứ hai. Không hàm nào ở đây sửa dữ liệu.
 */
import { appState } from '../runtime/state';
import { withAllowedActions } from '../runtime/finding-support';
import { HttpProblem } from '../http/problem';
import { workflowService, WorkflowError } from '../modules/workflow/workflow-service';
import type {
  ApproverSelectionsDTO, Finding, FindingApprovalRouteView, NextApprovalRecipients, StageCommand,
  SubmitRouteOptions, UserProfile, WorkflowEvent,
} from '../../../shared/contracts';
import {
  buildFindingApprovalRoute, canAddEvidence, canAddSubItem, canToggleSpecialCase, configuredWorkflowTypeOf,
  nextApproversFor, submitRouteOptionsFor, submittedFinding, subItemReviewDenial,
} from './findings';

/** Những trường một lệnh chuyển bước đổi trên hồ sơ. Phiên bản và thời điểm do ứng dụng tự ghi. */
const OUTCOME_FIELDS = [
  'workflowStatus', 'slaStatus', 'allowedActions', 'approvalRoute', 'routeWorkflowType',
  'rejectedFromStage', 'rejectionReason', 'rejectedByUserName', 'rejectedAt',
] as const;

export interface OfflineFlags {
  addSubItem: boolean;
  reviewSubItems: boolean;
  addEvidence: boolean;
  setSpecialCase: boolean;
}

export interface OfflineOutcome {
  finding: Record<string, unknown>;
  route: FindingApprovalRouteView;
  can: OfflineFlags;
}

export interface OfflineBlock {
  /** Khóa là tên lệnh; lệnh nộp có thêm `+TWO_TIER`, `+THREE_TIER` theo người nhận người nộp chọn. */
  actions: Record<string, OfflineOutcome>;
  can: OfflineFlags;
  submitOptions?: SubmitRouteOptions;
  nextApprovers?: NextApprovalRecipients;
  /** Cùng hồ sơ khi đảo dấu sao, để đánh dấu lúc mất mạng rồi vẫn nộp đúng tuyến. */
  toggled?: OfflineBlock & { route: FindingApprovalRouteView };
}

function flags(finding: Finding, user: UserProfile): OfflineFlags {
  return {
    addSubItem: canAddSubItem(finding, user),
    reviewSubItems: !subItemReviewDenial(finding, user),
    addEvidence: canAddEvidence(finding, user),
    setSpecialCase: canToggleSpecialCase(finding, user),
  };
}

/** Hồ sơ sau lệnh, hoặc undefined khi web chưa cho chạy (ví dụ chi nhánh chưa có người nhận). */
function applied(finding: Finding, command: StageCommand, user: UserProfile, selections?: ApproverSelectionsDTO): Finding | undefined {
  const base = { expectedVersion: finding.version };
  try {
    switch (command) {
      case 'SUBMIT_BRANCH': return submittedFinding(finding, { ...base, resolutionNotes: '', approverSelections: selections }, user);
      case 'BRANCH_CONTROL_APPROVE': return workflowService.executeBranchControlApprove(finding, base, user);
      case 'BRANCH_CONTROL_REJECT': return workflowService.executeBranchControlReject(finding, { ...base, reason: '' }, user);
      case 'BRANCH_LEADER_APPROVE': return workflowService.executeBranchLeaderApprove(finding, base, user);
      case 'BRANCH_LEADER_REJECT': return workflowService.executeBranchLeaderReject(finding, { ...base, reason: '' }, user);
      case 'INTERNAL_WAIVE': return workflowService.executeInternalWaive(finding, { ...base, decisionNumber: '' }, user);
      case 'INTERNAL_REJECT': return workflowService.executeInternalReject(finding, { ...base, reason: '' }, user);
      default: return undefined;
    }
  } catch (error) {
    if (error instanceof HttpProblem || error instanceof WorkflowError) return undefined;
    throw error;
  }
}

function outcome(before: Finding, after: Finding, command: StageCommand, user: UserProfile, history: WorkflowEvent[]): OfflineOutcome {
  const event: WorkflowEvent = {
    id: 'evt-preview', findingId: before.id, command, fromStatus: before.workflowStatus, toStatus: after.workflowStatus,
    actorUserId: user.id, actorName: user.fullName, actorRole: user.primaryRole, createdAt: new Date().toISOString(),
  };
  const shown = withAllowedActions(after, user) as unknown as Record<string, unknown>;
  return {
    finding: Object.fromEntries(OUTCOME_FIELDS.flatMap(field => (shown[field] === undefined ? [] : [[field, shown[field]]]))),
    route: buildFindingApprovalRoute(after, [...history, event]),
    can: flags(after, user),
  };
}

function blockFor(finding: Finding, user: UserProfile, history: WorkflowEvent[]): OfflineBlock {
  const submitOptions = submitRouteOptionsFor(finding, user);
  const nextApprovers = nextApproversFor(finding, user);
  const actions: OfflineBlock['actions'] = {};
  const add = (key: string, command: StageCommand, selections?: ApproverSelectionsDTO): void => {
    const after = applied(finding, command, user, selections);
    if (after) actions[key] = outcome(finding, after, command, user, history);
  };
  for (const command of workflowService.allowedCommands(finding, user)) {
    add(command, command);
    if (command !== 'SUBMIT_BRANCH') continue;
    // Giao diện gửi người nhận cho mọi bước đang hiện, kể cả bước bắt buộc, và web ghi mức luồng theo bộ
    // người nhận đó. Tính sẵn từng mức cao hơn cấu hình.
    const configured = configuredWorkflowTypeOf(finding);
    const steps = [...submitOptions.steps, ...submitOptions.addableSteps];
    const pick = (stage: 'BRANCH_CONTROLLER' | 'BRANCH_LEADER', taken?: string): string | undefined => {
      const step = steps.find(entry => entry.stage === stage);
      return step && [step.suggestedUserId, ...step.options.map(option => option.id)].find(id => id && id !== taken);
    };
    const controller = pick('BRANCH_CONTROLLER');
    const leader = pick('BRANCH_LEADER', controller);
    if (controller && configured === 'ONE_TIER') add('SUBMIT_BRANCH+TWO_TIER', command, { BRANCH_CONTROLLER: controller });
    if (leader && configured !== 'THREE_TIER') add('SUBMIT_BRANCH+THREE_TIER', command, { BRANCH_CONTROLLER: controller, BRANCH_LEADER: leader });
  }
  return {
    actions,
    can: flags(finding, user),
    ...(submitOptions.steps.length || submitOptions.addableSteps.length ? { submitOptions } : {}),
    ...(nextApprovers.stage ? { nextApprovers } : {}),
  };
}

export function offlineBlockFor(finding: Finding, user: UserProfile): OfflineBlock {
  const history = appState.workflowEvents.filter(event => event.findingId === finding.id);
  const block = blockFor(finding, user, history);
  if (block.can.setSpecialCase) {
    const flipped = { ...finding, isSpecialCase: !finding.isSpecialCase };
    block.toggled = { ...blockFor(flipped, user, history), route: buildFindingApprovalRoute(flipped, history) };
  }
  return block;
}
