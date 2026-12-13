import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';

const CSRF_TOKEN_HEADER = 'X-CSRF-Token';
const CSRF_TOKEN_COOKIE = 'csrf-token';
const TOKEN_LENGTH = 32;

export function generateCSRFToken(): string {
  return crypto.randomBytes(TOKEN_LENGTH).toString('hex');
}

export function setCSRFTokenCookie(response: NextResponse, token: string): void {
  response.cookies.set(CSRF_TOKEN_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 60 * 60 * 24 // 24 hours
  });
}

export function getCSRFTokenFromCookie(request: NextRequest): string | null {
  return request.cookies.get(CSRF_TOKEN_COOKIE)?.value || null;
}

// A token is a 32-byte value encoded as two hex characters per byte.
export function validateCSRFToken(cookieToken: string | null, headerToken: string | null) {
  return cookieToken?.length === TOKEN_LENGTH * 2 && cookieToken === headerToken;
}

export async function validateCSRF(request: NextRequest) {
  const read = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const valid = read || validateCSRFToken(getCSRFTokenFromCookie(request), request.headers.get(CSRF_TOKEN_HEADER));
  return valid ? { valid } : { valid, error: 'Invalid or missing CSRF token' };
}

export function injectCSRFToken(response: NextResponse): { token: string; response: NextResponse } {
  const token = generateCSRFToken();
  setCSRFTokenCookie(response, token);

  // Also add token to response headers for client to read
  response.headers.set('X-CSRF-Token', token);

  return { token, response };
}