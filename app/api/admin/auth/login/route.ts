import { NextResponse } from 'next/server';
import {
  authenticateAdminWithPassword,
  checkLoginRateLimit,
  clearLoginRateLimit,
  isAdminAccessCodeRequired,
  normalizeEmail,
  verifyAdminAccessCode,
} from '../../../../../src/lib/auth/customAuth';
import { isDatabaseConfigured } from '../../../../../src/lib/db/postgres';
import {
  readJsonObjectBody,
  verifySameOriginAndCsrf,
} from '../../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return NextResponse.json(
      { ok: false, code: csrf.reason, error: 'Invalid request origin header.' },
      { status: 403, headers: NO_STORE }
    );
  }

  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        code: 'database_not_configured',
        error: 'PostgreSQL DATABASE_URL is not configured in Settings -> Secrets.',
      },
      { status: 503, headers: NO_STORE }
    );
  }

  const parsed = await readJsonObjectBody(request);
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, code: parsed.code, error: parsed.error },
      { status: parsed.status, headers: NO_STORE }
    );
  }

  const email = normalizeEmail(String(parsed.body.email || ''));
  const password = String(parsed.body.password || '');
  const accessCode = String(parsed.body.accessCode || '');
  const forwarded = String(request.headers.get('x-forwarded-for') || '').split(',')[0]?.trim();
  const ip = forwarded || String(request.headers.get('x-real-ip') || '').trim() || 'unknown';
  const ipKey = `login_ip:${ip}`;
  const acctKey = `login_acct:${email || 'empty'}`;

  if (!checkLoginRateLimit(ipKey, 15, 15 * 60_000) || !checkLoginRateLimit(acctKey, 5, 15 * 60_000)) {
    return NextResponse.json(
      {
        ok: false,
        code: 'rate_limited',
        error: 'Too many login attempts. Please wait 15 minutes and try again.',
      },
      { status: 429, headers: NO_STORE }
    );
  }

  if (isAdminAccessCodeRequired() && !verifyAdminAccessCode(accessCode)) {
    return NextResponse.json(
      {
        ok: false,
        code: 'invalid_access_code',
        error: 'Invalid admin access passcode.',
      },
      { status: 403, headers: NO_STORE }
    );
  }

  try {
    const res = await authenticateAdminWithPassword({ email, password });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, code: res.code, error: res.error },
        { status: res.status, headers: NO_STORE }
      );
    }
    clearLoginRateLimit(acctKey);
    return NextResponse.json(
      {
        ok: true,
        token: res.token,
        user: res.user,
        permissions: res.permissions,
      },
      { status: 200, headers: NO_STORE }
    );
  } catch (err) {
    console.error('[admin/auth/login] error:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, code: 'database_error', error: 'Database unavailable. Check your DATABASE_URL.' },
      { status: 503, headers: NO_STORE }
    );
  }
}
