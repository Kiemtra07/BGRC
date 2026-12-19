import { describe, expect, it } from 'vitest';
import { HttpProblem, normalizeProblem, workflowErrorToProblem } from '../../server/src/http/problem';
import { WorkflowError } from '../../server/src/modules/workflow/workflow-service';
import { StateMergeConflictError } from '../../server/src/state/three-way-state-merge';

describe('HTTP problem normalization', () => {
  it('returns an explicit retryable conflict for concurrent serverless state edits', () => {
    const problem = normalizeProblem(new StateMergeConflictError('appUsers[user-1].roles'));

    expect(problem).toMatchObject({ status: 409, code: 'STATE_MERGE_CONFLICT' });
    expect(problem.message).toMatch(/tải lại.*thử lại/i);
  });

  it('preserves safe Fastify 4xx parser errors instead of converting them to HTTP 500', () => {
    const error = Object.assign(new Error('Body cannot be empty'), {
      statusCode: 400,
      code: 'FST_ERR_CTP_EMPTY_JSON_BODY',
    });

    const problem = normalizeProblem(error);

    expect(problem).toMatchObject({ status: 400, code: 'INVALID_REQUEST_BODY' });
  });

  describe('lỗi workflow', () => {
    it('đổi mã, trạng thái và câu giải thích từ trường riêng, không đọc từ chuỗi thông điệp', () => {
      const error = new WorkflowError({ status: 409, code: 'VERSION_CONFLICT', detail: 'Hồ sơ đã được người khác cập nhật.' });

      expect(workflowErrorToProblem(error)).toMatchObject({
        status: 409, code: 'VERSION_CONFLICT', title: 'Xung đột phiên bản hồ sơ', message: 'Hồ sơ đã được người khác cập nhật.',
      });
    });

    it('giữ nguyên mã khi thông điệp chứa dấu gạch dài hoặc chữ giống mã lỗi', () => {
      const error = new WorkflowError({ status: 403, code: 'FORBIDDEN', detail: '500: INTERNAL_ERROR \u2014 chuỗi lạ trong lời giải thích' });

      expect(workflowErrorToProblem(error)).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    });

    it('một lỗi thường mang thông điệp kiểu cũ không còn được coi là lỗi nghiệp vụ', () => {
      expect(workflowErrorToProblem(new Error('403: FORBIDDEN \u2014 thử'))).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    });

    it('chuyển tiếp HttpProblem có sẵn', () => {
      const problem = new HttpProblem(404, 'FINDING_NOT_FOUND', 'Không tìm thấy', 'Không có hồ sơ này.');

      expect(workflowErrorToProblem(problem)).toBe(problem);
    });

    it('mã lỗi chưa có tiêu đề riêng dùng tiêu đề chung', () => {
      const error = new WorkflowError({ status: 403, code: 'APPROVER_NOT_ASSIGNED', detail: 'Hồ sơ này được phân cho người khác duyệt.' });

      expect(workflowErrorToProblem(error).title).toBe('Lỗi workflow');
    });
  });
});
