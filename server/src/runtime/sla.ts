/**
 * Tính lại hạn xử lý (SLA) của hồ sơ và tìm các sự kiện cần đưa vào hàng đợi gửi đi.
 */
import { Finding, ReportChannel } from '../../../shared/contracts';
import { type EnqueueOutboxEvent, insertOutboxEvents } from '../repositories/outbox';
import { postgresOutbox, stateRepository } from './repositories';
import { normalizedSlaConfig } from './report-channels';
import { slaDaysRemaining, runSlaEvaluation } from '../worker/sla-worker';
import { findingRecords, findingsStorage, findingsWritePath, idempotencyStore, workflowEventLedger } from './ledgers';
import { app } from './app-instance';
import { appState } from './state';
import { currentSourceRevision, durableState, persistedLocalState, projectFindingRecordsWithin, restoreDurableLocalState } from './persistence';
import { replaceFindingsAfterWrite } from './finding-storage';
import type { FindingRecordRow } from '../repositories/finding-records';
import type { PostgresClientLike } from '../repositories/postgres-state';
import { PostgresStateRepository } from '../repositories/postgres-state';

export interface SlaRunResult {
  evaluatedCount: number;
  updatedCount: number;
  overdueCount: number;
  dueSoonCount: number;
}

export function dueSlaOutboxEvents(
  latestFindings: Finding[],
  channels: ReportChannel[],
  asOfDate: Date,
): EnqueueOutboxEvent[] {
  if (!postgresOutbox) return [];
  const events = latestFindings.flatMap(finding => {
    if (finding.workflowStatus === 'WAIVED_RESOLVED') return [];
    const channel = channels.find(item => item.id === finding.channelId);
    const slaConfig = normalizedSlaConfig(channel?.slaConfig);
    const daysRemaining = slaDaysRemaining(finding.deadlineDate, asOfDate, slaConfig);
    const payload = {
      findingId: finding.id,
      deadlineDate: finding.deadlineDate,
      daysRemaining,
      workflowStatus: finding.workflowStatus,
    };
    if (slaConfig.reminderDaysBefore.includes(daysRemaining)) {
      return [{
        eventType: 'SLA_REMINDER', aggregateType: 'FINDING', aggregateId: finding.id, payload,
        dedupeKey: `sla-reminder:${finding.id}:${finding.deadlineDate}:${daysRemaining}`,
      }];
    }
    const overdueDays = Math.max(0, -daysRemaining);
    if (daysRemaining < 0 && overdueDays >= slaConfig.escalationAfterDaysOverdue) {
      return [{
        eventType: 'SLA_ESCALATION', aggregateType: 'FINDING', aggregateId: finding.id, payload: { ...payload, overdueDays },
        dedupeKey: `sla-escalation:${finding.id}:${finding.deadlineDate}:${overdueDays}`,
      }];
    }
    return [];
  });
  return events;
}

export async function evaluateCurrentSlaState(): Promise<SlaRunResult> {
  // Cron hằng ngày là chỗ tự nhiên để dọn khoá chống lặp đã hết hạn: nó chạy sẵn, ngoài đường đi
  // của người dùng, và lần dọn chỉ là một DELETE dùng đúng chỉ mục idx_idempotency_expires có sẵn
  // từ 0003. Bản ghi hết hạn cũng đã bị `get` lọc theo `expires_at`, nên lượt dọn chỉ thu hồi chỗ.
  try {
    await idempotencyStore.prune();
  } catch (error) {
    // Dọn rác không được phép làm hỏng lượt đánh giá SLA: đó mới là việc chính của cron này.
    app.log.warn({ err: error }, 'Không dọn được khoá chống lặp hết hạn; bỏ qua lượt này.');
  }
  let result = { updatedCount: 0, overdueCount: 0, dueSoonCount: 0 };
  const runtimeWorkflowEvents = workflowEventLedger ? appState.workflowEvents : undefined;
  const asOfDate = new Date();
  let dueEvents: EnqueueOutboxEvent[] = [];
  // Chế độ `records`: hồ sơ không nằm trong snapshot nên phải đọc từ bảng, đánh giá, và ghi lại đúng các dòng đổi.
  let evaluatedRows: FindingRecordRow[] = [];
  let changedRows: FindingRecordRow[] = [];
  const evaluateOnRecords = async (client: PostgresClientLike, channels: ReportChannel[]): Promise<void> => {
    evaluatedRows = await findingRecords!.loadAllWithin(client);
    const findings = evaluatedRows.map(row => row.finding);
    const before = findings.map(finding => JSON.stringify(finding));
    result = runSlaEvaluation(findings, asOfDate, finding => {
      const channel = channels.find(item => item.id === finding.channelId);
      return Math.max(0, ...normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore);
    }, finding => normalizedSlaConfig(channels.find(item => item.id === finding.channelId)?.slaConfig));
    dueEvents = dueSlaOutboxEvents(findings, channels, asOfDate);
    changedRows = evaluatedRows.filter((row, index) => JSON.stringify(row.finding) !== before[index]);
  };
  const saved = await durableState.persistAsync(
    async () => stateRepository instanceof PostgresStateRepository
      ? stateRepository.updateWithWorkflowEvents(
        persistedLocalState(),
        async (latest, client) => {
          if (findingsStorage === 'records') {
            await evaluateOnRecords(client, latest.reportChannels);
            return;
          }
          result = runSlaEvaluation(latest.findings, asOfDate, finding => {
            const channel = latest.reportChannels.find(item => item.id === finding.channelId);
            const reminderDays = normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore;
            return Math.max(0, ...reminderDays);
          }, finding => normalizedSlaConfig(latest.reportChannels.find(item => item.id === finding.channelId)?.slaConfig));
          dueEvents = dueSlaOutboxEvents(latest.findings, latest.reportChannels, asOfDate);
        },
        [],
        async (client, state) => {
          await insertOutboxEvents(client, dueEvents);
          if (findingsWritePath === 'dual') await projectFindingRecordsWithin(client, state);
          if (findingsStorage === 'records') {
            await findingRecords!.writeWithin(client, changedRows.map(row => ({ finding: row.finding, evidenceCount: row.evidenceCount })), [], currentSourceRevision());
          }
        },
      )
      : stateRepository.update(persistedLocalState(), latest => {
        result = runSlaEvaluation(latest.findings, asOfDate, finding => {
          const channel = latest.reportChannels.find(item => item.id === finding.channelId);
          const reminderDays = normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore;
            return Math.max(0, ...reminderDays);
          }, finding => normalizedSlaConfig(latest.reportChannels.find(item => item.id === finding.channelId)?.slaConfig));
      }),
    restored => restoreDurableLocalState(restored, runtimeWorkflowEvents),
  );
  restoreDurableLocalState(saved, workflowEventLedger ? appState.workflowEvents : undefined);
  if (findingsStorage === 'records') replaceFindingsAfterWrite(evaluatedRows.map(row => ({ finding: row.finding, evidenceCount: row.evidenceCount })), currentSourceRevision());
  appState.lastSuccessfulSlaRunAt = new Date().toISOString();
  return { evaluatedCount: findingsStorage === 'records' ? evaluatedRows.length : saved.findings.length, ...result };
}

