import { NextResponse } from 'next/server';
import { verifyServerAdminToken } from '../../../../src/lib/chatbot/firestoreRest';
import { AdminSdkUnavailableError } from '../../../../src/lib/firebaseAdmin';
import { isAdminAuthUnavailableReason } from '../../../../src/lib/server/adminApi';
import {
  buildAndPublishDailySummaryEvent,
  processNotificationQueue,
} from '../../../../src/lib/notifications/engine';
import { getNotificationQueueStats } from '../../../../src/lib/notifications/store';
import { getDiscordReadiness } from '../../../../src/lib/integrations/discordWebhook';
import { getTelegramReadiness } from '../../../../src/lib/integrations/telegramBot';
import { getWhatsAppCloudReadiness } from '../../../../src/lib/integrations/whatsappCloud';
import {
  readJsonObjectBody,
  timingSafeSecretHashEqual,
} from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

function finiteNumberOr(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

async function authorizeWorkerOrAdmin(request: Request): Promise<{ ok: boolean; actor: string; unavailable?: boolean }> {
  const configuredSecrets = [
    String(process.env.NOTIFICATION_WORKER_SECRET || '').trim(),
    String(process.env.CRON_SECRET || '').trim(),
  ].filter((s) => s.length >= 16);

  const headerSecret = String(request.headers.get('x-worker-secret') || '').trim();
  const authHeader = String(request.headers.get('authorization') || '').trim();
  const bearerValue = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  for (const secret of configuredSecrets) {
    if (
      (headerSecret && timingSafeSecretHashEqual(headerSecret, secret)) ||
      (bearerValue && timingSafeSecretHashEqual(bearerValue, secret))
    ) {
      return { ok: true, actor: 'scheduled_worker' };
    }
  }

  if (authHeader.startsWith('Bearer ')) {
    const admin = await verifyServerAdminToken(authHeader);
    if (admin.ok) {
      return { ok: true, actor: admin.email };
    }
    if (isAdminAuthUnavailableReason(admin.reason)) {
      return { ok: false, actor: '', unavailable: true };
    }
  }

  return { ok: false, actor: '' };
}

export async function GET(request: Request) {
  const auth = await authorizeWorkerOrAdmin(request);
  if (!auth.ok) {
    if (auth.unavailable) {
      return NextResponse.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Server database access is unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { ok: false, code: 'unauthorized', error: 'Worker secret or Admin Bearer token required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const stats = await getNotificationQueueStats();
    return NextResponse.json(
      {
        ok: true,
        actor: auth.actor,
        stats,
        readiness: {
          telegram: getTelegramReadiness(),
          discord: getDiscordReadiness(),
          whatsapp: getWhatsAppCloudReadiness(),
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (err instanceof AdminSdkUnavailableError) {
      return NextResponse.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Firestore Admin SDK unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { ok: false, error: 'Failed to inspect notification queue health.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function POST(request: Request) {
  const auth = await authorizeWorkerOrAdmin(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, code: 'unauthorized', error: 'Worker secret or Admin Bearer token required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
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
  const action = String(body.action || 'process_queue').trim().toLowerCase();

  try {
    if (action === 'daily_summary') {
      const stats = await getNotificationQueueStats();
      const result = await buildAndPublishDailySummaryEvent(
        {
          totalOrders: finiteNumberOr(body.totalOrders, 0),
          pendingOrders: finiteNumberOr(body.pendingOrders, 0),
          revenueBdt: finiteNumberOr(body.revenueBdt, 0),
          openTickets: finiteNumberOr(body.openTickets, 0),
          deadLetterNotifications: stats.deadLetter,
          force: body.force === true,
        },
        { awaitDispatch: true }
      );
      return NextResponse.json(
        { ok: result.ok, actor: auth.actor, action, result },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const rawLimit = Number(body.limit);
    const limit = Math.min(50, Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 25));
    const outcomes = await processNotificationQueue({ limit });
    const stats = await getNotificationQueueStats();

    return NextResponse.json(
      {
        ok: true,
        actor: auth.actor,
        action: 'process_queue',
        processed: outcomes.length,
        outcomes,
        stats,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (err instanceof AdminSdkUnavailableError) {
      return NextResponse.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Firestore Admin SDK unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { ok: false, error: 'Notification worker execution failed.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
