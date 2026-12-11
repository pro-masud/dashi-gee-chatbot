import { NextResponse } from 'next/server';
import {
  checkAndIncrementFirestoreRateLimit,
  createServerSupportEvidence,
  fetchAdminSupportEvidence,
} from '../../../../src/lib/chatbot/firestoreRest';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import {
  extractVerifiedSessionIdFromRequest,
  isHighEntropySessionId,
} from '../../../../src/lib/chatbot/sessionAuth';
import { validateEvidenceUpload } from '../../../../src/lib/chatbot/supportEngine';
import { isAdminAuthUnavailableReason, verifyAdminWithAccess } from '../../../../src/lib/server/adminApi';
import { verifySameOriginAndCsrf } from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

const MAX_EVIDENCE_BODY_BYTES = 750 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function GET(request: Request) {
  const adminCheck = await verifyAdminWithAccess(request.headers.get('authorization'), { permission: 'orders.view' });
  if (!adminCheck.ok) {
    if (isAdminAuthUnavailableReason(adminCheck.reason)) {
      return NextResponse.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Server database access is unavailable.' },
        { status: 503, headers: NO_STORE }
      );
    }
    return NextResponse.json({ ok: false, error: 'Admin authorization required.' }, { status: 401, headers: NO_STORE });
  }

  const { searchParams } = new URL(request.url);
  const evidenceId = String(searchParams.get('evidenceId') || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,96}$/.test(evidenceId)) {
    return NextResponse.json({ ok: false, error: 'Valid evidenceId is required.' }, { status: 400, headers: NO_STORE });
  }

  const authHeader = request.headers.get('authorization') || '';
  const idToken = authHeader.slice(7).trim();
  const evidence = await fetchAdminSupportEvidence(evidenceId, idToken);
  if (!evidence) {
    return NextResponse.json({ ok: false, error: 'Evidence record not found.' }, { status: 404, headers: NO_STORE });
  }

  return NextResponse.json(
    { ok: true, evidence },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return NextResponse.json({ ok: false, error: 'Invalid request origin header.' }, { status: 403 });
  }

  const ipHash = hashIdentifier(`support_ev_ip:${extractClientIp(request)}`);
  const ipLimit = await checkAndIncrementFirestoreRateLimit(`sup_ev_min_${ipHash}`, 12, 60_000);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Too many evidence uploads. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(Math.max(15, ipLimit.retryAfterSec)) } }
    );
  }

  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > MAX_EVIDENCE_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'Evidence payload too large.' }, { status: 413 });
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_EVIDENCE_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'Evidence payload too large.' }, { status: 413 });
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

  const verifiedCookieSession = extractVerifiedSessionIdFromRequest(request);
  const requestedSession = String(body.sessionId || '').trim().slice(0, 64);
  if (verifiedCookieSession && requestedSession && requestedSession !== verifiedCookieSession) {
    return NextResponse.json({ ok: false, error: 'Session mismatch.' }, { status: 403 });
  }
  if (!verifiedCookieSession && isHighEntropySessionId(requestedSession)) {
    return NextResponse.json({ ok: false, error: 'Missing session ownership cookie.' }, { status: 403 });
  }

  const validated = validateEvidenceUpload({
    dataUrl: typeof body.dataUrl === 'string' ? body.dataUrl : undefined,
    mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
    dataBase64: typeof body.dataBase64 === 'string' ? body.dataBase64 : undefined,
    filename: typeof body.filename === 'string' ? body.filename : undefined,
  });

  if (!validated.ok) {
    return NextResponse.json({ ok: false, error: validated.error }, { status: 400 });
  }

  const purposeRaw = String(body.purpose || 'general').trim();
  const purpose: 'damage_claim' | 'payment_dispute' | 'general' =
    purposeRaw === 'damage_claim' || purposeRaw === 'payment_dispute' ? purposeRaw : 'general';

  const saved = await createServerSupportEvidence({
    sessionId: verifiedCookieSession || requestedSession || 'track_anon',
    orderNumber: typeof body.orderNumber === 'string' ? body.orderNumber : undefined,
    mimeType: validated.mimeType,
    filename: validated.filename,
    sizeBytes: validated.sizeBytes,
    dataBase64: validated.dataBase64,
    purpose,
  });

  if (!saved.ok || !saved.evidenceId) {
    return NextResponse.json(
      { ok: false, error: saved.error || 'Could not store evidence securely.' },
      { status: saved.error === 'ADMIN_SDK_UNAVAILABLE' ? 503 : 500, headers: NO_STORE }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      evidenceId: saved.evidenceId,
      filename: validated.filename,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      purpose,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
