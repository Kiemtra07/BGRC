import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUSINESS_TIME_ZONE } from '../../server/src/business-timezone';

/**
 * Máy chủ thật chạy ở luồng chính của tiến trình nên đổi `process.env.TZ` có hiệu lực; còn vitest chạy test
 * trong luồng phụ (worker thread), nơi đổi múi giờ lúc chạy không có tác dụng. Vì vậy các bài dưới đây khởi động một
 * tiến trình Node riêng, đặt TZ=UTC như máy Vercel, nạp mã máy chủ rồi đọc ngày.
 */
const root = path.resolve(process.cwd());
const runUnderUtc = (script: string): string => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', script], { cwd: root, env: { ...process.env, TZ: 'UTC' }, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Tiến trình con lỗi: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
};

describe('múi giờ nghiệp vụ', () => {
  it('khai báo giờ Việt Nam', () => {
    expect(BUSINESS_TIME_ZONE).toBe('Asia/Ho_Chi_Minh');
  });

  it('máy chủ chạy UTC vẫn tính ngày theo giờ Việt Nam: 3 giờ sáng ngày 19 ở Việt Nam là ngày 19, không phải ngày 18', () => {
    const output = runUnderUtc(`
      const instant = new Date(Date.UTC(2026, 11, 18, 20, 0));
      console.log('trước', instant.getDate());
      import('./server/src/business-timezone.ts').then(() => console.log('sau', instant.getDate(), instant.getHours()));
    `);
    expect(output.split('\n')).toEqual(['trước 18', 'sau 19 3']);
  });

  it('worker SLA nạp múi giờ nghiệp vụ nên "hôm nay" của nó là ngày Việt Nam', () => {
    const output = runUnderUtc(`
      import('./server/src/worker/sla-worker.ts').then(worker => console.log(worker.toCalendarDateString(new Date(Date.UTC(2026, 11, 18, 20, 0)))));
    `);
    expect(output).toBe('2026-12-19');
  });
});
