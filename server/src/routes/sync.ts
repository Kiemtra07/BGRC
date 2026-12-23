/**
 * Bản chụp dữ liệu cho ứng dụng chạy trên máy. Mọi phần đều tính bằng đúng hàm của các đường đọc
 * thường, nên phạm vi và lệnh được phép trên máy giống hệt trên web.
 */
import { FastifyInstance } from 'fastify';
import { Finding, hasAppCapability, SyncSnapshotQuerySchema } from '../../../shared/contracts';
import { getCurrentUser } from '../runtime/access';
import { readScopedFindingsForAnalytics } from '../runtime/dashboard-summary';
import { findingStore } from '../runtime/finding-store';
import { findingDetailFor } from '../runtime/finding-support';
import { appState } from '../runtime/state';
import { adminCatalog } from './admin-catalog';
import { bootstrapFor } from './dashboards';
import { buildFindingApprovalRoute } from './findings';
import { offlineBlockFor } from './offline-preview';
import { offlineReportsBlock } from './offline-reports';

/** Vercel giới hạn mỗi phản hồi khoảng 4,5 MB, nên một trang dừng trước mức đó. */
const PAGE_BYTES = 3_000_000;

/** Tuyến duyệt của một hồ sơ vừa tạo theo từng loại báo cáo, cho hồ sơ nhập trên máy khi mất mạng. */
function blankRoutes() {
  return Object.fromEntries(appState.reportChannels.filter(channel => channel.isActive).map(channel => [
    channel.id,
    buildFindingApprovalRoute({ id: '', channelId: channel.id, channelVersionId: channel.currentVersionId!, workflowStatus: 'PENDING' } as Finding, []),
  ]));
}

export function registerSyncRoutes(app: FastifyInstance): void {
  app.get('/api/v1/sync/snapshot', async req => {
    const user = getCurrentUser(req);
    const { after, limit } = SyncSnapshotQuerySchema.parse(req.query);
    const scoped = await readScopedFindingsForAnalytics(user);
    // Chia trang theo mã nên hồ sơ thêm hay xóa giữa hai trang không làm lặp hoặc sót. `rank` giữ thứ tự danh sách.
    const ranked = scoped.map((finding, rank) => ({ finding, rank })).sort((left, right) => (left.finding.id < right.finding.id ? -1 : 1));
    // Danh mục quản trị chỉ đi cùng người được mở trang cấu hình, để trên máy tạo được chuyên đề khi mất mạng.
    const head = after ? {} : {
      me: { user },
      bootstrap: await bootstrapFor(user),
      catalog: hasAppCapability(user.roles, 'CONFIGURE_CATALOG') ? adminCatalog() : undefined,
      reports: offlineReportsBlock(user, scoped),
      blankRoutes: blankRoutes(),
    };
    let bytes = Buffer.byteLength(JSON.stringify(head));
    const items: unknown[] = [];
    let last = '';
    let next: string | null = null;
    for (const { finding, rank } of ranked) {
      if (after && finding.id <= after) continue;
      const current = findingStore.get(finding.id) ?? finding;
      const item = { rank, detail: findingDetailFor(current, user), approvalRoute: buildFindingApprovalRoute(current), offline: offlineBlockFor(current, user) };
      const size = Buffer.byteLength(JSON.stringify(item));
      if (items.length && (items.length === limit || bytes + size > PAGE_BYTES)) {
        next = last;
        break;
      }
      items.push(item);
      bytes += size;
      last = finding.id;
    }
    return { schema: 1, takenAt: new Date().toISOString(), total: scoped.length, items, next, ...head };
  });
}
