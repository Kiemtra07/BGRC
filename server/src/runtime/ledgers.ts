/**
 * Các sổ và kho nằm trong bảng riêng của Postgres: sổ sự kiện, trạng thái khoá đăng nhập, phiên, bảng chiếu hồ sơ, bộ nhớ chống lặp. Khi chạy bằng tệp JSON hay bộ nhớ thì chúng không có và mã quay về đường ghi snapshot.
 */
import { stateRepository } from './repositories';
import { PostgresStateRepository, PostgresPoolLike } from '../repositories/postgres-state';
import { PostgresWorkflowEventLedger } from '../repositories/workflow-event-ledger';
import { pool } from '../adapters/postgres';
import { PostgresSecurityEventLedger } from '../repositories/security-event-ledger';
import { PostgresAuthSecurityState } from '../repositories/auth-security-state';
import { PostgresAuthSessions } from '../repositories/auth-sessions';
import { PostgresFindingRecords } from '../repositories/finding-records';
import {
  IdempotencyStore,
  PostgresIdempotencyStore,
  MemoryIdempotencyStore,
  IdempotencyRecord,
} from '../repositories/idempotency-store';
import { appState } from './state';

export const workflowEventLedger = stateRepository instanceof PostgresStateRepository
  ? new PostgresWorkflowEventLedger({ pool: pool as unknown as PostgresPoolLike })
  : undefined;

export const securityEventLedger = stateRepository instanceof PostgresStateRepository
  ? new PostgresSecurityEventLedger({ pool: pool as unknown as PostgresPoolLike })
  : undefined;

// Login lockout and TOTP replay need a row-level database boundary when serverless instances
// scale horizontally. Local JSON/memory retains the development fallback below.
export const postgresAuthSecurityState = stateRepository instanceof PostgresStateRepository
  ? new PostgresAuthSecurityState(pool as unknown as PostgresPoolLike)
  : undefined;

// Phiên đăng nhập ở PostgreSQL nằm trong bảng riêng: đăng nhập, đăng xuất, xác thực lại và thu hồi
// không còn đọc rồi ghi lại cả snapshot. Local JSON và bộ nhớ vẫn giữ phiên trong snapshot.
// Triển khai mã trước khi chạy migration 0132 và 0135 thì bảng chưa có hoặc còn cấu trúc cũ của 0070; khi đó giữ
// phiên trong snapshot thay vì làm hỏng mọi lượt đăng nhập, và lần khởi động sau migration sẽ tự chuyển sang bảng riêng.
// Vì thế phải dò đúng cột `session_id`, không chỉ tên bảng.
export async function authSessionsTableExists(poolLike: PostgresPoolLike): Promise<boolean> {
  const client = await poolLike.connect();
  try {
    const result = await client.query(
      "SELECT EXISTS (SELECT 1 FROM information_schema.columns "
      + "WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'session_id') AS present",
    );
    return result.rows[0]?.present === true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}

export const postgresAuthSessions = stateRepository instanceof PostgresStateRepository
  && await authSessionsTableExists(pool as unknown as PostgresPoolLike)
  ? new PostgresAuthSessions(pool as unknown as PostgresPoolLike)
  : undefined;

export const usesSessionTable = Boolean(postgresAuthSessions);

/**
 * Bảng `idempotency_keys` có sẵn từ 0003 và có `expires_at`; ở chế độ postgres, bộ nhớ chống lặp
 * chuyển hẳn sang đó. Snapshot vì thế không còn lớn dần theo số lệnh ghi: trước đây mỗi lệnh để
 * lại vĩnh viễn một bản sao toàn bộ phản hồi ngay trong blob mà mọi request đều phải đọc và ghi.
 */
/**
 * Chiếu hồ sơ sang bảng `finding_records` để Postgres lọc theo phạm vi thay cho `Array.filter`.
 *
 * Cờ `FINDINGS_READ_PATH` quyết định danh sách hồ sơ đọc từ đâu; mặc định vẫn là `memory`, tức
 * hành vi không đổi cho tới khi có người bật. Việc *ghi* chiếu thì luôn chạy khi có Postgres, nên
 * lúc bật cờ thì bảng đã sẵn dữ liệu chứ không phải bắt đầu từ rỗng.
 */
export const findingRecords = stateRepository instanceof PostgresStateRepository
  ? new PostgresFindingRecords({ pool: pool as unknown as PostgresPoolLike })
  : undefined;

export const findingsReadPath = process.env.FINDINGS_READ_PATH === 'sql' && findingRecords ? 'sql' : 'memory';

/**
 * Cờ `FINDINGS_WRITE_PATH` quyết định bản chiếu hồ sơ được ghi lúc nào.
 *
 * - `async` (mặc định, như trước): ghi sau khi snapshot đã COMMIT, ngoài giao dịch, lỗi chỉ ghi log và
 *   lượt ghi sau bắt kịp. Nhanh nhất cho người dùng, nhưng bảng chiếu có thể chậm hơn snapshot.
 * - `dual`: ghi cùng giao dịch với snapshot. Hai nơi cùng COMMIT hoặc cùng ROLLBACK nên không lệch nhịp,
 *   đổi lại một lỗi ở bảng chiếu làm hỏng cả lệnh, và khóa ghi của snapshot giữ lâu hơn một lượt so vân tay.
 *
 * `dual` vẫn ghi snapshot như cũ và không đổi cách gộp khi xung đột. Đây là bước đệm tới B5, không phải B5.
 */
export const findingsWritePath = process.env.FINDINGS_WRITE_PATH === 'dual' && findingRecords ? 'dual' : 'async';

/**
 * Cờ `FINDINGS_STORAGE` quyết định hồ sơ nằm ở đâu (bước B5).
 *
 * - `snapshot` (mặc định, như trước): hồ sơ là một mảng trong snapshot; bảng `finding_records` chỉ là bản chiếu.
 * - `records`: bảng `finding_records` là nơi lưu hồ sơ và snapshot thôi mang `findings`. Mỗi lượt ghi chỉ gộp và
 *   ghi những hồ sơ có đổi, trong cùng giao dịch với snapshot, với cùng quy tắc xung đột (gộp theo trường).
 *
 * Chỉ có tác dụng với PostgreSQL. Đây là cửa một chiều khi đã ghi: snapshot mất `findings`, nên quay về `snapshot`
 * cần chạy lệnh khôi phục trong `docs/SCALE_ROLLOUT_RUNBOOK.md` trước. Phải backfill và verify bảng trước khi bật.
 */
export const findingsStorage: 'snapshot' | 'records' = process.env.FINDINGS_STORAGE === 'records' && findingRecords ? 'records' : 'snapshot';

export const usesPostgresIdempotency = stateRepository instanceof PostgresStateRepository;

export const idempotencyStore: IdempotencyStore = usesPostgresIdempotency
  ? new PostgresIdempotencyStore(pool as unknown as PostgresPoolLike)
  : new MemoryIdempotencyStore(() => appState.idempotencyRecords as Record<string, IdempotencyRecord>);

