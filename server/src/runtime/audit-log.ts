/**
 * Đọc, lọc, phân trang và xuất nhật ký kiểm toán.
 */
import { AuditLogEntry, AuditLogPage } from '../../../shared/contracts';
import { appState } from './state';
import { DEMO_SEED_ENABLED } from './config';
import { findingStore } from './finding-store';

// Admin: authoritative workflow audit trail from the in-memory projection. In Postgres mode the
// projection is loaded from and appended to workflow_event_ledger, which is immutable at the DB layer;
// local-json/memory remain development-only fallbacks.
export function getAuditLogEntries(): AuditLogEntry[] {
  // Tra cứu qua Map dựng một lượt. Bản cũ gọi `findings.find()` cho từng workflow event, tức tích
  // của hai bảng cùng tăng theo thời gian sử dụng: 2.000 sự kiện trên 1.000 hồ sơ là hai triệu lượt
  // duyệt mảng cho mỗi lần mở màn hình Nhật ký, và nó chạy trên đúng lambda đang phục vụ request.
  const findingById = new Map(findingStore.scanAll().map(finding => [finding.id, finding]));
  return appState.workflowEvents
    .map<AuditLogEntry>((event) => {
      const finding = findingById.get(event.findingId);
      return {
        id: event.id,
        timestamp: event.createdAt,
        eventType: event.command,
        actorName: event.actorName,
        actorRole: event.actorRole,
        targetEntity: finding ? `CIF ${finding.cif} (${finding.errorCode})` : `Hồ sơ ${event.findingId}`,
        details: event.rejectionReason || event.notes || `${event.fromStatus} → ${event.toStatus}`,
        findingId: event.findingId,
        cif: finding?.cif ?? '',
        errorCode: finding?.errorCode ?? '',
        branchCode: finding?.branchCode ?? '',
      };
    })
    // Nhật ký an ninh trộn chung vào đúng luồng này thay vì đứng ở endpoint riêng: quản trị viên
    // điều tra một sự việc cần thấy "ai đăng nhập, ai xuất dữ liệu" nằm cùng dòng thời gian với
    // "hồ sơ đi qua bước nào", và màn hình Nhật ký xử lý sẵn có hiển thị được ngay.
    .concat(appState.securityEvents.map<AuditLogEntry>(event => ({
      id: event.id,
      timestamp: event.occurredAt,
      eventType: event.type,
      actorName: event.actorName ?? event.subject ?? 'Không xác định',
      actorRole: event.actorRole ?? '',
      targetEntity: event.subject ?? 'Hệ thống',
      details: event.ipAddress ? `${event.detail} (IP ${event.ipAddress})` : event.detail,
      findingId: '',
      cif: '',
      errorCode: '',
      branchCode: '',
    })))
    .sort((left, right) => right.timestamp.localeCompare(left.timestamp));
}

export function filterAuditLogEntries(entries: AuditLogEntry[], query?: string): AuditLogEntry[] {
  const keyword = query?.trim().toLocaleLowerCase('vi');
  if (!keyword) return entries;
  return entries.filter(entry => [
    entry.eventType,
    entry.actorName,
    entry.actorRole,
    entry.targetEntity,
    entry.details,
    entry.cif,
    entry.errorCode,
    entry.branchCode,
  ].some(value => value.toLocaleLowerCase('vi').includes(keyword)));
}

export function paginateAuditLogEntries(page: number, limit: number, query?: string): AuditLogPage {
  const filtered = filterAuditLogEntries(getAuditLogEntries(), query);
  const offset = (page - 1) * limit;
  const items = filtered.slice(offset, offset + limit);
  return {
    items,
    total: filtered.length,
    page,
    limit,
    hasMore: offset + items.length < filtered.length,
  };
}

export function auditCsvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function canClearTestAuditEvents(): boolean {
  return DEMO_SEED_ENABLED && process.env.NODE_ENV !== 'production' && process.env.DATA_STORE_MODE !== 'postgres';
}

