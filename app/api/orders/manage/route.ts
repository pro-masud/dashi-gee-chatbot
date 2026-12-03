import { NextResponse } from 'next/server';
import type { CourierPartner } from '../../../../src/lib/storeTypes';
import {
  checkAndIncrementFirestoreRateLimit,
  fetchServerOrderAuditLogs,
  manageServerOrder,
} from '../../../../src/lib/chatbot/firestoreRest';
import {
  consumeSignedOrderManageToken,
  normalizeBangladeshPhone,
  verifySignedOrderManageToken,
} from '../../../../src/lib/chatbot/orderToken';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import { publishBusinessEventSafe } from '../../../../src/lib/notifications/engine';
import { requireAdmin } from '../../../../src/lib/server/adminApi';
import { scheduleAfterResponse } from '../../../../src/lib/server/afterResponse';
import { verifySameOriginAndCsrf } from '../../../../src/lib/server/requestSecurity';

const MAX_MANAGE_BODY_BYTES = 16 * 1024;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action') || 'audit_logs';
  const orderNumber = String(searchParams.get('orderNumber') || '').trim().toUpperCase();

  if (action === 'audit_logs') {
    const auth = await requireAdmin(request, { permission: 'orders.view' });
    if ('response' in auth) return auth.response;
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.slice(7).trim();
    const logs = await fetchServerOrderAuditLogs(orderNumber, idToken);
    return NextResponse.json({ ok: true, logs });
  }

  return NextResponse.json({ ok: false, error: 'Unsupported action.' }, { status: 400 });
}

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return NextResponse.json({ ok: false, error: 'Invalid request origin header.' }, { status: 403 });
  }

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_MANAGE_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'Payload too large.' }, { status: 413 });
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rawBody || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: 'Invalid JSON object body.' }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Malformed JSON body.' }, { status: 400 });
  }

  const actionToken = String(body.actionToken || '').trim();
  const sessionId = String(body.sessionId || '').trim();

  // Item 5: Signed single-use HMAC action token path for chat Confirm-button cancel / address-edit.
  if (actionToken) {
    if (!sessionId) {
      return NextResponse.json(
        { ok: false, eligible: false, code: 'session_required', error: 'Session ID is required for confirmed chat actions.' },
        { status: 400 }
      );
    }

    const verified = verifySignedOrderManageToken({
      token: actionToken,
      sessionId,
    });
    if (!verified.ok) {
      const status =
        verified.reason === 'token_already_used'
          ? 409
          : verified.reason === 'session_mismatch'
            ? 403
            : verified.reason === 'order_secret_missing'
              ? 503
              : 400;
      return NextResponse.json(
        {
          ok: false,
          eligible: false,
          code: verified.reason,
          error:
            verified.reason === 'token_already_used'
              ? 'This confirmation token has already been used.'
              : verified.reason === 'expired_token'
                ? 'This confirmation card has expired. Please request a fresh proposal.'
                : verified.reason === 'session_mismatch'
                  ? 'Confirmation token does not match this chat session.'
                  : 'Invalid or tampered order confirmation token.',
        },
        { status }
      );
    }

    const p = verified.payload;
    const result = await manageServerOrder({
      action: p.action,
      orderNumber: p.orderNumber,
      phone: p.phone,
      district: p.district,
      area: p.area,
      address: p.address,
      reason: p.reason,
    });

    if (result.ok) {
      consumeSignedOrderManageToken(p);
      await scheduleAfterResponse(async () => {
        await publishBusinessEventSafe({
          type: p.action === 'cancel' ? 'ORDER_CANCELLED' : 'ORDER_UPDATED',
          idempotencyKey: `order_${p.action}_${p.orderNumber}_${p.tokenId}`,
          title:
            p.action === 'cancel'
              ? `Order Cancelled — ${p.orderNumber}`
              : `Order Address Updated — ${p.orderNumber}`,
          summary:
            p.action === 'cancel'
              ? `Customer confirmed cancellation via chat (${p.reason || 'no reason given'}).`
              : `Customer updated delivery address to ${[p.area, p.district].filter(Boolean).join(', ')}.`,
          orderNumber: p.orderNumber,
          customerPhone: p.phone,
          district: p.district,
          area: p.area,
          orderStatus: p.action === 'cancel' ? 'cancelled' : 'updated',
          adminPath: '/admin',
        });
      });
    }

    const statusCode = result.ok
      ? 200
      : result.code === 'post_dispatch_locked'
        ? 409
        : result.code === 'order_not_found'
          ? 404
          : 400;

    return NextResponse.json({ ...result, confirmedViaToken: true }, { status: statusCode });
  }

  const action = String(body.action || '').trim();
  const orderNumber = String(body.orderNumber || '').trim().toUpperCase();
  const phone = normalizeBangladeshPhone(String(body.phone || ''));
  const district = String(body.district || '').trim();
  const area = String(body.area || '').trim();
  const address = String(body.address || '').trim();
  const reason = String(body.reason || '').trim();

  const isAdminOp =
    action === 'admin_review_approve' ||
    action === 'admin_review_reject' ||
    action === 'admin_cancel' ||
    action === 'admin_update_courier';

  if (isAdminOp) {
    const permission =
      action === 'admin_review_approve' || action === 'admin_review_reject' || action === 'admin_cancel' || action === 'admin_update_courier'
        ? 'orders.update'
        : 'orders.view';
    const auth = await requireAdmin(request, { mutation: true, permission });
    if ('response' in auth) {
      if (auth.response.status === 503) return auth.response;
      return NextResponse.json(
        { ok: false, error: 'Admin authorization required.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const authHeader = request.headers.get('authorization');
    const idToken = authHeader ? authHeader.slice(7).trim() : '';
    const result = await manageServerOrder({
      action: action as
        | 'admin_review_approve'
        | 'admin_review_reject'
        | 'admin_cancel'
        | 'admin_update_courier',
      orderNumber,
      reason,
      courierPartner: typeof body.courierPartner === 'string' ? (body.courierPartner as CourierPartner) : undefined,
      consignmentId: typeof body.consignmentId === 'string' ? body.consignmentId : undefined,
      courierTrackingUrl:
        typeof body.courierTrackingUrl === 'string' ? body.courierTrackingUrl : undefined,
      markShipped: typeof body.markShipped === 'boolean' ? body.markShipped : undefined,
      adminIdToken: idToken,
      actorEmail: auth.actor.email,
    });
    if (result.ok) {
      const isCancelOp = action === 'admin_cancel' || action === 'admin_review_reject';
      await scheduleAfterResponse(async () => {
        await publishBusinessEventSafe({
          type: isCancelOp ? 'ORDER_CANCELLED' : 'ORDER_UPDATED',
          idempotencyKey: `order_${action}_${orderNumber}_${Date.now()}`,
          title: isCancelOp
            ? `Order Cancelled by Admin — ${orderNumber}`
            : `Order Updated by Admin — ${orderNumber}`,
          summary:
            action === 'admin_update_courier'
              ? `Courier details updated (${String(body.courierPartner || 'courier')}${result.nextStatus === 'shipped' ? ', status shipped' : ''}) by ${auth.actor.email}.`
              : `Admin action "${action}" completed by ${auth.actor.email}${reason ? ` (${reason})` : ''}.`,
          orderNumber,
          orderStatus: isCancelOp ? 'cancelled' : result.nextStatus || 'updated',
          adminPath: '/admin',
        });
      });
    }
    const adminStatus = result.ok
      ? 200
      : result.code === 'order_not_found'
        ? 404
        : 400;
    return NextResponse.json(result, {
      status: adminStatus,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  if (action !== 'check' && action !== 'cancel' && action !== 'edit_address') {
    return NextResponse.json(
      { ok: false, eligible: false, error: 'Unsupported manage order action.' },
      { status: 400 }
    );
  }

  // Throttle unauthenticated customer check/cancel/edit attempts to prevent (orderNumber, phone) enumeration
  const ipHash = hashIdentifier(`manage_ip:${extractClientIp(request)}`);
  const targetHash = hashIdentifier(`manage_target:${extractClientIp(request)}:${orderNumber}`);
  const [ipBucket, targetBucket] = await Promise.all([
    checkAndIncrementFirestoreRateLimit(`ord_mng_ip_${ipHash}`, 30, 60_000),
    checkAndIncrementFirestoreRateLimit(`ord_mng_tgt_${targetHash}`, 12, 60_000),
  ]);
  if (!ipBucket.allowed || !targetBucket.allowed) {
    return NextResponse.json(
      {
        ok: false,
        eligible: false,
        code: 'rate_limited',
        error: 'Too many order management requests. Please wait a moment and try again.',
      },
      { status: 429 }
    );
  }

  const result = await manageServerOrder({
    action,
    orderNumber,
    phone,
    district,
    area,
    address,
    reason,
  });

  const statusCode = result.ok
    ? 200
    : result.code === 'post_dispatch_locked' || result.code === 'cancel_failed'
      ? 409
      : result.code === 'order_not_found'
        ? 404
        : 400;

  if (result.ok && (action === 'cancel' || action === 'edit_address')) {
    await scheduleAfterResponse(async () => {
      await publishBusinessEventSafe({
        type: action === 'cancel' ? 'ORDER_CANCELLED' : 'ORDER_UPDATED',
        idempotencyKey: `order_${action}_${orderNumber}_${Date.now()}`,
        title:
          action === 'cancel'
            ? `Order Cancelled — ${orderNumber}`
            : `Order Updated — ${orderNumber}`,
        summary:
          action === 'cancel'
            ? `Order ${orderNumber} was cancelled (${reason || 'customer request'}).`
            : `Delivery address updated for ${orderNumber} (${[area, district].filter(Boolean).join(', ')}).`,
        orderNumber,
        customerPhone: phone,
        district: district || undefined,
        area: area || undefined,
        orderStatus: action === 'cancel' ? 'cancelled' : 'updated',
        adminPath: '/admin',
      });
    });
  }

  return NextResponse.json(result, { status: statusCode });
}
