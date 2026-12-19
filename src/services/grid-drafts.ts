import type { KeyValueStorage } from './staged-import-retry';

export interface DraftEntry { text: string; updatedAt: string }
/** `null` là đã xóa nháp trên máy này mà máy chủ chưa biết. */
export type DraftChange = DraftEntry | null;

export interface DraftState {
  /** Nháp đang có trên máy này. */
  entries: Record<string, DraftEntry>;
  /** Thay đổi chưa được máy chủ xác nhận. Có khóa ở đây nghĩa là chưa đồng bộ. */
  pending: Record<string, DraftChange>;
}

const stateKey = (userId: string) => `audit-bgs:grid-draft-sync:${userId}`;
/** Định dạng trước đây: chỉ có chữ, không có giờ sửa. */
const previousKey = (userId: string) => `audit-bgs:grid-drafts:${userId}`;
/** Khóa cũ dùng chung mọi tài khoản trong localStorage, không bao giờ bị xóa. */
const LEGACY_DRAFT_KEY = 'auditbgs.grid-drafts.v1';

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isEntry = (value: unknown): value is DraftEntry =>
  isRecord(value) && typeof value.text === 'string' && typeof value.updatedAt === 'string';

/**
 * Giải trình đã gõ nhưng chưa gửi. Bản trên máy giữ trong tab và theo từng tài khoản (máy chi nhánh
 * thường dùng chung); bản gốc nằm ở máy chủ nên đóng trình duyệt hay đổi máy vẫn còn.
 */
export function loadDraftState(storage: KeyValueStorage, userId: string, now: () => Date = () => new Date()): DraftState {
  try {
    const raw = storage.getItem(stateKey(userId));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        const entries = isRecord(parsed.entries) ? Object.fromEntries(Object.entries(parsed.entries).filter(([, value]) => isEntry(value))) as Record<string, DraftEntry> : {};
        const pending = isRecord(parsed.pending)
          ? Object.fromEntries(Object.entries(parsed.pending).filter(([, value]) => value === null || isEntry(value))) as Record<string, DraftChange>
          : {};
        return { entries, pending };
      }
    }
    const previous = storage.getItem(previousKey(userId));
    if (previous) {
      // Nháp ở định dạng cũ chưa từng lên máy chủ: coi là chưa đồng bộ để lần mở này gửi lên.
      const parsed: unknown = JSON.parse(previous);
      if (isRecord(parsed)) {
        const stamp = now().toISOString();
        const entries: Record<string, DraftEntry> = {};
        for (const [key, value] of Object.entries(parsed)) if (typeof value === 'string' && value) entries[key] = { text: value, updatedAt: stamp };
        return { entries, pending: { ...entries } };
      }
    }
  } catch {
    // Dữ liệu hỏng: bắt đầu trống, bản ở máy chủ (nếu có) sẽ được nạp lại.
  }
  return { entries: {}, pending: {} };
}

export function saveDraftState(storage: KeyValueStorage, userId: string, state: DraftState): void {
  try {
    if (Object.keys(state.entries).length === 0 && Object.keys(state.pending).length === 0) storage.removeItem(stateKey(userId));
    else storage.setItem(stateKey(userId), JSON.stringify(state));
    storage.removeItem(previousKey(userId));
  } catch {
    // Trình duyệt chặn hoặc đầy bộ nhớ: nháp chỉ còn trong trang đang mở và ở máy chủ.
  }
}

/** Đăng xuất: bỏ bản trên máy này. Bản ở máy chủ vẫn còn cho lần đăng nhập sau. */
export function clearGridDrafts(storage: KeyValueStorage, userId: string): void {
  try {
    storage.removeItem(stateKey(userId));
    storage.removeItem(previousKey(userId));
  } catch {
    // Không có bộ nhớ thì cũng không có nháp để xóa.
  }
}

export function discardLegacyGridDrafts(storage: KeyValueStorage): void {
  try {
    storage.removeItem(LEGACY_DRAFT_KEY);
  } catch {
    // Như trên.
  }
}
