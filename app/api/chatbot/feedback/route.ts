import { getOptionalDailyCostCapUsd } from '../../../../src/lib/chatbot/build-config';
import {
  checkAndIncrementFirestoreRateLimit,
  createServerChatFeedback,
  fetchServerBatchRecord,
  fetchServerChatbotConfig,
  fetchServerStoreSettings,
  getPersistentDailyCostStatus,
} from '../../../../src/lib/chatbot/firestoreRest';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import { validateFeedbackPayload } from '../../../../src/lib/chatbot/schema';
import { getTodayBstDateKey } from '../../../../src/lib/chatbot/security';
import { buildStoreFactsSnapshot } from '../../../../src/lib/chatbot/storeFacts';
import { createGeminiClient } from '../../../../src/lib/gemini/client';
import { captureQuestionForLearningBrain } from '../../../../src/lib/server/chatbotBrainRepository';
import { AdminSdkUnavailableError } from '../../../../src/lib/firebaseAdmin';
import { scheduleAfterResponse } from '../../../../src/lib/server/afterResponse';
import { verifySameOriginAndCsrf } from '../../../../src/lib/server/requestSecurity';

const MAX_FEEDBACK_BODY_BYTES = 12 * 1024;

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return Response.json(
      { error: 'Invalid request origin header.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const ipHash = hashIdentifier(`chat_fb_ip:${extractClientIp(request)}`);
    const ipLimit = await checkAndIncrementFirestoreRateLimit(`chat_fb_min_${ipHash}`, 20, 60_000);
    if (!ipLimit.allowed) {
      return Response.json(
        { ok: false, code: 'rate_limited', error: 'Too many feedback submissions. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(Math.max(15, ipLimit.retryAfterSec)), 'Cache-Control': 'no-store' } }
      );
    }

    let rawText = '';
    try {
      rawText = await request.text();
    } catch {
      return Response.json({ error: 'Invalid request body.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    if (Buffer.byteLength(rawText, 'utf8') > MAX_FEEDBACK_BODY_BYTES) {
      return Response.json({ error: 'Feedback payload too large.' }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    }

    let raw: unknown;
    try {
      raw = JSON.parse(rawText || '{}');
    } catch {
      return Response.json({ error: 'Malformed JSON body.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }

    const parsed = validateFeedbackPayload(raw);
    if (!parsed.ok) {
      return Response.json({ error: parsed.error }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }

    const saved = await createServerChatFeedback(parsed.data);
    if (!saved.ok) {
      return Response.json(
        { ok: false, error: 'Failed to store feedback right now.' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (parsed.data.rating === 'down') {
      await scheduleAfterResponse(async () => {
        const todayKey = getTodayBstDateKey();
        const dailyCapUsd = getOptionalDailyCostCapUsd();
        const [config, settings, costLedger] = await Promise.all([
          fetchServerChatbotConfig('published'),
          fetchServerStoreSettings(),
          getPersistentDailyCostStatus(todayKey).catch(() => null),
        ]);
        const costCapReached =
          !costLedger ||
          (dailyCapUsd !== null && (costLedger.totalUsd >= dailyCapUsd || costLedger.capHit));
        const batch = await fetchServerBatchRecord(settings.activeBatchCode);
        const facts = buildStoreFactsSnapshot({ settings, batch, config });
        await captureQuestionForLearningBrain({
          userMessage: parsed.data.userMessage,
          assistantReply: parsed.data.assistantReply,
          lang: parsed.data.lang,
          intent: parsed.data.intent,
          isUnanswered: true,
          isError: false,
          feedbackRating: 'down',
          errorCode: `negative_feedback_${parsed.data.reason || 'other'}`,
          facts,
          config,
          ai: !costCapReached ? createGeminiClient() : null,
        });
      });
    }

    return Response.json(
      {
        ok: true,
        feedbackId: saved.feedbackId,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (err) {
    if (err instanceof AdminSdkUnavailableError) {
      return Response.json(
        { ok: false, code: 'service_unavailable', error: 'Service temporarily unavailable.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return Response.json(
      { ok: false, error: 'Failed to store feedback right now.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
