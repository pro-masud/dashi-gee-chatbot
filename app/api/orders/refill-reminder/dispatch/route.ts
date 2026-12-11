import { createHash, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import {
  dispatchDueRefillReminders,
  fetchAdminRefillReminders,
} from '../../../../../src/lib/chatbot/firestoreRest';
import { isAdminAuthUnavailableReason, verifyAdminWithAccess } from '../../../../../src/lib/server/adminApi';
import {
  readJsonObjectBody,
  verifySameOriginAndCsrf,
} from '../../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

function isValidCronSecret(request: Request): boolean {
  const expected = String(process.env.CRON_SECRET || '').trim();
  if (expected.length < 16) return false;
  const provided = String(request.headers.get('x-cron-secret') || '').trim();
  if (!provided) return false;
  const hashProvided = createHash('sha256').update(provided, 'utf8').digest();
  const hashExpected = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(hashProvided, hashExpected);
}

async function authorizeDispatchCaller(request: Request): Promise<{
  ok: boolean;
  adminIdToken?: string;
  actor: string;
  unavailable?: boolean;
}> {
  if (isValidCronSecret(request)) {
    return { ok: true, actor: 'cron' };
  }
  const authHeader = request.headers.get('authorization');
  const admin = await verifyAdminWithAccess(authHeader, { ownerOnly: true });
  if (!admin.ok) {
    return {
      ok: false,
      actor: 'unauthorized',
      unavailable: isAdminAuthUnavailableReason(admin.reason),
    };
  }
  return {
    ok: true,
    adminIdToken: authHeader ? authHeader.slice(7).trim() : '',
    actor: admin.email || 'admin',
  };
}

export async function GET(request: Request) {
  const caller = await authorizeDispatchCaller(request);
  if (!caller.ok) {
    if (caller.unavailable) {
      return NextResponse.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Server database access is unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { ok: false, error: 'Admin authorization or valid CRON_SECRET required.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const nowMs = Date.now();
  const reminders = await fetchAdminRefillReminders(caller.adminIdToken);
  const dueReminders = reminders.filter(
    (r) =>
      r.status === 'active' &&
      r.consentGranted === true &&
      Number.isFinite(Date.parse(r.nextReminderAtIso)) &&
      Date.parse(r.nextReminderAtIso) <= nowMs
  );

  return NextResponse.json(
    {
      ok: true,
      reminders,
      dueCount: dueReminders.length,
      dueIds: dueReminders.map((r) => r.id),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: Request) {
  const isCron = isValidCronSecret(request);
  if (!isCron) {
    const csrf = verifySameOriginAndCsrf(request);
    if (!csrf.ok) {
      return NextResponse.json(
        { ok: false, error: 'Invalid request origin header.' },
        { status: 403 }
      );
    }
  }

  const caller = await authorizeDispatchCaller(request);
  if (!caller.ok) {
    if (caller.unavailable) {
      return NextResponse.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Server database access is unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { ok: false, error: 'Admin authorization or valid CRON_SECRET required.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const parsedBody = await readJsonObjectBody(request, { allowEmpty: true });
  if (!parsedBody.ok) {
    return NextResponse.json(
      { ok: false, code: parsedBody.code, error: parsedBody.error },
      { status: parsedBody.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const body = parsedBody.body;
  const dryRun = body.dryRun === true;
  const reminderIds = Array.isArray(body.reminderIds)
    ? body.reminderIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
    : undefined;

  let now = new Date();
  if (typeof body.nowIso === 'string' && body.nowIso.trim()) {
    const parsed = Date.parse(body.nowIso);
    if (Number.isFinite(parsed)) {
      now = new Date(parsed);
    }
  }

  const result = await dispatchDueRefillReminders({
    now,
    dryRun,
    adminIdToken: caller.adminIdToken,
    reminderIds,
  });

  return NextResponse.json(result, {
    status: result.ok ? 200 : 207,
    headers: { 'Cache-Control': 'no-store' },
  });
}
