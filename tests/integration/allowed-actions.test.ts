import { afterAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';

const as = (userId: string) => ({ 'x-user-id': userId });

const getJson = async (url: string, userId: string) => {
  const response = await app.inject({ method: 'GET', url, headers: as(userId) });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};

describe('allowedActions do máy chủ trả về', () => {
  afterAll(async () => {
    await app.close();
  });

  it('hồ sơ chờ kiểm soát chi nhánh: người kiểm soát có hai lệnh, cán bộ nhập liệu không có', async () => {
    const forController = await getJson('/api/v1/findings/find-004', 'user-branch-controller-635');
    expect(forController.workflowStatus).toBe('SUBMITTED_BRANCH');
    expect(forController.allowedActions).toEqual(['BRANCH_CONTROL_APPROVE', 'BRANCH_CONTROL_REJECT']);

    const forInput = await getJson('/api/v1/findings/find-004', 'user-branch-635');
    expect(forInput.allowedActions).toEqual([]);
  });

  it('hồ sơ chưa nộp: cán bộ chi nhánh được nộp, người kiểm soát thì không', async () => {
    const list = await getJson('/api/v1/findings?limit=100', 'user-branch-635');
    const pending = list.items.find((item: { workflowStatus: string }) => item.workflowStatus === 'PENDING');
    expect(pending, 'seed phải có hồ sơ PENDING trong phạm vi chi nhánh 635').toBeTruthy();
    expect(pending.allowedActions).toEqual(['SUBMIT_BRANCH']);

    const sameForController = await getJson(`/api/v1/findings/${pending.id}`, 'user-branch-controller-635');
    expect(sameForController.allowedActions).toEqual([]);
  });

  it('danh sách và hồ sơ khách hàng đều mang allowedActions cho từng hồ sơ', async () => {
    const list = await getJson('/api/v1/findings?limit=100', 'user-branch-controller-635');
    expect(list.items.length).toBeGreaterThan(0);
    for (const item of list.items) expect(Array.isArray(item.allowedActions), item.id).toBe(true);

    const customerCase = await getJson('/api/v1/customers/10482910/case', 'user-branch-controller-635');
    for (const item of customerCase.findings) expect(Array.isArray(item.allowedActions), item.id).toBe(true);
  });

  it('việc chờ xử lý chỉ gồm hồ sơ mà người đó làm được lệnh nào đó', async () => {
    for (const userId of ['user-branch-635', 'user-branch-controller-635', 'user-internal-supervisor', 'user-internal-officer', 'user-admin']) {
      const work = await getJson('/api/v1/workspace/my-work', userId);
      for (const item of work.actionable) {
        expect(item.allowedActions.length, `${userId} / ${item.id}`).toBeGreaterThan(0);
      }
    }
  });

  it('cán bộ kiểm tra và quản trị viên không có việc chờ duyệt vì không có quyền duyệt', async () => {
    for (const userId of ['user-internal-officer', 'user-admin']) {
      const work = await getJson('/api/v1/workspace/my-work', userId);
      expect(work.actionable, userId).toEqual([]);
    }
  });

  it('lệnh trả về hồ sơ kèm allowedActions của người vừa thao tác', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/findings/find-004/actions/branch-control-reject',
      headers: { ...as('user-branch-controller-635'), 'idempotency-key': 'allowed-actions-reject-1' },
      payload: { expectedVersion: (await getJson('/api/v1/findings/find-004', 'user-branch-controller-635')).version, reason: 'Thiếu chứng từ chứng minh.' },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().workflowStatus).toBe('REJECTED');
    expect(response.json().allowedActions).toEqual([]);

    const forInput = await getJson('/api/v1/findings/find-004', 'user-branch-635');
    expect(forInput.allowedActions).toEqual(['SUBMIT_BRANCH']);
  });
});
