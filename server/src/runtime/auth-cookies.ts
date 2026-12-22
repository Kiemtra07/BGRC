/**
 * Cookie CSRF và cách đọc token truy cập Supabase từ yêu cầu.
 */
import crypto from 'node:crypto';
import { FastifyRequest } from 'fastify';
import { cookieValue } from './auth-session';

export const CSRF_COOKIE = 'audit_bgs_csrf';

export const CSRF_TOKEN_TTL_SECONDS = 8 * 60 * 60;

export function csrfCookieValue(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function csrfCookie(token: string, maxAge: number): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function supabaseAccessToken(request: FastifyRequest): string | undefined {
  const cookie = cookieValue(request, 'audit_bgs_supabase_access');
  if (cookie) return cookie;
  const authorization = request.headers.authorization;
  return authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : undefined;
}

