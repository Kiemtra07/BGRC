import { FastifyRequest, FastifyInstance } from 'fastify';
import { HandoverResult, ExecuteHandoverSchema, HandoverSkippedItem } from '../../../shared/contracts';
import { getCurrentUser } from '../runtime/access';
import { requireAdmin, hasFindingAccess } from '../security/access-control';
import { HttpProblem } from '../http/problem';
import { type ApprovalAssignmentHistoryWrite } from '../repositories/approval-assignment-history';
import { appState } from '../runtime/state';
import { approvalStagesHeldBy, eligibleRecipientsForStage, reassignApprovalStage } from '../modules/workflow/approval-assignment';
import crypto from 'node:crypto';
import { requireRecentStepUp } from '../runtime/auth-session';
import { HANDOVER_INELIGIBLE_MESSAGE, handoverStageLabels, requireHandoverUser } from '../runtime/handover';
import { recordUserSecurityEvent, recordWorkflowEvent } from '../runtime/persistence';
import { findingStore } from '../runtime/finding-store';
import { commitFindings } from '../runtime/finding-commit';

export function registerAdminHandoverRoutes(app: FastifyInstance): void {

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
      const finding = findingStore.get(item.findingId);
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
      const eligible = eligibleRecipientsForStage(finding, item.stage, from.id, route, appState.appUsers);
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
      await commitFindings({ approvalAssignmentHistory: assignmentWrites });
    }
    return { moved, skipped, remaining: approvalStagesHeldBy(findingStore.scanAll(), from.id).length };
  });
}
