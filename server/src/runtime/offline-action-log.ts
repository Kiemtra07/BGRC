/**
 * Thao tác làm khi mất mạng được gửi lên muộn, nên web ghi thêm giờ người dùng bấm trên máy để tham
 * chiếu. Hạn xử lý vẫn tính theo lúc web nhận, vì đồng hồ máy người dùng chỉnh được.
 */
import { FastifyInstance } from 'fastify';
import { formatDateTime } from '../../../shared/date-format';
import { requestUsers } from './access';
import { flushSecurityEvents, recordUserSecurityEvent } from './persistence';

const HEADER = 'x-client-action-at';
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export function registerOfflineActionLog(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    const clickedAt = request.headers[HEADER];
    if (request.method === 'GET' || reply.statusCode >= 300) return payload;
    if (typeof clickedAt !== 'string' || !INSTANT.test(clickedAt) || Number.isNaN(Date.parse(clickedAt))) return payload;
    const user = requestUsers.get(request);
    if (!user) return payload;
    try {
      recordUserSecurityEvent(request, user, {
        type: 'OFFLINE_ACTION_SYNCED',
        outcome: 'SUCCESS',
        subject: request.url.split('?')[0],
        detail: `Làm trên máy lúc ${formatDateTime(clickedAt)}, web nhận lúc ${formatDateTime(new Date())}.`,
      });
      await flushSecurityEvents();
    } catch (error) {
      // Thao tác đã lưu xong. Trả lỗi lúc này làm máy tưởng chưa gửi được và gửi lại.
      request.log.error({ err: error }, 'Không ghi được giờ bấm trên máy vào nhật ký.');
    }
    return payload;
  });
}
