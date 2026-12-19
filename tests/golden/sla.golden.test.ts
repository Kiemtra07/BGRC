import { afterAll, describe, it } from 'vitest';
import { SlaEvaluationWorker, addSlaDays, isBusinessDay, slaDaysRemaining, type SlaBusinessCalendar } from '../../server/src/worker/sla-worker';
import type { Finding } from '../../shared/contracts';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về SLA: cộng ngày hạn, đếm ngày còn lại và phân loại đúng hạn, sắp đến hạn, quá hạn.
 * Đây là phần tính thuần, không gọi API, nên bản Rust phải cho ra đúng từng dòng. Mọi ngày dựng bằng
 * giờ địa phương để kết quả không đổi theo múi giờ máy chạy test.
 * Ngày nghỉ dưới đây là ngày thử, không phải lịch nghỉ lễ thật.
 */

const { expectGolden, finishGolden } = openGolden('sla.golden', '# Kịch bản vàng SLA. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');
afterAll(() => { finishGolden(); });

const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const weekday = (date: string): string => WEEKDAYS[new Date(`${date}T12:00:00`).getDay()];
const local = (date: string): Date => {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day, 8, 30);
};

const CALENDAR_DAYS: SlaBusinessCalendar | undefined = undefined;
const WEEKDAYS_ONLY: SlaBusinessCalendar = { businessDaysOnly: true };
const WITH_HOLIDAYS: SlaBusinessCalendar = { businessDaysOnly: true, holidayDates: ['2026-12-24', '2026-12-25', '2027-01-01'] };

function attempt<T>(run: () => T): string {
  try { return String(run()); } catch (error) { return `LOI ${(error as Error).message}`; }
}

describe('kịch bản vàng SLA', () => {
  it('S01 cộng ngày hạn theo lịch thường', () => {
    const bases = ['2026-12-19', '2026-12-31', '2027-02-26', '2028-02-27', '2026-01-31'];
    const lines: string[] = [];
    for (const base of bases) {
      const row = [0, 1, 3, 7, 30].map(days => `+${days}=${addSlaDays(base, days, CALENDAR_DAYS)}`);
      lines.push(`${base} (${weekday(base)}): ${row.join(' ')}`);
    }
    expectGolden('S01 cộng ngày theo lịch thường', lines);
  });

  it('S02 cộng ngày làm việc, bỏ thứ bảy và chủ nhật', () => {
    const lines: string[] = [];
    for (const base of ['2026-12-14', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']) {
      const row = [0, 1, 2, 5, 10].map(days => {
        const result = addSlaDays(base, days, WEEKDAYS_ONLY);
        return `+${days}=${result}(${weekday(result)})`;
      });
      lines.push(`${base} (${weekday(base)}): ${row.join(' ')}`);
    }
    expectGolden('S02 cộng ngày làm việc', lines);
  });

  it('S03 cộng ngày làm việc có ngày nghỉ giữa kỳ', () => {
    const lines: string[] = [];
    for (const base of ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-30', '2026-12-31']) {
      const row = [1, 2, 3, 5].map(days => {
        const result = addSlaDays(base, days, WITH_HOLIDAYS);
        return `+${days}=${result}(${weekday(result)})`;
      });
      lines.push(`${base} (${weekday(base)}): ${row.join(' ')}`);
    }
    lines.push(`ngày nghỉ làm việc? 2026-12-24=${isBusinessDay('2026-12-24', WITH_HOLIDAYS)} 2026-12-28=${isBusinessDay('2026-12-28', WITH_HOLIDAYS)} 2026-12-26=${isBusinessDay('2026-12-26', WITH_HOLIDAYS)}`);
    expectGolden('S03 ngày làm việc có ngày nghỉ', lines);
  });

  it('S04 ngày còn lại theo lịch thường', () => {
    const asOf = '2026-12-19';
    const lines = ['2026-12-10', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-22', '2026-12-31', '2027-01-19']
      .map(deadline => `hạn ${deadline} so với ${asOf}: ${slaDaysRemaining(deadline, asOf, CALENDAR_DAYS)}`);
    expectGolden('S04 ngày còn lại theo lịch thường', lines);
  });

  it('S05 ngày còn lại theo ngày làm việc: hạn rơi vào cuối tuần thì dời sang ngày làm việc kế tiếp', () => {
    const lines: string[] = [];
    for (const asOf of ['2026-12-18', '2026-12-19']) {
      for (const deadline of ['2026-12-11', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-25', '2026-12-26', '2026-12-28']) {
        const plain = slaDaysRemaining(deadline, asOf, WEEKDAYS_ONLY);
        const holiday = slaDaysRemaining(deadline, asOf, WITH_HOLIDAYS);
        lines.push(`hạn ${deadline} (${weekday(deadline)}) so với ${asOf} (${weekday(asOf)}): làm việc=${plain} có ngày nghỉ=${holiday}`);
      }
    }
    expectGolden('S05 ngày còn lại theo ngày làm việc', lines);
  });

  const worker = new SlaEvaluationWorker();
  const finding = (patch: Partial<Finding>): Finding => ({
    id: 'find-sla-golden', channelId: 'chan', channelCode: 'C', channelName: 'C', channelVersionId: 'v1', workflowVersionId: 'w1',
    slaPolicyVersionId: 's1', cif: '1', customerName: 'KH', clusterName: 'C', branchCode: '635', branchName: 'CN',
    creditBalance: 1, errorCode: 'X', errorTitle: 'X', description: 'X', quantity: 1, exposureAmount: 1,
    workflowStatus: 'PENDING', slaStatus: 'ON_TRACK', version: 1, deadlineDate: '2026-12-19', isOverdue: false, evidenceCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
  } as Finding);

  it('S06 phân loại theo số ngày còn lại và ngưỡng sắp đến hạn', () => {
    const lines: string[] = [];
    for (const dueSoon of [0, 3, 5]) {
      const row: string[] = [];
      for (const offset of [-3, -1, 0, 1, 3, 4, 5, 6]) {
        const deadline = addSlaDays('2026-12-19', offset, CALENDAR_DAYS);
        const result = worker.evaluateFindingSla(finding({ deadlineDate: deadline }), local('2026-12-19'), dueSoon);
        row.push(`${offset >= 0 ? '+' : ''}${offset}:${result.slaStatus}${result.isOverdue ? '!' : ''}`);
      }
      lines.push(`ngưỡng sắp đến hạn ${dueSoon} ngày: ${row.join(' ')}`);
    }
    expectGolden('S06 phân loại SLA', lines);
  });

  it('S07 hồ sơ đã xử lý xong luôn là CLOSED, các trạng thái khác vẫn tính theo hạn', () => {
    const lines: string[] = [];
    for (const status of ['PENDING', 'REJECTED', 'SUBMITTED_BRANCH', 'SUBMITTED_BRANCH_LEADER', 'SUBMITTED_INTERNAL', 'WAIVED_RESOLVED'] as const) {
      const late = worker.evaluateFindingSla(finding({ workflowStatus: status, deadlineDate: '2026-12-10' }), local('2026-12-19'));
      const soon = worker.evaluateFindingSla(finding({ workflowStatus: status, deadlineDate: '2026-12-21' }), local('2026-12-19'));
      lines.push(`${status.padEnd(24)} quá hạn: ${late.slaStatus}/${late.daysRemaining}/${late.isOverdue}  sắp đến hạn: ${soon.slaStatus}/${soon.daysRemaining}/${soon.isOverdue}`);
    }
    expectGolden('S07 trạng thái hồ sơ và SLA', lines);
  });

  it('S08 chạy đánh giá hằng ngày chỉ đổi slaStatus, không đụng workflowStatus, và đếm đúng', () => {
    const items = [
      finding({ id: 'a', deadlineDate: '2026-12-10', slaStatus: 'ON_TRACK' }),
      finding({ id: 'b', deadlineDate: '2026-12-21', slaStatus: 'ON_TRACK' }),
      finding({ id: 'c', deadlineDate: '2027-01-30', slaStatus: 'ON_TRACK' }),
      finding({ id: 'd', deadlineDate: '2026-12-10', slaStatus: 'OVERDUE', isOverdue: true }),
      finding({ id: 'e', deadlineDate: '2026-12-10', slaStatus: 'OVERDUE', isOverdue: true, workflowStatus: 'WAIVED_RESOLVED' }),
    ];
    const first = worker.runDailyEvaluation(items, local('2026-12-19'));
    const afterFirst = items.map(item => `${item.id}:${item.workflowStatus}/${item.slaStatus}/${item.isOverdue}`).join(' ');
    const second = worker.runDailyEvaluation(items, local('2026-12-19'));
    expectGolden('S08 chạy đánh giá hằng ngày', [
      `lần 1: ${JSON.stringify(first)}`,
      `sau lần 1: ${afterFirst}`,
      `lần 2 (chạy lại, không đổi gì thêm): ${JSON.stringify(second)}`,
    ]);
  });

  it('S09 ngày không hợp lệ bị từ chối, không đoán', () => {
    expectGolden('S09 ngày không hợp lệ', [
      `cộng ngày 2026-02-30: ${attempt(() => addSlaDays('2026-02-30', 1))}`,
      `cộng ngày 2026-13-01: ${attempt(() => addSlaDays('2026-13-01', 1))}`,
      `cộng ngày 19/12/2026: ${attempt(() => addSlaDays('19/12/2026', 1))}`,
      `cộng ngày có giờ 2026-12-19T08:00:00Z: ${attempt(() => addSlaDays('2026-12-19T08:00:00Z', 1))}`,
      `còn lại với hạn 2026-04-31: ${attempt(() => slaDaysRemaining('2026-04-31', '2026-12-19'))}`,
      `năm nhuận 2028-02-29: ${attempt(() => addSlaDays('2028-02-29', 1))}`,
      `năm thường 2027-02-29: ${attempt(() => addSlaDays('2027-02-29', 1))}`,
    ]);
  });
});
