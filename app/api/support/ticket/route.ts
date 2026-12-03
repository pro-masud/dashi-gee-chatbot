import { NextResponse } from 'next/server';
import {
  checkAndIncrementFirestoreRateLimit,
  createServerSupportRequest,
  fetchServerChatbotConfig,
  fetchServerOrderTracking,
} from '../../../../src/lib/chatbot/firestoreRest';
import { normalizeBangladeshPhone } from '../../../../src/lib/chatbot/orderToken';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import {
  extractVerifiedSessionIdFromRequest,
  isHighEntropySessionId,
} from '../../../../src/lib/chatbot/sessionAuth';
import { computeSupportSlaTarget } from '../../../../src/lib/chatbot/supportEngine';
import type { SupportCategory, SupportPriority } from '../../../../src/lib/chatbot/types';
import { AdminSdkUnavailableError } from '../../../../src/lib/firebaseAdmin';
import { publishBusinessEventSafe } from '../../../../src/lib/notifications/engine';
import { scheduleAfterResponse } from '../../../../src/lib/server/afterResponse';
import { verifySameOriginAndCsrf } from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

const MAX_SUPPORT_TICKET_BODY_BYTES = 32 * 1024;

const VALID_CATEGORIES: readonly SupportCategory[] = [
  'damaged_jar',
  'payment_dispute',
  'late_delivery',
  'refund_return',
  'bulk_order',
  'general',
];

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return NextResponse.json({ ok: false, error: 'Invalid request origin header.' }, { status: 403 });
  }

  const ipHash = hashIdentifier(`support_tkt_ip:${extractClientIp(request)}`);
  const ipLimit = await checkAndIncrementFirestoreRateLimit(`sup_tkt_min_${ipHash}`, 8, 60_000);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Too many support requests. Please wait before submitting again.' },
      { status: 429, headers: { 'Retry-After': String(Math.max(15, ipLimit.retryAfterSec)) } }
    );
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_SUPPORT_TICKET_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'Support ticket payload too large.' }, { status: 413 });
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rawText || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: 'Invalid JSON object body.' }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Malformed JSON body.' }, { status: 400 });
  }

  const consentGranted = body.consentGranted === true;
  if (!consentGranted) {
    return NextResponse.json(
      {
        ok: false,
        code: 'consent_required',
        error: 'Explicit customer consent is required before creating a human support ticket.',
      },
      { status: 400 }
    );
  }

  const verifiedCookieSession = extractVerifiedSessionIdFromRequest(request);
  const requestedSession = String(body.sessionId || '').trim().slice(0, 64);
  if (verifiedCookieSession && requestedSession && requestedSession !== verifiedCookieSession) {
    return NextResponse.json({ ok: false, error: 'Session mismatch.' }, { status: 403 });
  }
  if (!verifiedCookieSession && isHighEntropySessionId(requestedSession)) {
    return NextResponse.json({ ok: false, error: 'Missing session ownership cookie.' }, { status: 403 });
  }
  const sessionId = verifiedCookieSession || requestedSession || `track_${Date.now()}`;
  const customerName = String(body.customerName || '').trim();
  const phone = normalizeBangladeshPhone(String(body.phone || ''));
  const issueSummary = String(body.issueSummary || '').trim();
  const orderNumber = String(body.orderNumber || '').trim().toUpperCase();

  if (customerName.length < 2 || issueSummary.length < 4 || !/^01[3-9][0-9]{8}$/.test(phone)) {
    return NextResponse.json(
      {
        ok: false,
        code: 'invalid_input',
        error: 'Valid customer name, 11-digit phone (01XXXXXXXXX), and issue summary are required.',
      },
      { status: 400 }
    );
  }

  const categoryRaw = String(body.category || 'general').trim() as SupportCategory;
  const category: SupportCategory = VALID_CATEGORIES.includes(categoryRaw) ? categoryRaw : 'general';
  const priorityRaw = String(body.priority || '').trim();
  const priority: SupportPriority =
    priorityRaw === 'urgent' ||
    category === 'damaged_jar' ||
    category === 'payment_dispute' ||
    category === 'late_delivery'
      ? priorityRaw === 'standard'
        ? 'standard'
        : 'urgent'
      : 'standard';

  let orderStatusSnapshot = '';
  let paymentStatusSnapshot = '';

  if (orderNumber) {
    if (!/^DG-[0-9]{4,8}$/.test(orderNumber)) {
      return NextResponse.json(
        { ok: false, code: 'invalid_order_number', error: 'Invalid order number format (expected DG-XXXXX).' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    let tracking = null;
    try {
      tracking = await fetchServerOrderTracking(orderNumber, phone);
    } catch (err) {
      if (err instanceof AdminSdkUnavailableError) {
        return NextResponse.json(
          { ok: false, code: 'service_unavailable', error: 'Order verification service temporarily unavailable.' },
          { status: 503, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return NextResponse.json(
        { ok: false, code: 'order_verification_error', error: 'Could not verify order right now.' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (!tracking) {
      return NextResponse.json(
        {
          ok: false,
          code: 'order_verification_failed',
          error: 'Could not match that Order ID with the provided mobile number.',
        },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    orderStatusSnapshot = tracking.status;
    paymentStatusSnapshot = tracking.paymentStatus;
  }

  const config = await fetchServerChatbotConfig('published');
  const sla = computeSupportSlaTarget({ config, priority });

  const evidenceIds = Array.isArray(body.evidenceIds)
    ? body.evidenceIds
        .map((id: unknown) => String(id || '').trim())
        .filter((id: string) => /^[a-zA-Z0-9_-]{4,96}$/.test(id))
        .slice(0, 6)
    : [];

  const created = await createServerSupportRequest({
    sessionId,
    customerName,
    phone,
    issueSummary,
    orderNumber: orderNumber || undefined,
    category,
    priority,
    contextSummary: typeof body.contextSummary === 'string' ? body.contextSummary : undefined,
    transcriptExcerpt: typeof body.transcriptExcerpt === 'string' ? body.transcriptExcerpt : undefined,
    consentGranted: true,
    evidenceIds,
    paymentStatusSnapshot: paymentStatusSnapshot || undefined,
    orderStatusSnapshot: orderStatusSnapshot || undefined,
    slaMinutes: sla.slaMinutes,
    slaDueAtIso: sla.slaDueAtIso,
    slaWindowLabelEn: sla.expectationEn,
    slaWindowLabelBn: sla.expectationBn,
  });

  if (!created.ok) {
    return NextResponse.json(
      { ok: false, error: created.error || 'Could not create support ticket.' },
      { status: 500 }
    );
  }

  await scheduleAfterResponse(async () => {
    await publishBusinessEventSafe({
      type: 'SUPPORT_REQUESTED',
      idempotencyKey: `support_ticket_${created.ticketNumber || created.requestId}`,
      title: `Support Ticket ${created.ticketNumber || created.requestId}`,
      summary: `[${category.replace(/_/g, ' ')}] ${issueSummary}`,
      ticketId: created.ticketNumber || created.requestId,
      orderNumber: orderNumber || undefined,
      customerName,
      customerPhone: phone,
      priority: priority === 'urgent' ? 'urgent' : 'normal',
      adminPath: '/admin',
    });
  });

  return NextResponse.json(
    {
      ok: true,
      requestId: created.requestId,
      ticketNumber: created.ticketNumber,
      priority,
      category,
      sla,
      orderStatusSnapshot,
      paymentStatusSnapshot,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
