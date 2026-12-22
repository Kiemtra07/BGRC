/**
 * Ghi lại trạng thái tương thích lúc khởi động và tự phục hồi khi gặp xung đột gộp trạng thái.
 */
import { StateMergeConflictError } from '../state/three-way-state-merge';
import { stateRepository } from './repositories';
import {
  currentLocalState,
  SECURITY_EVENT_RETENTION,
  restoreDurableLocalState,
  durableState,
  persistedLocalState,
  persistLocalState,
} from './persistence';
import { findingsStorage, workflowEventLedger, securityEventLedger } from './ledgers';
import { loadFindingsFromRecords } from './finding-storage';
import { PostgresStateRepository } from '../repositories/postgres-state';
import type { SecurityEvent } from './types';
import { appState } from './state';
import { app } from './app-instance';

/**
 * Backfill tương thích chạy lúc cold start không được làm chết serverless function chỉ vì một
 * instance khác vừa ghi cùng snapshot. Conflict thật trong thao tác nghiệp vụ vẫn đi qua
 * `normalizeProblem()` và trả 409; riêng cold-start backfill thì bỏ thay đổi cục bộ, đọc lại bản
 * mới nhất từ repository rồi để request tiếp theo tiếp tục phục vụ dữ liệu đó.
 */
export async function recoverStartupStateMergeConflict(error: StateMergeConflictError): Promise<void> {
  const latest = await stateRepository.load(currentLocalState());
  const latestWorkflowEvents = workflowEventLedger ? await workflowEventLedger.loadAll() : undefined;
  const latestSecurityEvents = securityEventLedger
    ? await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION) as SecurityEvent[]
    : undefined;
  restoreDurableLocalState(latest, latestWorkflowEvents);
  if (findingsStorage === 'records') {
    await loadFindingsFromRecords(stateRepository instanceof PostgresStateRepository ? stateRepository.currentVersion() : undefined);
  }
  if (latestSecurityEvents) appState.securityEvents = latestSecurityEvents;
  // The failed compatibility projection is intentionally discarded. Treat the rehydrated state as
  // the new local base so the next request does not retry against the stale pre-conflict snapshot.
  appState.repositoryHydrationBaseline = undefined;
  durableState.hydrate(persistedLocalState());
  app.log.warn(
    { conflictPath: error.conflictPath },
    'Bỏ qua xung đột state trong backfill cold start; đã nạp lại snapshot mới nhất.',
  );
}

export async function persistStartupCompatibilityState(): Promise<void> {
  try {
    await persistLocalState();
  } catch (error) {
    if (!(error instanceof StateMergeConflictError)) throw error;
    await recoverStartupStateMergeConflict(error);
  }
}

