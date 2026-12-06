import { stripUnsafeHtml } from '../../../../src/lib/chatbot/domain-guard';
import {
  fetchServerChatSession,
  fetchServerOrderDraft,
  upsertServerChatSession,
  upsertServerOrderDraft,
  warmupChatbotReadCaches,
} from '../../../../src/lib/chatbot/firestoreRest';
import {
  deleteSessionBrainMemory,
  getSessionBrainMemory,
  seedEmptyBrainMemoryCache,
} from '../../../../src/lib/server/chatbotBrainRepository';
import {
  clearHotSessionCache,
  seedEmptyHotSessionCache,
} from '../../../../src/lib/chatbot/sessionStore';
import { getTodayBstDateKey } from '../../../../src/lib/chatbot/security';
import {
  buildSessionSetCookieHeader,
  checkSessionPollRateLimit,
  extractVerifiedSessionIdFromRequest,
  generateSecureSessionId,
  isValidSessionIdFormat,
  signSessionCookieValue,
  verifyRequestOwnsSession,
} from '../../../../src/lib/chatbot/sessionAuth';
import {
  readJsonObjectBody,
  verifySameOriginAndCsrf,
} from '../../../../src/lib/server/requestSecurity';
import { getEnabledSlotsBestEffort } from '../../../../src/lib/server/packagesRepository';
import { getFinanceSettingsBestEffort } from '../../../../src/lib/server/financeRepository';
import { AdminSdkUnavailableError } from '../../../../src/lib/firebaseAdmin';

export const dynamic = 'force-dynamic';

/**
 * POST /api/chat/session
 * Mints (or confirms) a >=128-bit random sessionId bound to a signed HttpOnly cookie
 * (plus signed sessionToken for embedded iframe contexts where third-party cookies are blocked).
 */
export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return Response.json(
      { error: 'Invalid request header.', code: csrf.reason },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const parsedBody = await readJsonObjectBody(request, { allowEmpty: true });
  if (!parsedBody.ok) {
    return Response.json(
      { error: parsedBody.error, code: parsedBody.code },
      { status: parsedBody.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const body = parsedBody.body as { forceNew?: boolean };

  const existing = extractVerifiedSessionIdFromRequest(request);
  const isFreshSession = Boolean(body.forceNew || !existing);
  const sessionId = !isFreshSession && existing ? existing : generateSecureSessionId();
  const sessionToken = signSessionCookieValue(sessionId);

  if (isFreshSession) {
    seedEmptyHotSessionCache(sessionId);
    seedEmptyBrainMemoryCache(sessionId);
  }
  // Warm shared chatbot & checkout caches asynchronously while the visitor types their first question
  void warmupChatbotReadCaches(getTodayBstDateKey());
  void getEnabledSlotsBestEffort().catch(() => {});
  void getFinanceSettingsBestEffort().catch(() => {});

  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Set-Cookie': buildSessionSetCookieHeader(sessionId, request),
  });

  return Response.json({ ok: true, sessionId, sessionToken }, { status: 200, headers });
}

/**
 * GET /api/chat/session?sessionId=...
 * Requires signed HttpOnly cookie ownership matching `sessionId`.
 * Rejects missing/mismatched cookies with a generic 403 and zero existence leak.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sessionId = stripUnsafeHtml(searchParams.get('sessionId') || '', 64);
  if (!sessionId || !isValidSessionIdFormat(sessionId)) {
    return Response.json({ error: 'Session access denied.' }, { status: 403 });
  }

  if (!verifyRequestOwnsSession(request, sessionId)) {
    return Response.json(
      { error: 'Session access denied.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const pollLimit = await checkSessionPollRateLimit({ request, sessionId });
  if (!pollLimit.allowed) {
    return Response.json(
      { error: 'Too many session refresh requests. Please slow down.' },
      {
        status: 429,
        headers: {
          'Cache-Control': 'no-store',
          'Retry-After': String(pollLimit.retryAfterSec),
        },
      }
    );
  }

  try {
    const [session, draft, memory] = await Promise.all([
      fetchServerChatSession(sessionId),
      fetchServerOrderDraft(`draft_${sessionId}`),
      getSessionBrainMemory(sessionId),
    ]);

    const activeDraft =
      draft && draft.expiresAt > Date.now() && draft.state !== 'cancelled' && draft.state !== 'expired'
        ? draft
        : null;

    return Response.json(
      {
        session,
        orderDraft: activeDraft,
        memory: memory
          ? {
              rollingSummary: memory.rollingSummary,
              factsRemembered: memory.factsRemembered,
              preferredWeight: memory.preferredWeight,
              preferredDistrict: memory.preferredDistrict,
              recentHistory: memory.recentHistory,
            }
          : null,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (err) {
    if (err instanceof AdminSdkUnavailableError) {
      return Response.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Session storage unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return Response.json(
      { ok: false, error: 'Failed to load chat session.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

/**
 * DELETE /api/chat/session?sessionId=...
 * Requires storefront header AND signed HttpOnly cookie ownership matching `sessionId`.
 */
export async function DELETE(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return Response.json(
      { error: 'Invalid request header.', code: csrf.reason },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const { searchParams } = new URL(request.url);
  const sessionId = stripUnsafeHtml(searchParams.get('sessionId') || '', 64);
  if (!sessionId || !isValidSessionIdFormat(sessionId)) {
    return Response.json(
      { error: 'Session access denied.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!verifyRequestOwnsSession(request, sessionId)) {
    return Response.json(
      { error: 'Session access denied.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    clearHotSessionCache(sessionId);
    await Promise.all([
      upsertServerChatSession({
        sessionId,
        language: 'en',
        lockedLang: '',
        scriptPreference: 'en',
        consent: true,
        currentIntent: 'greeting',
        orderDraftId: '',
        turnCount: 0,
      }),
      upsertServerOrderDraft({
        draftId: `draft_${sessionId}`,
        sessionId,
        state: 'cancelled',
        priceQuoteVersion: 1,
        expiresAt: Date.now(),
      }),
      deleteSessionBrainMemory(sessionId),
    ]);

    return Response.json(
      { ok: true, sessionId },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (err instanceof AdminSdkUnavailableError) {
      return Response.json(
        { ok: false, code: 'service_unavailable', error: 'Service temporarily unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return Response.json(
      { ok: false, error: 'Failed to reset session.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
