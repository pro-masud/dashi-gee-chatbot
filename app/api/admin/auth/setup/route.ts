import { NextResponse } from 'next/server';
import {
  bootstrapFirstOwner,
  checkLoginRateLimit,
  isAdminSetupKeyRequired,
  verifyAdminSetupKey,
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

  const forwarded = String(request.headers.get('x-forwarded-for') || '').split(',')[0]?.trim();
  const ip = forwarded || String(request.headers.get('x-real-ip') || '').trim() || 'unknown';
  if (!checkLoginRateLimit(`setup_ip:${ip}`, 5, 15 * 60_000)) {
    return NextResponse.json(
      {
        ok: false,
        code: 'rate_limited',
        error: 'Too many setup attempts. Please wait 15 minutes and try again.',
      },
      { status: 429, headers: NO_STORE }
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

  const { name, email, password, setupKey } = parsed.body;
  // In production the first-owner bootstrap must be protected by ADMIN_SETUP_KEY; otherwise the
  // first visitor to a fresh deployment could claim the owner account.
  if (process.env.NODE_ENV === 'production' && !isAdminSetupKeyRequired()) {
    return NextResponse.json(
      {
        ok: false,
        code: 'setup_key_not_configured',
        error: 'Set ADMIN_SETUP_KEY in Settings -> Secrets before creating the first owner account.',
      },
      { status: 403, headers: NO_STORE }
    );
  }
  if (isAdminSetupKeyRequired() && !verifyAdminSetupKey(String(setupKey || ''))) {
    return NextResponse.json(
      {
        ok: false,
        code: 'invalid_setup_key',
        error: 'Invalid setup key. Check ADMIN_SETUP_KEY in Settings -> Secrets.',
      },
      { status: 403, headers: NO_STORE }
    );
  }

  try {
    const res = await bootstrapFirstOwner({
      name: String(name || ''),
      email: String(email || ''),
      password: String(password || ''),
    });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, code: res.code, error: res.error },
        { status: res.status, headers: NO_STORE }
      );
    }
    return NextResponse.json(
      {
        ok: true,
        token: res.token,
        user: res.user,
        permissions: res.permissions,
      },
      { status: 201, headers: NO_STORE }
    );
  } catch (err) {
    console.error('[admin/auth/setup] error:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, code: 'database_error', error: 'Could not complete setup. Check your DATABASE_URL connection.' },
      { status: 503, headers: NO_STORE }
    );
  }
}
