import { NextResponse } from 'next/server';
import {
  applyValidatedCourierStatusToOrder,
  checkAndIncrementFirestoreRateLimit,
  fetchServerOrderForPaymentValidation,
  recordPaymentGatewayEvent,
} from '../../../../src/lib/chatbot/firestoreRest';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import {
  normalizeCourierWebhookPayload,
  verifyCourierWebhookAuth,
} from '../../../../src/lib/integrations/courierApi';
import { dispatchWebhookWithRetry, notificationLogs } from '../../../../src/lib/serverState';
import { scheduleAfterResponse } from '../../../../src/lib/server/afterResponse';

export const dynamic = 'force-dynamic';

const MAX_COURIER_WEBHOOK_BYTES = 128 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function POST(request: Request) {
  const ipHash = hashIdentifier(`courier_wh_ip:${extractClientIp(request)}`);
  const ipLimit = await checkAndIncrementFirestoreRateLimit(`courier_wh_min_${ipHash}`, 60, 60_000);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Too many courier webhook requests.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(Math.max(15, ipLimit.retryAfterSec)) } }
    );
  }

  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > MAX_COURIER_WEBHOOK_BYTES) {
    return NextResponse.json(
      { ok: false, error: 'Webhook payload exceeds size limit.' },
      { status: 413, headers: NO_STORE }
    );
  }

  const rawBody = await request.text().catch(() => '');
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_COURIER_WEBHOOK_BYTES) {
    return NextResponse.json(
      { ok: false, error: 'Webhook payload exceeds size limit.' },
      { status: 413, headers: NO_STORE }
    );
  }
  const authCheck = verifyCourierWebhookAuth({
    rawBody,
    signatureHeader:
      request.headers.get('x-courier-signature') ||
      request.headers.get('x-hub-signature-256'),
    bearerOrSecretHeader:
      request.headers.get('x-courier-secret') || request.headers.get('authorization'),
  });

  if (!authCheck.ok) {
    return NextResponse.json(
      { ok: false, error: authCheck.reason || 'Unauthorized courier webhook.' },
      { status: authCheck.reason === 'courier_webhook_secret_unconfigured' ? 503 : 401, headers: NO_STORE }
    );
  }

  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rawBody || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: 'Invalid JSON object body.' }, { status: 400, headers: NO_STORE });
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Malformed JSON body.' }, { status: 400, headers: NO_STORE });
  }

  const url = new URL(request.url);
  const partnerHint = url.searchParams.get('partner') || '';
  const event = normalizeCourierWebhookPayload(partnerHint, payload);
  if (!event || !/^DG-\d{4,8}$/.test(event.orderNumber)) {
    return NextResponse.json(
      { ok: false, error: 'Valid Deshi Gee invoice/orderNumber and status are required.' },
      { status: 400, headers: NO_STORE }
    );
  }

  const provider =
    event.partner === 'pathao' || event.partner === 'redx' ? event.partner : 'steadfast';

  // S0-07: Validate server-side order & consignment match BEFORE recording or applying any status transition.
  const serverOrder = await fetchServerOrderForPaymentValidation(event.orderNumber);
  if (!serverOrder) {
    return NextResponse.json(
      {
        ok: true,
        duplicate: false,
        partner: provider,
        orderNumber: event.orderNumber,
        consignmentId: event.consignmentId,
        rawStatus: event.rawStatus,
        mappedOrderStatus: event.mappedOrderStatus,
        orderStatusUpdated: false,
        statusUpdateDetail: 'order_lookup_requires_admin_sdk_or_missing',
      },
      { status: 200, headers: NO_STORE }
    );
  }
  if (
    serverOrder.consignmentId &&
    event.consignmentId &&
    String(serverOrder.consignmentId).trim() !== String(event.consignmentId).trim()
  ) {
    return NextResponse.json(
      {
        ok: false,
        code: 'consignment_mismatch',
        error: 'Webhook consignment ID does not match the booked consignment for this order.',
      },
      { status: 409, headers: NO_STORE }
    );
  }

  const recorded = await recordPaymentGatewayEvent({
    eventId: `courier_${event.eventId}`,
    provider,
    eventType: 'courier_status',
    orderNumber: event.orderNumber,
    externalRef: event.consignmentId || event.eventId,
    rawStatus: event.rawStatus,
    verified: true,
    auditAction: 'courier_webhook_synced',
    auditSummary: `${provider.toUpperCase()} webhook: ${event.rawStatus}${event.mappedOrderStatus ? ` -> ${event.mappedOrderStatus}` : ''} (${event.trackingMessage})`,
  });

  let orderStatusUpdated = false;
  let statusUpdateDetail = 'no_status_transition_mapped';
  if (!recorded.duplicate && event.mappedOrderStatus) {
    const applied = await applyValidatedCourierStatusToOrder({
      orderNumber: event.orderNumber,
      phone: serverOrder.phone,
      nextStatus: event.mappedOrderStatus,
      courierPartner: provider,
      consignmentId: event.consignmentId || serverOrder.consignmentId || '',
      rawStatus: event.rawStatus,
    });
    orderStatusUpdated = applied.ok;
    statusUpdateDetail = applied.detail;
  }

  if (!recorded.duplicate && process.env.OWNER_WEBHOOK_URL) {
    const ownerWebhookUrl = process.env.OWNER_WEBHOOK_URL;
    await scheduleAfterResponse(async () => {
      const alert = await dispatchWebhookWithRetry(
        ownerWebhookUrl,
        `courier_webhook_${provider}`,
        {
          event: 'courier_status_update',
          partner: provider,
          orderNumber: event.orderNumber,
          consignmentId: event.consignmentId,
          rawStatus: event.rawStatus,
          mappedOrderStatus: event.mappedOrderStatus,
          orderStatusUpdated,
          trackingMessage: event.trackingMessage,
        },
        1
      );
      notificationLogs.unshift(alert);
      if (notificationLogs.length > 50) notificationLogs.pop();
    });
  }

  return NextResponse.json(
    {
      ok: true,
      duplicate: Boolean(recorded.duplicate),
      partner: provider,
      orderNumber: event.orderNumber,
      consignmentId: event.consignmentId,
      rawStatus: event.rawStatus,
      mappedOrderStatus: event.mappedOrderStatus,
      orderStatusUpdated,
      statusUpdateDetail,
    },
    { status: 200, headers: NO_STORE }
  );
}
