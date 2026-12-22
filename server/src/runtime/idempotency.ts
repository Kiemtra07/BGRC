/**
 * Khoá chống lặp của yêu cầu ghi: giữ chỗ, trả lại phản hồi cũ và ghi nhớ phản hồi mới.
 */
import { FastifyRequest } from 'fastify';
import { Finding, UserProfile } from '../../../shared/contracts';
import type { IdempotencyContext } from './types';
import { HttpProblem } from '../http/problem';
import crypto from 'node:crypto';
import { idempotencyStore } from './ledgers';

export const idempotencyRequests = new WeakMap<FastifyRequest, { cacheKey: string; requestHash: string; claimToken?: string; claimed: boolean }>();

export async function idempotencyContext<T = Finding>(
  request: FastifyRequest,
  user: UserProfile,
  body: unknown,
): Promise<IdempotencyContext<T>> {
  const rawKey = request.headers['idempotency-key'];
  const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
  if (!key) {
    throw new HttpProblem(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Thiếu Idempotency-Key', 'Mọi lệnh thay đổi trạng thái phải có Idempotency-Key để chống xử lý lặp.');
  }
  if (key.length > 255) {
    throw new HttpProblem(422, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key không hợp lệ', 'Idempotency-Key không được dài quá 255 ký tự.');
  }

  const path = request.url.split('?')[0];
  const cacheKey = `${user.id}:${request.method}:${request.url}:${key}`;
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const claim = await idempotencyStore.claim(cacheKey, requestHash, { method: request.method, path });
  if (claim.state === 'CONFLICT') {
    throw new HttpProblem(409, 'IDEMPOTENCY_CONFLICT', 'Xung đột Idempotency-Key', 'Idempotency-Key đã được dùng với nội dung yêu cầu khác.');
  }
  if (claim.state === 'IN_PROGRESS') {
    throw new HttpProblem(409, 'IDEMPOTENCY_IN_PROGRESS', 'Yêu cầu đang được xử lý', 'Một yêu cầu cùng Idempotency-Key đang xử lý. Hãy chờ kết quả hoặc dùng khóa mới cho nội dung khác.');
  }
  if (claim.state === 'REPLAY') {
    return {
      cacheKey,
      requestHash,
      method: request.method,
      path,
      replay: structuredClone(claim.record.response) as T,
    };
  }
  const context = { cacheKey, requestHash, claimToken: claim.claimToken, method: request.method, path, claimed: true };
  idempotencyRequests.set(request, context);
  return context;
}

export async function rememberIdempotentResponse<T>(
  context: { cacheKey?: string; requestHash?: string; claimToken?: string; method?: string; path?: string; claimed?: boolean },
  response: T,
  status = 200,
): Promise<void> {
  if (!context.cacheKey || !context.requestHash) return;
  await idempotencyStore.put(
    context.cacheKey,
    { requestHash: context.requestHash, claimToken: context.claimToken, response: structuredClone(response) },
    { method: context.method ?? 'POST', path: context.path ?? '', status },
  );
  context.claimed = false;
}

