import { NextResponse } from 'next/server';
import {
  checkAndIncrementFirestoreRateLimit,
} from '../../../../src/lib/chatbot/firestoreRest';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import { dispatchOrderNotificationsServerSide } from '../../../../src/lib/integrations/orderNotify';
import {
  readJsonObjectBody,
  timingSafeSecretHashEqual,
  verifySameOriginIfPresent,
} from '../../../../src/lib/server/requestSecurity';
import { isAdminAuthUnavailableReason, verifyAdminWithAccess } from '../../../../src/lib/server/adminApi';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function isAuthorizedInternalNotifyCaller(request: Request): boolean {
  const internalSecret = (
    process.env.INTERNAL_NOTIFY_SECRET ||
    process.env.CRON_SECRET ||
    ''
  ).trim();
  if (internalSecret.length < 16) return false;
  const provided = (request.headers.get('x-internal-notify-secret') || '').trim();
  if (!provided) return false;
  return timingSafeSecretHashEqual(provided, internalSecret);
}

export async function POST(request: Request) {
  const originCheck = verifySameOriginIfPresent(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { ok: false, code: originCheck.reason || 'cross_origin_rejected', error: 'Invalid request origin header.' },
      { status: 403, headers: NO_STORE }
    );
  }

  // S0-05: Never allow client-supplied static header (`x-requested-with`) to trigger SMS/email/webhooks.
  // Caller must be either a verified Admin (Bearer Firebase ID token) or a server-internal caller.
  const isInternal = isAuthorizedInternalNotifyCaller(request);
  if (!isInternal) {
    const adminCheck = await verifyAdminWithAccess(request.headers.get('authorization'), { permission: 'orders.update' });
    if (!adminCheck.ok) {
      if (isAdminAuthUnavailableReason(adminCheck.reason)) {
        return NextResponse.json(
          { ok: false, code: 'admin_sdk_unavailable', error: 'Server database access is unavailable.' },
          { status: 503, headers: NO_STORE }
        );
      }
      return NextResponse.json(
        { ok: false, error: 'Unauthorized: admin or server-internal authorization required.' },
        { status: 401, headers: NO_STORE }
      );
    }
  }

  const ipHash = hashIdentifier(`orders_notify_ip:${extractClientIp(request)}`);
  const ipLimit = await checkAndIncrementFirestoreRateLimit(`orders_notify_min_${ipHash}`, 20, 60_000);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Too many notification requests.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(Math.max(15, ipLimit.retryAfterSec)),
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { ok: false, code: parsedBody.code, error: parsedBody.error },
      { status: parsedBody.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const payload = parsedBody.body;
  const orderNumber = String(payload.orderNumber || '').trim().toUpperCase();
  if (!/^DG-[0-9]{4,8}$/.test(orderNumber)) {
    return NextResponse.json(
      { ok: false, code: 'invalid_order_number', error: 'Valid orderNumber (DG-XXXXX) is required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const rawTotal = Number(payload.totalBdt);
  const totalBdt = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : 0;

  const dispatched = await dispatchOrderNotificationsServerSide({
    ...payload,
    orderNumber,
    customerName: String(payload.customerName || 'Customer').trim().slice(0, 120),
    phone: String(payload.phone || '').trim(),
    totalBdt,
    itemsSummary: String(payload.itemsSummary || 'Desi Ghee Pure Cow Ghee').trim().slice(0, 300),
    paymentMethod: String(payload.paymentMethod || 'cod'),
  });

  return NextResponse.json(dispatched, { headers: { 'Cache-Control': 'no-store' } });
}
