/**
 * Xác thực lời gọi ngược từ dịch vụ quét minh chứng.
 */
import { FastifyRequest } from 'fastify';
import { HttpProblem } from '../http/problem';
import crypto from 'node:crypto';

export function scannerCallbackToken(): string | undefined {
  return process.env.EVIDENCE_SCANNER_CALLBACK_TOKEN
    ?? (process.env.NODE_ENV === 'test' ? 'test-evidence-scanner-callback-token' : undefined);
}

export function requireEvidenceScannerCallback(request: FastifyRequest): void {
  const expectedValue = scannerCallbackToken();
  if (!expectedValue) {
    throw new HttpProblem(503, 'EVIDENCE_SCANNER_NOT_CONFIGURED', 'Dịch vụ quét chưa sẵn sàng', 'Máy chủ chưa có EVIDENCE_SCANNER_CALLBACK_TOKEN.');
  }
  const expected = Buffer.from(expectedValue, 'utf8');
  const received = Buffer.from(String(request.headers['x-evidence-scanner-token'] ?? ''), 'utf8');
  if (expected.length === 0 || expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    throw new HttpProblem(401, 'EVIDENCE_SCANNER_CALLBACK_UNAUTHORIZED', 'Không thể xác thực scanner', 'Callback scanner không có mã xác thực hợp lệ.');
  }
}

