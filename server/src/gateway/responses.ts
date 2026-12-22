import type http from 'node:http';

/** Cùng bộ tiêu đề bảo mật với vercel.json, trừ HSTS vì cổng chạy http trên máy này. */
export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), payment=()',
};

/** Lỗi theo dạng problem+json của bản web, để giao diện đọc được như nhau. */
export function problem(res: http.ServerResponse, status: number, code: string, title: string, detail: string): void {
  if (res.headersSent) { res.destroy(); return; }
  const body = JSON.stringify({ type: `https://audit-bgs.local/problems/${code.toLowerCase().replaceAll('_', '-')}`, title, status, detail, code });
  res.writeHead(status, { 'Content-Type': 'application/problem+json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(body);
}

export function sendJson(res: http.ServerResponse, value: unknown): void {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(value));
}
