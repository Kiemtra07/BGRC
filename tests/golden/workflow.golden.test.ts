import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import {
  ACTORS, COMMANDS, STATUSES, driveTo, newFinding, perform, read, setupActors, stateLine, userId, createOneTierChannel, addChannelToCampaign,
  type ActorKey, type Command, type Status, type Step,
} from './harness';
import { openGolden } from './golden-file';

const { expectGolden, finishGolden } = openGolden('workflow.golden', '# Kịch bản vàng luồng hồ sơ. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

/**
 * Kịch bản vàng của luồng hồ sơ. Đây là hợp đồng hành vi mà bản Rust phải khớp từng dòng.
 * Phần A: vòng đời đầy đủ. Phần B: ma trận mọi vai trò x mọi lệnh x mọi trạng thái.
 * Phần C: quyền thao tác (allowedActions) của mọi vai trò ở mọi trạng thái.
 */

let oneTierChannel = '';

beforeAll(async () => {
  await setupActors();
  oneTierChannel = await createOneTierChannel();
  await addChannelToCampaign(oneTierChannel);
});

afterAll(async () => {
  finishGolden();
  await app.close();
});

async function transcript(findingId: string, steps: Step[]): Promise<string[]> {
  const lines = [await stateLine(findingId)];
  for (const step of steps) {
    const { line } = await perform(findingId, step);
    lines.push(line, await stateLine(findingId));
  }
  return lines;
}

const submit = (actor: ActorKey = 'BRANCH_INPUT', body?: Record<string, unknown>): Step => ({ actor, action: 'SUBMIT_BRANCH', body });
const accept = (actor: ActorKey): Step => ({ actor, action: 'ACCEPT_SUBITEMS' });
const act = (actor: ActorKey, action: Command, extra: Partial<Step> = {}): Step => ({ actor, action, ...extra });

describe('A. vòng đời hồ sơ', () => {
  const lifecycle: Array<[string, () => Promise<string[]>]> = [
    ['A01 hai cấp, người duyệt Hội sở được chọn', async () => transcript(await newFinding(), [
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A02 hai cấp, chọn Giám đốc làm người duyệt Hội sở', async () => transcript(await newFinding(), [
      submit('BRANCH_INPUT', { approverSelections: { BRANCH_CONTROLLER: userId('BRANCH_CONTROLLER'), INTERNAL_APPROVER: userId('SUPERVISOR') } }),
      accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'), accept('SUPERVISOR'), act('SUPERVISOR', 'INTERNAL_WAIVE'),
    ])],
    ['A03 hai cấp, Hội sở là hàng chờ chung', async () => transcript(await newFinding(), [
      submit('BRANCH_INPUT', { approverSelections: { BRANCH_CONTROLLER: userId('BRANCH_CONTROLLER') } }),
      accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      act('INTERNAL_OFFICER', 'INTERNAL_WAIVE'), act('VIEWER', 'INTERNAL_WAIVE'),
      accept('SUPERVISOR'), act('SUPERVISOR', 'INTERNAL_WAIVE'),
    ])],
    ['A04 ba cấp nhờ dấu sao', async () => transcript(await newFinding({ star: true }), [
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('BRANCH_LEADER'), act('BRANCH_LEADER', 'BRANCH_LEADER_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A05 ba cấp nhờ người nộp thêm bước Lãnh đạo', async () => transcript(await newFinding(), [
      submit('BRANCH_INPUT', { approverSelections: { BRANCH_CONTROLLER: userId('BRANCH_CONTROLLER'), BRANCH_LEADER: userId('BRANCH_LEADER'), INTERNAL_APPROVER: userId('INTERNAL_APPROVER') } }),
      accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('BRANCH_LEADER'), act('BRANCH_LEADER', 'BRANCH_LEADER_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A06 kiểm soát chi nhánh trả về, nộp lại rồi hoàn tất', async () => transcript(await newFinding(), [
      submit(), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_REJECT'),
      act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A07 lãnh đạo chi nhánh trả về, nộp lại rồi hoàn tất', async () => transcript(await newFinding({ star: true }), [
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      act('BRANCH_LEADER', 'BRANCH_LEADER_REJECT'),
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('BRANCH_LEADER'), act('BRANCH_LEADER', 'BRANCH_LEADER_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A08 Hội sở từ chối bỏ lỗi, nộp lại rồi hoàn tất', async () => transcript(await newFinding(), [
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      act('INTERNAL_APPROVER', 'INTERNAL_REJECT'),
      submit(), accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A09 một cấp: chi nhánh nộp là lên thẳng Hội sở', async () => transcript(await newFinding({ channelId: oneTierChannel }), [
      submit('BRANCH_INPUT', { approverSelections: { INTERNAL_APPROVER: userId('INTERNAL_APPROVER') } }),
      act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      accept('INTERNAL_APPROVER'), act('INTERNAL_APPROVER', 'INTERNAL_WAIVE'),
    ])],
    ['A10 phiên bản sai bị từ chối rồi nộp lại đúng phiên bản', async () => transcript(await newFinding(), [
      submit('BRANCH_INPUT', { expectedVersion: 99 }),
      submit(),
      act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_REJECT', { body: { expectedVersion: 1 } }),
      act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_REJECT'),
    ])],
    ['A11 gửi lại cùng khóa idempotency không tạo thêm sự kiện', async () => {
      const id = await newFinding();
      const key = 'golden-replay-fixed-key';
      const same = { expectedVersion: 1 };
      return transcript(id, [
        { ...submit('BRANCH_INPUT', same), key },
        { ...submit('BRANCH_INPUT', same), key },
        { ...submit('BRANCH_INPUT', { ...same, resolutionNotes: 'Nội dung giải trình khác hẳn.' }), key },
      ]);
    }],
    ['A12 dữ liệu sai bị chặn trước khi đổi trạng thái', async () => transcript(await newFinding(), [
      submit('BRANCH_INPUT', { resolutionNotes: 'abc' }),
      submit(),
      act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_REJECT', { body: { reason: 'ngắn' } }),
      accept('BRANCH_CONTROLLER'), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
      act('INTERNAL_APPROVER', 'INTERNAL_WAIVE', { body: { decisionNumber: '' } }),
      act('INTERNAL_APPROVER', 'INTERNAL_REJECT', { body: { reason: '' } }),
    ])],
    ['A13 hồ sơ thiếu minh chứng không nộp được', async () => transcript(await newFinding({ withEvidence: false }), [submit()])],
    ['A14 duyệt khi chưa chấp nhận các ý sai sót', async () => transcript(await newFinding(), [
      submit(), act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'),
    ])],
    ['A15 người giữ hai vai trò không tự duyệt hồ sơ mình nộp', async () => transcript(await newFinding(), [
      submit('BRANCH_DUAL', { approverSelections: { BRANCH_CONTROLLER: userId('BRANCH_DUAL'), INTERNAL_APPROVER: userId('INTERNAL_APPROVER') } }),
      submit('BRANCH_DUAL'), act('BRANCH_DUAL', 'BRANCH_CONTROL_APPROVE'), act('BRANCH_DUAL', 'BRANCH_CONTROL_REJECT'),
    ])],
    ['A16 người duyệt cùng vai trò nhưng không được giao thì bị chặn', async () => transcript(await newFinding(), [
      submit(), accept('BRANCH_CONTROLLER_OTHER'), act('BRANCH_CONTROLLER_OTHER', 'BRANCH_CONTROL_APPROVE'),
      act('BRANCH_CONTROLLER_OTHER', 'BRANCH_CONTROL_REJECT'),
    ])],
    ['A17 giao lại bước kiểm soát cho người khác', async () => {
      const id = await newFinding();
      const afterSubmit = await transcript(id, [submit()]);
      const version = (await read(id)).body.version as number;
      const reassign: Step = {
        actor: 'ADMIN', action: 'REASSIGN',
        body: { expectedVersion: version, stage: 'BRANCH_CONTROLLER', assigneeUserId: userId('BRANCH_CONTROLLER_OTHER'), reason: 'Người kiểm soát cũ đi công tác.' },
      };
      return [...afterSubmit, ...(await transcript(id, [
        reassign, accept('BRANCH_CONTROLLER_OTHER'),
        act('BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'), act('BRANCH_CONTROLLER_OTHER', 'BRANCH_CONTROL_APPROVE'),
      ])).slice(1)];
    }],
    ['A18 cán bộ chi nhánh khác không thấy và không thao tác được', async () => transcript(await newFinding(), [
      submit(), act('OTHER_BRANCH_CONTROLLER', 'BRANCH_CONTROL_APPROVE'), act('OTHER_BRANCH_CONTROLLER', 'BRANCH_CONTROL_REJECT'),
    ])],
    ['A19 dấu sao bị khóa sau khi nộp', async () => transcript(await newFinding(), [
      submit(), { actor: 'INTERNAL_OFFICER', action: 'SET_STAR' },
    ])],
    ['A20 hồ sơ đã bỏ lỗi là trạng thái cuối', async () => {
      const id = await newFinding();
      await driveTo(id, 'WAIVED_RESOLVED');
      return transcript(id, [submit(), act('INTERNAL_APPROVER', 'INTERNAL_REJECT'), { actor: 'INTERNAL_OFFICER', action: 'SET_STAR' }]);
    }],
  ];

  for (const [id, build] of lifecycle) {
    it(id, async () => expectGolden(id, await build()));
  }
});

/**
 * Bảng quyền viết độc lập với mã máy chủ, chỉ để biết ô nào dự kiến thành công và cần hồ sơ riêng.
 * Nếu dự đoán sai, hồ sơ dùng chung đổi trạng thái và test báo lỗi chứ không ghi bừa vào tệp vàng.
 */
function expectedToSucceed(status: Status, actor: ActorKey, command: Command): boolean {
  switch (command) {
    case 'SUBMIT_BRANCH': return (status === 'PENDING' || status === 'REJECTED') && (actor === 'BRANCH_INPUT' || actor === 'BRANCH_DUAL');
    case 'BRANCH_CONTROL_APPROVE':
    case 'BRANCH_CONTROL_REJECT': return status === 'SUBMITTED_BRANCH' && actor === 'BRANCH_CONTROLLER';
    case 'BRANCH_LEADER_APPROVE':
    case 'BRANCH_LEADER_REJECT': return status === 'SUBMITTED_BRANCH_LEADER' && actor === 'BRANCH_LEADER';
    case 'INTERNAL_WAIVE':
    case 'INTERNAL_REJECT': return status === 'SUBMITTED_INTERNAL' && actor === 'INTERNAL_APPROVER';
  }
}

const reviewerOf = (command: Command): ActorKey | null => {
  if (command === 'BRANCH_CONTROL_APPROVE') return 'BRANCH_CONTROLLER';
  if (command === 'BRANCH_LEADER_APPROVE') return 'BRANCH_LEADER';
  if (command === 'INTERNAL_WAIVE') return 'INTERNAL_APPROVER';
  return null;
};

const findingIn = async (status: Status): Promise<string> => {
  const id = await newFinding({ star: status === 'SUBMITTED_BRANCH_LEADER' });
  await driveTo(id, status);
  expect((await read(id)).body.workflowStatus).toBe(status);
  return id;
};

describe('B. ma trận vai trò x lệnh x trạng thái', () => {
  for (const status of STATUSES) {
    it(`B ${status}`, async () => {
      const shared = await findingIn(status);
      const lines: string[] = [];
      for (const actor of ACTORS) {
        for (const command of COMMANDS) {
          const succeeds = expectedToSucceed(status, actor, command);
          const target = succeeds ? await findingIn(status) : shared;
          const reviewer = reviewerOf(command);
          if (succeeds && reviewer) await perform(target, accept(reviewer));
          const { line } = await perform(target, act(actor, command));
          lines.push(line);
          if (!succeeds) {
            const now = (await read(shared)).body.workflowStatus;
            expect(now, `Ô ${actor} ${command} dự kiến bị từ chối nhưng đã đổi hồ sơ dùng chung`).toBe(status);
          }
        }
      }
      expectGolden(`B ${status}`, lines);
    });
  }
});

describe('C. allowedActions của từng vai trò', () => {
  for (const status of STATUSES) {
    it(`C ${status}`, async () => {
      const id = await findingIn(status);
      const lines: string[] = [];
      for (const actor of ACTORS) {
        const reply = await read(id, actor);
        lines.push(reply.status === 200 ? `${actor}: ${(reply.body.allowedActions as string[]).join(',') || '-'}` : `${actor}: ${reply.status} ${reply.body?.code ?? ''}`.trimEnd());
      }
      expectGolden(`C ${status}`, lines);
    });
  }
});
