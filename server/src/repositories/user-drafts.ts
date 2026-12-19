import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { PostgresPoolLike } from './postgres-state';
import { withBackendTransaction } from './postgres-transaction';

/** Các nhóm nháp được phép. Thêm nhóm mới là thêm vào đây, không nhận tên nhóm tùy ý từ máy khách. */
export const DRAFT_SCOPES = ['grid-explanations'] as const;
export type DraftScope = (typeof DRAFT_SCOPES)[number];

export const DRAFT_LIMITS = {
  /** Số nháp tối đa mỗi người dùng trong một nhóm. */
  maxPerScope: 200,
  maxKeyLength: 128,
  maxTextLength: 8_000,
  /** Nháp không ai sửa quá ngần này ngày thì bị dọn. */
  retentionDays: 90,
} as const;

/** Nhóm nháp trên đường dẫn. Đặt cạnh `DRAFT_SCOPES` để máy chủ và tài liệu OpenAPI dùng cùng một khai báo. */
export const DraftScopeSchema = z.enum(DRAFT_SCOPES);

/** Thân yêu cầu ghi nháp: khóa là mã ô, giá trị `null` là xóa nháp. */
export const DraftChangesBodySchema = z.object({
  drafts: z.record(
    z.string().min(1).max(DRAFT_LIMITS.maxKeyLength).refine(key => key !== '__proto__', 'Khóa nháp không hợp lệ.'),
    z.union([z.null(), z.object({ text: z.string().max(DRAFT_LIMITS.maxTextLength), updatedAt: z.string().datetime() })]),
  ).refine(value => Object.keys(value).length <= DRAFT_LIMITS.maxPerScope, `Mỗi lần gửi tối đa ${DRAFT_LIMITS.maxPerScope} nháp.`),
});

export interface DraftEntry { text: string; updatedAt: string }
/** `null` là xóa nháp. `updatedAt` là lúc người dùng sửa lần cuối trên máy của họ. */
export type DraftChange = { text: string; updatedAt: string } | null;
export type DraftMap = Record<string, DraftEntry>;

export interface UserDraftStore {
  list(userId: string, scope: DraftScope): Promise<DraftMap>;
  /**
   * Áp một loạt thay đổi rồi trả toàn bộ nháp hiện có của nhóm. Hai máy cùng sửa một nháp thì bản có
   * `updatedAt` mới hơn thắng; bản cũ hơn bị bỏ qua chứ không đè.
   */
  apply(userId: string, scope: DraftScope, changes: Record<string, DraftChange>, now: Date): Promise<DraftMap>;
}

/** Bảng thiếu (chưa chạy migration 0133): báo rõ thay vì làm hỏng bảng nhập liệu. */
export class UnavailableUserDraftStore implements UserDraftStore {
  public constructor(private readonly reason: string) {}
  public async list(): Promise<DraftMap> { throw new DraftStoreUnavailableError(this.reason); }
  public async apply(): Promise<DraftMap> { throw new DraftStoreUnavailableError(this.reason); }
}

export class DraftStoreUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'DraftStoreUnavailableError';
  }
}

function cutoff(now: Date): string {
  return new Date(now.getTime() - DRAFT_LIMITS.retentionDays * 24 * 60 * 60 * 1_000).toISOString();
}

type Tree = Record<string, Record<string, DraftMap>>;

/**
 * Nháp trong bộ nhớ, tùy chọn ghi ra một tệp JSON riêng cho bản chạy local. Không nằm trong snapshot nên
 * mỗi lần lưu nháp không kéo theo việc ghi lại cả trạng thái hệ thống.
 */
export class FileUserDraftStore implements UserDraftStore {
  private tree: Tree = {};
  private queue: Promise<void> = Promise.resolve();

  public constructor(private readonly filePath?: string) {
    if (filePath && fs.existsSync(filePath)) {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) this.tree = parsed as Tree;
      } catch {
        // Tệp hỏng thì bắt đầu lại: nháp không phải dữ liệu nghiệp vụ.
        this.tree = {};
      }
    }
  }

  public async list(userId: string, scope: DraftScope): Promise<DraftMap> {
    return structuredClone(this.tree[userId]?.[scope] ?? {});
  }

  public apply(userId: string, scope: DraftScope, changes: Record<string, DraftChange>, now: Date): Promise<DraftMap> {
    const run = this.queue.then(async () => {
      const mine = (this.tree[userId] ??= {});
      const drafts = (mine[scope] ??= {});
      const oldest = cutoff(now);
      for (const [key, entry] of Object.entries(drafts)) if (entry.updatedAt < oldest) delete drafts[key];
      for (const [key, change] of Object.entries(changes)) {
        const existing = drafts[key];
        if (change === null) { delete drafts[key]; continue; }
        if (existing && existing.updatedAt > change.updatedAt) continue;
        drafts[key] = { text: change.text, updatedAt: change.updatedAt };
      }
      const overflow = Object.entries(drafts).sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt)).slice(DRAFT_LIMITS.maxPerScope);
      for (const [key] of overflow) delete drafts[key];
      if (Object.keys(drafts).length === 0) delete mine[scope];
      if (Object.keys(mine).length === 0) delete this.tree[userId];
      await this.flush();
      return structuredClone(this.tree[userId]?.[scope] ?? {});
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async flush(): Promise<void> {
    if (!this.filePath) return;
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    await fs.promises.writeFile(temporary, JSON.stringify(this.tree), 'utf8');
    await fs.promises.rename(temporary, this.filePath);
  }
}

/** Nháp trong bảng `user_drafts`: mỗi lần lưu chỉ chạm các hàng của đúng người dùng đó. */
export class PostgresUserDrafts implements UserDraftStore {
  public constructor(private readonly pool: PostgresPoolLike) {}

  public async list(userId: string, scope: DraftScope): Promise<DraftMap> {
    return withBackendTransaction(this.pool, async client => this.read(client, userId, scope));
  }

  public async apply(userId: string, scope: DraftScope, changes: Record<string, DraftChange>, now: Date): Promise<DraftMap> {
    return withBackendTransaction(this.pool, async client => {
      await client.query('DELETE FROM user_drafts WHERE user_id = $1 AND updated_at < $2', [userId, cutoff(now)]);
      for (const [key, change] of Object.entries(changes)) {
        if (change === null) {
          await client.query('DELETE FROM user_drafts WHERE user_id = $1 AND scope = $2 AND draft_key = $3', [userId, scope, key]);
          continue;
        }
        await client.query(
          `INSERT INTO user_drafts(user_id, scope, draft_key, body, updated_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (user_id, scope, draft_key)
           DO UPDATE SET body = EXCLUDED.body, updated_at = EXCLUDED.updated_at
           WHERE user_drafts.updated_at <= EXCLUDED.updated_at`,
          [userId, scope, key, change.text, change.updatedAt],
        );
      }
      await client.query(
        `DELETE FROM user_drafts
          WHERE user_id = $1 AND scope = $2 AND draft_key IN (
            SELECT draft_key FROM user_drafts WHERE user_id = $1 AND scope = $2 ORDER BY updated_at DESC OFFSET $3)`,
        [userId, scope, DRAFT_LIMITS.maxPerScope],
      );
      return this.read(client, userId, scope);
    });
  }

  private async read(client: { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> }, userId: string, scope: DraftScope): Promise<DraftMap> {
    const result = await client.query(
      'SELECT draft_key, body, updated_at FROM user_drafts WHERE user_id = $1 AND scope = $2 ORDER BY draft_key',
      [userId, scope],
    );
    const drafts: DraftMap = {};
    for (const row of result.rows as Array<Record<string, unknown>>) {
      const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(String(row.updated_at)).toISOString();
      drafts[String(row.draft_key)] = { text: String(row.body), updatedAt };
    }
    return drafts;
  }
}
