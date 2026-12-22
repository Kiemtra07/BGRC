/**
 * Thể hiện Fastify dùng chung. Đặt riêng để các mô-đun runtime ghi nhật ký qua `app.log` mà không phải nhập ngược app.ts.
 */
import fastify, { FastifyInstance } from 'fastify';

export const app: FastifyInstance = fastify({
  logger: process.env.NODE_ENV !== 'test',
  // Trên Vercel mọi yêu cầu đi qua edge proxy, nên nếu không tin x-forwarded-for thì req.ip luôn
  // là IP của proxy và nhật ký an ninh sẽ ghi cùng một địa chỉ cho tất cả mọi người. Bật ở đây
  // chỉ ảnh hưởng tới việc ghi nhật ký: không có quyết định phân quyền nào dựa trên IP.
  trustProxy: process.env.TRUST_PROXY === 'true' || process.env.VERCEL === '1',
});

