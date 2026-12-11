import { NextResponse } from 'next/server';
import { verifyServerAdminToken } from '../chatbot/firestoreRest';
import { AdminSdkUnavailableError } from '../firebaseAdmin';
import {
  isRole,
  roleHasPermission,
  type Permission,
  type Role,
} from '../auth/permissions';
import { verifySameOriginAndCsrf } from './requestSecurity';

/**
 * Shared guard for admin-only JSON APIs.
 * Order of checks: CSRF (mutations) -> verified PostgreSQL session -> role -> permission -> handler.
 */

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export interface AdminActor {
  email: string;
  uid: string;
  name?: string;
  role: Role;
}

export function jsonOk(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json({ ok: true, ...body }, { status, headers: NO_STORE });
}

export function jsonError(error: string, status: number, code?: string): NextResponse {
  return NextResponse.json(
    { ok: false, error, ...(code ? { code } : {}) },
    { status, headers: NO_STORE }
  );
}

export function isAdminAuthUnavailableReason(reason?: string): boolean {
  return (
    reason === 'admin_sdk_unavailable' ||
    reason === 'admin_allowlist_lookup_failed' ||
    reason === 'database_not_configured'
  );
}

export async function requireAdmin(
  request: Request,
  options: { mutation?: boolean; permission?: Permission; ownerOnly?: boolean } = {}
): Promise<{ actor: AdminActor } | { response: NextResponse }> {
  if (options.mutation) {
    const csrf = verifySameOriginAndCsrf(request);
    if (!csrf.ok) {
      return { response: jsonError('Invalid request origin header.', 403, csrf.reason) };
    }
  }

  const check = (await verifyServerAdminToken(request.headers.get('authorization'))) as {
    ok: boolean;
    email: string;
    uid: string;
    name?: string;
    role?: Role;
    reason?: string;
  };

  if (isAdminAuthUnavailableReason(check.reason)) {
    return {
      response: jsonError(
        'PostgreSQL database is unavailable. Configure DATABASE_URL in Settings -> Secrets.',
        503,
        'admin_sdk_unavailable'
      ),
    };
  }

  if (!check.ok || !check.uid || !check.email) {
    return { response: jsonError('Admin authorization required.', 401) };
  }

  if (!isRole(check.role)) {
    return { response: jsonError('Your account does not have an authorized admin role.', 403, 'forbidden') };
  }
  const actor: AdminActor = {
    email: check.email,
    uid: check.uid,
    name: check.name,
    role: check.role,
  };

  if (options.ownerOnly && actor.role !== 'owner') {
    return { response: jsonError('Only the store owner can do this.', 403, 'owner_only') };
  }
  if (options.permission && !roleHasPermission(actor.role, options.permission)) {
    return {
      response: jsonError('Your role does not have permission for this action.', 403, 'forbidden'),
    };
  }
  return { actor };
}

export function handleAdminError(err: unknown): NextResponse {
  if (err instanceof AdminSdkUnavailableError) {
    return jsonError(
      'PostgreSQL database is unavailable. Configure DATABASE_URL in Settings -> Secrets.',
      503,
      err.code
    );
  }
  console.error('[admin-api] unexpected error', err instanceof Error ? err.message : err);
  return jsonError('Unexpected server error.', 500);
}

type VerifiedAdmin = Awaited<ReturnType<typeof verifyServerAdminToken>>;

/**
 * Like `verifyServerAdminToken`, but also enforces the caller's ROLE. A valid admin session for a
 * lower-privilege staff role (call agent, accountant, ...) is reported as `ok: false` with
 * `reason: 'forbidden_role'` so legacy routes that only look at `.ok` fail closed.
 */
export async function verifyAdminWithAccess(
  authHeader: string | null,
  access: { permission?: Permission; ownerOnly?: boolean } = { ownerOnly: true }
): Promise<VerifiedAdmin> {
  const check = await verifyServerAdminToken(authHeader);
  if (!check.ok) return check;
  const role = check.role;
  if (!isRole(role)) return { ...check, ok: false, reason: 'forbidden_role' };
  if (access.ownerOnly && role !== 'owner') return { ...check, ok: false, reason: 'forbidden_role' };
  if (access.permission && !roleHasPermission(role, access.permission)) {
    return { ...check, ok: false, reason: 'forbidden_role' };
  }
  return check;
}
