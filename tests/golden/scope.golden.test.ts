import { afterAll, beforeAll, describe, it } from 'vitest';
import { app } from '../../server/src/app';
import { ACTORS, driveTo, get, newFinding, read, setupActors, type ActorKey, type FindingOptions } from './harness';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về phạm vi dữ liệu: ai nhìn thấy hồ sơ nào, và hồ sơ nào hiện ở "Chờ bạn xử lý".
 * Bản Rust phải giữ đúng từng dòng, vì đây là chỗ một chi nhánh có thể đọc nhầm dữ liệu chi nhánh khác.
 */

const { expectGolden, finishGolden } = openGolden('scope.golden', '# Kịch bản vàng phạm vi dữ liệu. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

const BINH_TAY_QLKH2: FindingOptions['unit'] = { branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', clusterName: 'Cụm TP. Hồ Chí Minh', department: 'Phòng QLKH 2' };
const BINH_TAY_KIEM_SOAT: FindingOptions['unit'] = { ...BINH_TAY_QLKH2!, department: 'Phòng Kiểm soát chi nhánh' };
const BUON_HO_QLKH1: FindingOptions['unit'] = { branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', clusterName: 'Cụm Tây Nguyên', department: 'Phòng QLKH 1' };

/** Mã ngắn cho từng hồ sơ mẫu để dòng vàng đọc được. */
const fixtures: Array<{ key: string; id: string; cif: string; what: string }> = [];

async function fixture(key: string, what: string, options: FindingOptions, driveTarget?: Parameters<typeof driveTo>[1]): Promise<void> {
  const id = await newFinding({ withEvidence: Boolean(driveTarget), ...options });
  if (driveTarget) await driveTo(id, driveTarget);
  const cif = (await read(id)).body.cif as string;
  fixtures.push({ key, id, cif, what });
}

beforeAll(async () => {
  await setupActors();
  await fixture('F1', 'chi nhánh 428, Phòng QLKH 2, chưa nộp', { unit: BINH_TAY_QLKH2 });
  await fixture('F2', 'chi nhánh 428, Phòng Kiểm soát chi nhánh, chưa nộp', { unit: BINH_TAY_KIEM_SOAT });
  await fixture('F3', 'chi nhánh 635, Phòng QLKH 1, chưa nộp', { unit: BUON_HO_QLKH1 });
  await fixture('F4', 'chi nhánh 428, Phòng QLKH 2, chờ kiểm soát chi nhánh', { unit: BINH_TAY_QLKH2 }, 'SUBMITTED_BRANCH');
  await fixture('F5', 'chi nhánh 428, Phòng QLKH 2, chờ Hội sở', { unit: BINH_TAY_QLKH2 }, 'SUBMITTED_INTERNAL');
});

afterAll(async () => {
  finishGolden();
  await app.close();
});

const keyOf = (id: string) => fixtures.find(item => item.id === id)?.key ?? '?';
const keysOf = (items: Array<{ id: string }>) => items.map(item => keyOf(item.id)).filter(key => key !== '?').sort().join(',') || '-';

async function listVisible(actor: ActorKey): Promise<string> {
  const reply = await get(actor, '/api/v1/findings?search=kịch%20bản&limit=100');
  return reply.status === 200 ? keysOf(reply.body.items) : `${reply.status} ${reply.body?.code ?? ''}`.trim();
}

async function detailVisible(actor: ActorKey): Promise<string> {
  const parts: string[] = [];
  for (const item of fixtures) parts.push(`${item.key}=${(await read(item.id, actor)).status}`);
  return parts.join(' ');
}

async function myWork(actor: ActorKey): Promise<string> {
  const reply = await get(actor, '/api/v1/workspace/my-work');
  return reply.status === 200 ? keysOf(reply.body.actionable) : `${reply.status} ${reply.body?.code ?? ''}`.trim();
}

async function customerCase(actor: ActorKey): Promise<string> {
  const parts: string[] = [];
  for (const item of fixtures.filter(entry => ['F1', 'F3'].includes(entry.key))) {
    const reply = await get(actor, `/api/v1/customers/${item.cif}/case`);
    parts.push(`${item.key}=${reply.status}`);
  }
  return parts.join(' ');
}

describe('D. phạm vi dữ liệu', () => {
  it('D01 danh sách hồ sơ theo từng vai trò', async () => {
    const lines = ['Hồ sơ mẫu: ' + fixtures.map(item => `${item.key} ${item.what}`).join('; ')];
    for (const actor of ACTORS) lines.push(`${actor}: ${await listVisible(actor)}`);
    expectGolden('D01 danh sách hồ sơ theo từng vai trò', lines);
  });

  it('D02 mở từng hồ sơ theo mã', async () => {
    const lines: string[] = [];
    for (const actor of ACTORS) lines.push(`${actor}: ${await detailVisible(actor)}`);
    expectGolden('D02 mở từng hồ sơ theo mã', lines);
  });

  it('D03 chờ bạn xử lý', async () => {
    const lines: string[] = [];
    for (const actor of ACTORS) lines.push(`${actor}: ${await myWork(actor)}`);
    expectGolden('D03 chờ bạn xử lý', lines);
  });

  it('D04 hồ sơ theo khách hàng', async () => {
    const lines: string[] = [];
    for (const actor of ACTORS) lines.push(`${actor}: ${await customerCase(actor)}`);
    expectGolden('D04 hồ sơ theo khách hàng', lines);
  });
});
