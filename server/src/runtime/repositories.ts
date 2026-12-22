/**
 * Các kho và tài nguyên hạ tầng dùng chung: kho trạng thái, kho nháp cá nhân, outbox.
 */
import { createStateRepository } from '../repositories/state-repository';
import type { LocalAppState } from './types';
import path from 'node:path';
import crypto from 'node:crypto';
import { PostgresStateRepository, PostgresPoolLike } from '../repositories/postgres-state';
import { PostgresOutbox } from '../repositories/outbox';
import { pool } from '../adapters/postgres';
import {
  type UserDraftStore,
  PostgresUserDrafts,
  UnavailableUserDraftStore,
  FileUserDraftStore,
  DraftStoreUnavailableError,
} from '../repositories/user-drafts';
import { HttpProblem } from '../http/problem';

export const stateRepository = createStateRepository<LocalAppState>({
  filePath: process.env.LOCAL_STATE_FILE ?? path.join(process.cwd(), 'data', 'local-state.json'),
  dataStoreMode: process.env.DATA_STORE_MODE,
  persistenceEnabled: process.env.NODE_ENV !== 'test',
  snapshotId: process.env.STATE_SNAPSHOT_ID
    ?? (process.env.NODE_ENV === 'test' ? `test-${process.pid}-${crypto.randomUUID().slice(0, 8)}` : undefined),
});

export const postgresOutbox = stateRepository instanceof PostgresStateRepository
  ? new PostgresOutbox(pool as unknown as PostgresPoolLike)
  : undefined;

// Nháp giải trình đang soạn, lưu theo người dùng để không mất khi đóng trình duyệt hay đổi máy.
// Bảng riêng (migration 0133) nên mỗi lần lưu chỉ ghi các hàng của chính người đó, không đụng snapshot.
export async function publicTableExists(poolLike: PostgresPoolLike, name: string): Promise<boolean> {
  const client = await poolLike.connect();
  try {
    const result = await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${name}`]);
    return result.rows[0]?.present === true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}

export const userDraftStore: UserDraftStore = stateRepository instanceof PostgresStateRepository
  ? (await publicTableExists(pool as unknown as PostgresPoolLike, 'user_drafts')
    ? new PostgresUserDrafts(pool as unknown as PostgresPoolLike)
    : new UnavailableUserDraftStore('Chưa có bảng user_drafts (migration 0133).'))
  : new FileUserDraftStore(process.env.NODE_ENV === 'test' ? undefined : path.join(process.cwd(), 'data', 'user-drafts.json'));

export function draftStoreUnavailable(error: unknown): never {
  if (error instanceof DraftStoreUnavailableError) {
    throw new HttpProblem(503, 'DRAFT_STORE_UNAVAILABLE', 'Chưa lưu nháp lên máy chủ được', 'Máy chủ chưa sẵn sàng lưu nháp. Nháp vẫn được giữ trên máy này.');
  }
  throw error;
}

