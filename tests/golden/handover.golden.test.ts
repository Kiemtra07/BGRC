import { afterAll, beforeAll, describe, it } from 'vitest';
import { app } from '../../server/src/app';
import { get, label, newFinding, perform, read, scenarioActor, send, setupActors, stateLine, userId, type Actor } from './harness';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về bàn giao: một người rời vị trí và quản trị viên chuyển các bước duyệt họ đang giữ
 * sang người khác. Bản Rust phải cho cùng kết quả, kể cả những hồ sơ bị bỏ qua và lý do bỏ qua.
 *
 * Mỗi kịch bản dùng cặp người riêng (tên dạng "E01:KS_CU") để số hồ sơ đang giữ không lẫn sang
 * kịch bản khác; thêm kịch bản mới ở giữa không làm lệch các dòng của kịch bản cũ.
 */

const { expectGolden, finishGolden } = openGolden('handover.golden', '# Kịch bản vàng bàn giao. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

beforeAll(async () => { await setupActors(); });
afterAll(async () => {
  finishGolden();
  await app.close();
});

type Stage = 'BRANCH_CONTROLLER' | 'BRANCH_LEADER' | 'INTERNAL_APPROVER';

interface Held { id: string; name: string }

class Scene {
  private readonly names = new Map<string, string>();

  rename(id: string, name: string): string { this.names.set(id, name); return id; }

  nameOf(id: string): string { return this.names.get(id) ?? id; }

  /** Tạo hồ sơ, nộp với người duyệt được chọn sẵn, và dừng ở bước kiểm soát chi nhánh. */
  async submitted(name: string, picks: { controller: Actor; leader?: Actor; approver?: Actor }): Promise<string> {
    const star = Boolean(picks.leader);
    const id = await newFinding({ star });
    this.rename(id, name);
    const { reply, line } = await perform(id, {
      actor: 'BRANCH_INPUT', action: 'SUBMIT_BRANCH',
      body: {
        approverSelections: {
          BRANCH_CONTROLLER: userId(picks.controller),
          ...(picks.leader ? { BRANCH_LEADER: userId(picks.leader) } : {}),
          INTERNAL_APPROVER: userId(picks.approver ?? 'INTERNAL_APPROVER'),
        },
      },
    });
    if (reply.status !== 200) throw new Error(`thiết lập ${line}`);
    return id;
  }

  /** Kiểm soát chi nhánh duyệt xong, hồ sơ đi tiếp một bước. */
  async passController(id: string, controller: Actor): Promise<void> {
    for (const action of ['ACCEPT_SUBITEMS', 'BRANCH_CONTROL_APPROVE'] as const) {
      const { reply, line } = await perform(id, { actor: controller, action });
      if (reply.status !== 200) throw new Error(`thiết lập ${line}`);
    }
  }

  async handover(spec: { actor?: Actor; from: Actor; to: Actor; items: Array<{ findingId: string; stage: Stage; expectedVersion?: number }>; reason?: string }): Promise<string> {
    const items = [];
    for (const item of spec.items) items.push({ findingId: item.findingId, stage: item.stage, expectedVersion: item.expectedVersion ?? await versionOf(item.findingId) });
    const actor = spec.actor ?? 'ADMIN';
    const reply = await send(actor, 'POST', '/api/v1/admin/handovers', {
      fromUserId: userId(spec.from), toUserId: userId(spec.to), reason: spec.reason ?? 'Người cũ chuyển công tác sang đơn vị khác.', items,
    });
    const head = `${actor} HANDOVER ${spec.from}>${spec.to} [${spec.items.map(item => `${this.nameOf(item.findingId)}:${item.stage}`).join(' ')}] -> ${reply.status}`;
    if (reply.status !== 200) return `${head} ${reply.body?.code ?? ''}`.trimEnd();
    const skipped = (reply.body.skipped as Array<{ findingId: string; stage: string; code: string }>).map(item => `${this.nameOf(item.findingId)}:${item.stage}:${item.code}`);
    return `${head} moved=${reply.body.moved} skipped=${skipped.join(',') || '-'} remaining=${reply.body.remaining}`;
  }

  async openItems(actor: Actor, of: Actor, to?: Actor): Promise<string> {
    const reply = await get(actor, `/api/v1/admin/users/${userId(of)}/open-items${to ? `?toUserId=${userId(to)}` : ''}`);
    if (reply.status !== 200) return `${actor} OPEN_ITEMS ${of} -> ${reply.status} ${reply.body?.code ?? ''}`.trimEnd();
    const items = (reply.body.items as Array<{ findingId: string; stage: string; isCurrentStage: boolean; transferable?: boolean }>)
      .map(item => `${this.nameOf(item.findingId)}:${item.stage}${item.isCurrentStage ? '*' : ''}${item.transferable === undefined ? '' : item.transferable ? ':duoc' : ':khong'}`);
    const options = (reply.body.recipientOptions as Array<{ id: string; eligibleCount: number }>)
      .filter(option => label(option.id).startsWith(`${scenarioOf(of)}:`))
      .map(option => `${label(option.id)}=${option.eligibleCount}`);
    return `${actor} OPEN_ITEMS ${of}${to ? `>${to}` : ''} -> total=${reply.body.total} items=[${items.join(' ')}] nguoiNhanCuaKichBan=[${options.join(' ')}]`;
  }
}

const scenarioOf = (actor: Actor): string => actor.split(':')[0];
const versionOf = async (id: string) => (await read(id)).body.version as number;

describe('E. bàn giao', () => {
  it('E01 bàn giao bước kiểm soát chi nhánh sang người cùng chi nhánh', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E01:KS_CU', 'BRANCH_CONTROLLER');
    const to = await scenarioActor('E01:KS_MOI', 'BRANCH_CONTROLLER');
    const a = await scene.submitted('H1', { controller: from });
    const lines = [await scene.openItems('ADMIN', from, to)];
    lines.push(await scene.handover({ from, to, items: [{ findingId: a, stage: 'BRANCH_CONTROLLER' }] }));
    lines.push(await stateLine(a));
    lines.push(await scene.openItems('ADMIN', from));
    lines.push((await perform(a, { actor: from, action: 'BRANCH_CONTROL_APPROVE' })).line);
    lines.push((await perform(a, { actor: to, action: 'ACCEPT_SUBITEMS' })).line);
    lines.push((await perform(a, { actor: to, action: 'BRANCH_CONTROL_APPROVE' })).line);
    lines.push(await stateLine(a));
    expectGolden('E01 bàn giao bước kiểm soát chi nhánh sang người cùng chi nhánh', lines);
  });

  it('E02 bàn giao bước lãnh đạo chi nhánh của hồ sơ có dấu sao', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E02:LD_CU', 'BRANCH_LEADER');
    const to = await scenarioActor('E02:LD_MOI', 'BRANCH_LEADER');
    const a = await scene.submitted('H1', { controller: 'BRANCH_CONTROLLER', leader: from });
    await scene.passController(a, 'BRANCH_CONTROLLER');
    const lines = [await scene.handover({ from, to, items: [{ findingId: a, stage: 'BRANCH_LEADER' }] })];
    lines.push((await perform(a, { actor: from, action: 'BRANCH_LEADER_REJECT' })).line);
    lines.push((await perform(a, { actor: to, action: 'BRANCH_LEADER_REJECT' })).line);
    lines.push(await stateLine(a));
    expectGolden('E02 bàn giao bước lãnh đạo chi nhánh của hồ sơ có dấu sao', lines);
  });

  it('E03 bàn giao bước duyệt của Hội sở', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E03:HS_CU', 'INTERNAL_APPROVER');
    const to = await scenarioActor('E03:HS_MOI', 'INTERNAL_APPROVER');
    const a = await scene.submitted('H1', { controller: 'BRANCH_CONTROLLER', approver: from });
    await scene.passController(a, 'BRANCH_CONTROLLER');
    const lines = [await scene.handover({ from, to, items: [{ findingId: a, stage: 'INTERNAL_APPROVER' }] })];
    lines.push((await perform(a, { actor: from, action: 'INTERNAL_REJECT' })).line);
    lines.push((await perform(a, { actor: to, action: 'INTERNAL_REJECT' })).line);
    lines.push(await stateLine(a));
    expectGolden('E03 bàn giao bước duyệt của Hội sở', lines);
  });

  it('E04 người nhận không đủ điều kiện bị bỏ qua từng hồ sơ', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E04:KS_CU', 'BRANCH_CONTROLLER');
    const a = await scene.submitted('H1', { controller: from });
    const b = await scene.submitted('H2', { controller: from });
    const item = { findingId: a, stage: 'BRANCH_CONTROLLER' as const };
    const lines = [
      await scene.handover({ from, to: 'VIEWER', items: [item, { findingId: b, stage: 'BRANCH_CONTROLLER' }] }),
      await scene.handover({ from, to: 'BRANCH_INPUT', items: [item] }),
      await scene.handover({ from, to: 'OTHER_BRANCH_CONTROLLER', items: [item] }),
      await scene.handover({ from, to: 'INTERNAL_APPROVER', items: [item] }),
      await stateLine(a),
    ];
    expectGolden('E04 người nhận không đủ điều kiện bị bỏ qua từng hồ sơ', lines);
  });

  it('E05 một lô có hồ sơ chuyển được và hồ sơ đã đổi', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E05:KS_CU', 'BRANCH_CONTROLLER');
    const to = await scenarioActor('E05:KS_MOI', 'BRANCH_CONTROLLER');
    const a = await scene.submitted('H1', { controller: from });
    const b = await scene.submitted('H2', { controller: from });
    const c = await scene.submitted('H3', { controller: from });
    const staleB = await versionOf(b);
    await perform(b, { actor: from, action: 'ACCEPT_SUBITEMS' });
    const lines = [
      await scene.handover({ from, to, items: [
        { findingId: a, stage: 'BRANCH_CONTROLLER' }, { findingId: b, stage: 'BRANCH_CONTROLLER', expectedVersion: staleB }, { findingId: c, stage: 'BRANCH_CONTROLLER' },
      ] }),
      await scene.openItems('ADMIN', from),
      await scene.openItems('ADMIN', to),
    ];
    expectGolden('E05 một lô có hồ sơ chuyển được và hồ sơ đã đổi', lines);
  });

  it('E06 chạy lại cùng yêu cầu không chuyển thêm', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E06:KS_CU', 'BRANCH_CONTROLLER');
    const to = await scenarioActor('E06:KS_MOI', 'BRANCH_CONTROLLER');
    const a = await scene.submitted('H1', { controller: from });
    const spec = { from, to, items: [{ findingId: a, stage: 'BRANCH_CONTROLLER' as const, expectedVersion: await versionOf(a) }] };
    const lines = [await scene.handover(spec), await scene.handover(spec), await stateLine(a)];
    expectGolden('E06 chạy lại cùng yêu cầu không chuyển thêm', lines);
  });

  it('E07 yêu cầu sai bị chặn trước khi đổi hồ sơ', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E07:KS_CU', 'BRANCH_CONTROLLER');
    const to = await scenarioActor('E07:KS_MOI', 'BRANCH_CONTROLLER');
    const a = await scene.submitted('H1', { controller: from });
    const items = [{ findingId: a, stage: 'BRANCH_CONTROLLER' as const }];
    const lines = [
      await scene.handover({ actor: 'INTERNAL_OFFICER', from, to, items }),
      await scene.handover({ actor: from, from, to, items }),
      await scene.handover({ from, to: from, items }),
      await scene.handover({ from, to, items, reason: 'abc' }),
      await scene.handover({ from, to, items: [] }),
      await stateLine(a),
    ];
    expectGolden('E07 yêu cầu sai bị chặn trước khi đổi hồ sơ', lines);
  });

  it('E08 người bàn giao không giữ bước đó thì hồ sơ bị bỏ qua', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E08:KS_CU', 'BRANCH_CONTROLLER');
    const other = await scenarioActor('E08:KS_KHAC', 'BRANCH_CONTROLLER');
    const a = await scene.submitted('H1', { controller: from });
    const lines = [
      await scene.handover({ from: other, to: from, items: [{ findingId: a, stage: 'BRANCH_CONTROLLER' }] }),
      await scene.handover({ from, to: other, items: [{ findingId: a, stage: 'BRANCH_LEADER' }] }),
      await scene.handover({ from, to: other, items: [{ findingId: 'khong-ton-tai', stage: 'BRANCH_CONTROLLER', expectedVersion: 1 }] }),
      await stateLine(a),
    ];
    expectGolden('E08 người bàn giao không giữ bước đó thì hồ sơ bị bỏ qua', lines);
  });

  it('E09 hồ sơ đã chuyển lên bước sau thì không bàn giao bước trước', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E09:KS_CU', 'BRANCH_CONTROLLER');
    const to = await scenarioActor('E09:KS_MOI', 'BRANCH_CONTROLLER');
    const approver = await scenarioActor('E09:HS', 'INTERNAL_APPROVER');
    const a = await scene.submitted('H1', { controller: from, approver });
    await scene.passController(a, from);
    const lines = [
      await scene.handover({ from, to, items: [{ findingId: a, stage: 'BRANCH_CONTROLLER' }] }),
      await scene.openItems('ADMIN', from),
      await scene.openItems('ADMIN', approver),
    ];
    expectGolden('E09 hồ sơ đã chuyển lên bước sau thì không bàn giao bước trước', lines);
  });

  it('E10 người không phải quản trị không xem được việc đang giữ', async () => {
    const scene = new Scene();
    const from = await scenarioActor('E10:KS_CU', 'BRANCH_CONTROLLER');
    await scene.submitted('H1', { controller: from });
    const lines = [await scene.openItems('ADMIN', from), await scene.openItems('SUPERVISOR', from), await scene.openItems(from, from)];
    expectGolden('E10 người không phải quản trị không xem được việc đang giữ', lines);
  });
});
