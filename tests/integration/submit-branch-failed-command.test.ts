import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { driveTo, newFinding, perform, read, setupActors, userId } from '../golden/harness';

/**
 * Một lệnh nộp bị từ chối không được để lại dấu vết trên hồ sơ. Trước đây `submit-branch` gán tuyến
 * duyệt mới vào hồ sơ đang sống trước khi kiểm tra bước chuyển hợp lệ, nên lệnh trả 409 hay 403
 * vẫn đổi người kiểm soát: không tăng phiên bản, không ghi sự kiện, không qua kiểm quyền giao lại,
 * và lần ghi kế tiếp của bất kỳ yêu cầu nào mang thay đổi đó vào kho.
 */
describe('submit-branch bị từ chối không đổi tuyến duyệt', () => {
  beforeAll(async () => {
    await app.ready();
    await setupActors();
  });
  afterAll(async () => {
    await app.close();
  });

  const otherSelections = () => ({
    BRANCH_CONTROLLER: userId('BRANCH_CONTROLLER_OTHER'),
    INTERNAL_APPROVER: userId('INTERNAL_APPROVER'),
  });

  it('hồ sơ đã nộp rồi: nộp lại với người kiểm soát khác trả 409 và giữ nguyên tuyến', async () => {
    const id = await newFinding();
    await driveTo(id, 'SUBMITTED_BRANCH');
    const before = (await read(id)).body;
    expect(before.approvalRoute.branchControllerUserId).toBe(userId('BRANCH_CONTROLLER'));

    const { reply } = await perform(id, { actor: 'BRANCH_INPUT', action: 'SUBMIT_BRANCH', body: { approverSelections: otherSelections() } });
    expect(reply.status, JSON.stringify(reply.body)).toBe(409);

    const after = (await read(id)).body;
    expect(after.approvalRoute).toEqual(before.approvalRoute);
    expect(after.version).toBe(before.version);
    expect(after.workflowStatus).toBe(before.workflowStatus);
  });

  it('người không có vai trò nộp bị từ chối và hồ sơ chưa nộp không bị gán tuyến', async () => {
    const id = await newFinding();
    const before = (await read(id)).body;
    expect(before.workflowStatus).toBe('PENDING');

    const { reply } = await perform(id, { actor: 'BRANCH_CONTROLLER', action: 'SUBMIT_BRANCH', body: { approverSelections: otherSelections() } });
    expect(reply.status, JSON.stringify(reply.body)).toBeGreaterThanOrEqual(400);

    const after = (await read(id)).body;
    expect(after.approvalRoute).toEqual(before.approvalRoute);
    expect(after.version).toBe(before.version);
  });

  it('nộp hợp lệ vẫn ghi tuyến mới vào hồ sơ', async () => {
    const id = await newFinding();
    const { reply } = await perform(id, { actor: 'BRANCH_INPUT', action: 'SUBMIT_BRANCH', body: { approverSelections: otherSelections() } });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect((await read(id)).body.approvalRoute.branchControllerUserId).toBe(userId('BRANCH_CONTROLLER_OTHER'));
  });
});
