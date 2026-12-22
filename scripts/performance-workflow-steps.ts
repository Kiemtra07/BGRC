/**
 * Đo thời gian từng bước của luồng hồ sơ khi kho đã có 0, 5.000 và 20.000 hồ sơ.
 *
 * Mặc định chạy ở chế độ bộ nhớ (không PostgreSQL, không mạng), nên chỉ đo phần việc của ứng dụng:
 * ghép trạng thái, kiểm quyền, ghi sổ sự kiện và dựng bản lưu. Con số này là mốc để so khi chuyển sang
 * ghi theo từng hồ sơ (N01) hoặc sang lõi Rust.
 *
 * Đặt `PERF_STORE_MODE=postgres` cùng `DATABASE_URL` (đã chạy `npm run db:migrate`) để đo trên một
 * PostgreSQL thật, gồm giao dịch, khóa advisory và bản chiếu `finding_records`. Chỉ nên trỏ vào một
 * database dùng một lần: kịch bản ghi hàng chục nghìn hồ sơ tổng hợp. `PERF_SIZES=0,5000` đổi các
 * mốc kích thước (mặc định 0, 5000, 20000) và `PERF_SAMPLES` đổi số hồ sơ mỗi mốc (mặc định 8).
 *
 * Mỗi mốc kích thước đo SAMPLES hồ sơ đi hết đường nộp, duyệt, bỏ lỗi; báo trung vị và p95 theo bước.
 */
process.env.NODE_ENV = 'test';
const storeMode = process.env.PERF_STORE_MODE === 'postgres' ? 'postgres' : 'memory';
process.env.DATA_STORE_MODE = storeMode;
process.env.SEED_DEMO_DATA = 'true';

const SIZES = (process.env.PERF_SIZES ?? '0,5000,20000').split(',').map(item => Number(item.trim()));
const SAMPLES = Number(process.env.PERF_SAMPLES ?? 8);
const BATCH_SIZE = 500;

const OFFICER = 'user-internal-officer';
const BRANCH_INPUT = 'user-branch-635';
const CONTROLLER = 'user-branch-controller-635';
const APPROVER = 'user-internal-supervisor';
const STEPS = ['tạo hồ sơ', 'tải minh chứng', 'nộp', 'duyệt ý sai sót, kiểm soát', 'kiểm soát chi nhánh duyệt', 'duyệt ý sai sót, Hội sở', 'Hội sở bỏ lỗi'] as const;

const percentile = (values: number[], fraction: number): number => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
};

const { app } = await import('../server/src/app');

const unit = { clusterName: 'Cụm Tây Nguyên', branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1' };
let ordinal = 0;

async function fillTo(target: number): Promise<void> {
  while (ordinal < target) {
    const rows = Array.from({ length: Math.min(BATCH_SIZE, target - ordinal) }, () => {
      ordinal += 1;
      return {
        channelId: 'chan-audit-bgs', cif: `PERF-${String(ordinal).padStart(8, '0')}`, customerName: `Khách hàng đo tải ${ordinal}`, ...unit,
        decisionNo: `QĐ-PERF-${ordinal}`, auditDate: '2026-09-05', errorCode: 'TD99.99', errorTitle: 'Sai sót tổng hợp dùng để đo tải',
        description: 'Dòng dữ liệu tổng hợp chỉ dùng để đo tải.', exposureAmount: ordinal,
      };
    });
    const response = await app.inject({
      method: 'POST', url: '/api/v1/imports/findings', headers: { 'x-user-id': OFFICER },
      payload: { sourceFileName: `perf-steps-${ordinal}.xlsx`, sourceType: 'API_BULK', rows },
    });
    if (response.statusCode !== 201) throw new Error(`Nhập lô thất bại: ${response.statusCode} ${response.body}`);
  }
}

async function timed<T extends { statusCode: number; body: string }>(durations: number[][], step: number, run: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  const response = await run();
  durations[step].push(performance.now() - startedAt);
  if (response.statusCode >= 300) throw new Error(`${STEPS[step]} thất bại: ${response.statusCode} ${response.body}`);
  return response;
}

async function walkOneFinding(durations: number[][], n: number): Promise<void> {
  const call = (user: string, url: string, payload: object, method: 'POST' | 'PUT' = 'POST') => app.inject({
    method, url, headers: { 'x-user-id': user, 'idempotency-key': `perf-${n}-${url}` }, payload,
  });
  const created = await timed(durations, 0, () => call(OFFICER, '/api/v1/findings', {
    channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', cif: `STEP-${String(n).padStart(6, '0')}`, customerName: `Khách hàng bước ${n}`, ...unit,
    errorGroup: 'TD01', exposureAmount: 0, errorCode: 'STEP.01', errorTitle: 'Mã lỗi đo bước', description: 'Hồ sơ đo thời gian từng bước.',
  }));
  const id = created.json().id as string;

  const boundary = 'perf-boundary';
  const evidence = await timed(durations, 1, () => app.inject({
    method: 'POST', url: `/api/v1/findings/${id}/evidence`,
    headers: { 'x-user-id': BRANCH_INPUT, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.from([`--${boundary}`, 'Content-Disposition: form-data; name="file"; filename="chung-tu.pdf"', 'Content-Type: application/pdf', '', '%PDF-1.7 do tai', `--${boundary}--`, ''].join('\r\n')),
  }));
  void evidence;

  const version = async () => (await app.inject({ method: 'GET', url: `/api/v1/findings/${id}`, headers: { 'x-user-id': OFFICER } })).json();
  let current = await version();
  const submit = await timed(durations, 2, () => call(BRANCH_INPUT, `/api/v1/findings/${id}/actions/submit-branch`, {
    expectedVersion: current.version, resolutionNotes: 'Đã khắc phục đủ chứng từ.',
    approverSelections: { BRANCH_CONTROLLER: CONTROLLER, INTERNAL_APPROVER: APPROVER },
  }));
  void submit;

  const accept = async (user: string, step: number) => {
    const detail = (await app.inject({ method: 'GET', url: `/api/v1/findings/${id}`, headers: { 'x-user-id': user } })).json();
    await timed(durations, step, () => call(user, `/api/v1/findings/${id}/sub-items/review`, {
      decisions: (detail.subItems ?? []).map((item: { id: string }) => ({ subItemId: item.id, decision: 'ACCEPT' })), reviewNote: 'Các ý sai sót đã đủ căn cứ.',
    }));
  };

  await accept(CONTROLLER, 3);
  current = await version();
  await timed(durations, 4, () => call(CONTROLLER, `/api/v1/findings/${id}/actions/branch-control-approve`, { expectedVersion: current.version }));
  await accept(APPROVER, 5);
  current = await version();
  await timed(durations, 6, () => call(APPROVER, `/api/v1/findings/${id}/actions/internal-waive`, { expectedVersion: current.version, decisionNumber: 'QD-2026/01' }));
}

try {
  const report: Array<{ findings: number; steps: Record<string, { medianMs: number; p95Ms: number }> }> = [];
  let counter = 0;
  for (const size of SIZES) {
    await fillTo(size);
    const durations: number[][] = STEPS.map(() => []);
    for (let sample = 0; sample < SAMPLES; sample += 1) await walkOneFinding(durations, ++counter);
    report.push({
      findings: ordinal,
      steps: Object.fromEntries(STEPS.map((name, index) => [name, {
        medianMs: Number(percentile(durations[index], 0.5).toFixed(1)),
        p95Ms: Number(percentile(durations[index], 0.95).toFixed(1)),
      }])),
    });
  }
  console.log(JSON.stringify({ mode: storeMode === 'postgres' ? 'PostgreSQL thật qua DATABASE_URL' : 'bộ nhớ, không PostgreSQL, không mạng', samplesPerStep: SAMPLES, report }, null, 2));
} finally {
  await app.close();
}
