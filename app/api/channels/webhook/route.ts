import { timingSafeEqual } from 'crypto';
import {
  buildChannelSessionId,
  checkWhatsAppComplianceWindow,
  isReplayTimestampValid,
  parseMetaInboundWebhookEvents,
  parseWhatsAppCloudEvents,
  verifyMetaWebhookSignature,
} from '../../../../src/lib/chatbot/channelEngine';
import {
  checkAndIncrementFirestoreRateLimit,
  createServerChatLog,
  fetchServerBatchRecord,
  fetchServerChatbotConfig,
  fetchServerChatbotFaqs,
  fetchServerStoreSettings,
  linkSessionVerifiedPhone,
  recordOrCheckWebhookEventIdempotency,
  upsertMarketingConsent,
} from '../../../../src/lib/chatbot/firestoreRest';
import { classifyDomainRequest } from '../../../../src/lib/chatbot/domain-guard';
import { generateLiveFallbackReply } from '../../../../src/lib/chatbot/liveFallbackEngine';
import { isValidBangladeshPhone, normalizeBangladeshPhone } from '../../../../src/lib/chatbot/orderToken';
import { hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import { validateChatbotResponse } from '../../../../src/lib/chatbot/responseValidator';
import {
  detectLanguageAndSignals,
  detectPromptInjection,
  detectSensitiveSecret,
} from '../../../../src/lib/chatbot/security';
import {
  applySlotsToOrderDraft,
  buildInitialSessionDoc,
  extractOrderSlotsFromText,
  loadSessionAndDraft,
  saveSessionAndDraft,
} from '../../../../src/lib/chatbot/sessionStore';
import {
  buildStoreFactsSnapshot,
  getSeededVerifiedMonetaryAmounts,
} from '../../../../src/lib/chatbot/storeFacts';
import { parseWhatsAppDeliveryStatuses } from '../../../../src/lib/integrations/whatsappCloud';
import { publishBusinessEventSafe } from '../../../../src/lib/notifications/engine';
import { scheduleAfterResponse } from '../../../../src/lib/server/afterResponse';

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

function timingSafeTokenMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Meta / WhatsApp Cloud Webhook verification handshake (GET).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode') || '';
  const verifyToken = url.searchParams.get('hub.verify_token') || '';
  const challenge = url.searchParams.get('hub.challenge') || '';

  const configuredTokens = [
    String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim(),
    String(process.env.META_VERIFY_TOKEN || '').trim(),
  ].filter(Boolean);
  const matched = configuredTokens.some((tok) => timingSafeTokenMatch(verifyToken, tok));

  if (mode === 'subscribe' && matched && challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  return Response.json(
    { ok: false, error: 'Webhook verification failed.' },
    { status: 403 }
  );
}

async function sendMetaOrWhatsAppReply(params: {
  channel: 'messenger' | 'instagram' | 'whatsapp';
  recipientId: string;
  text: string;
}): Promise<{ status: 'sent' | 'queued_token_missing' | 'failed'; detail: string }> {
  if (params.channel === 'whatsapp') {
    const token = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    const phoneNumberId = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    if (!token || !phoneNumberId) {
      return {
        status: 'queued_token_missing',
        detail: 'WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID not configured.',
      };
    }
    try {
      const res = await fetch(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: params.recipientId,
            type: 'text',
            text: { body: params.text.slice(0, 1500) },
          }),
          signal: AbortSignal.timeout(8000),
          cache: 'no-store',
        }
      );
      return res.ok
        ? { status: 'sent', detail: 'WhatsApp Cloud message sent.' }
        : { status: 'failed', detail: `WhatsApp Graph HTTP ${res.status}` };
    } catch (err) {
      return {
        status: 'failed',
        detail: err instanceof Error ? err.message : 'WhatsApp send failed',
      };
    }
  }

  const pageToken = String(process.env.META_PAGE_ACCESS_TOKEN || '').trim();
  if (!pageToken) {
    return {
      status: 'queued_token_missing',
      detail: 'META_PAGE_ACCESS_TOKEN not configured.',
    };
  }
  try {
    const res = await fetch(
      `https://graph.facebook.com/v20.0/me/messages?access_token=${encodeURIComponent(pageToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: params.recipientId },
          message: { text: params.text.slice(0, 1500) },
        }),
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      }
    );
    return res.ok
      ? { status: 'sent', detail: `${params.channel} Graph message sent.` }
      : { status: 'failed', detail: `Meta Graph HTTP ${res.status}` };
  } catch (err) {
    return {
      status: 'failed',
      detail: err instanceof Error ? err.message : 'Meta Graph send failed',
    };
  }
}

/**
 * Inbound Meta (Messenger / Instagram) and WhatsApp Cloud webhook handler (POST).
 */
export async function POST(request: Request) {
  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > MAX_WEBHOOK_BODY_BYTES) {
    return Response.json(
      { ok: false, error: 'Webhook payload exceeds body size limit.' },
      { status: 413 }
    );
  }

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_WEBHOOK_BODY_BYTES) {
    return Response.json(
      { ok: false, error: 'Webhook payload exceeds body size limit.' },
      { status: 413 }
    );
  }

  const signatureHeader = request.headers.get('x-hub-signature-256');
  const waSecret = String(
    process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || ''
  ).trim();
  const metaSecret = String(process.env.META_APP_SECRET || '').trim();
  const candidateSecrets = Array.from(new Set([waSecret, metaSecret].filter(Boolean)));
  const anySignatureValid =
    candidateSecrets.length > 0 &&
    candidateSecrets.some((sec) =>
      verifyMetaWebhookSignature({
        rawBody,
        signatureHeader,
        appSecret: sec,
      })
    );

  if (!anySignatureValid) {
    return Response.json(
      { ok: false, error: 'Invalid or missing X-Hub-Signature-256.' },
      { status: 403 }
    );
  }

  let parsedBody: Record<string, unknown> = {};
  try {
    const parsedUnknown = JSON.parse(rawBody || '{}');
    if (!parsedUnknown || typeof parsedUnknown !== 'object' || Array.isArray(parsedUnknown)) {
      return Response.json({ ok: false, error: 'Malformed JSON body.' }, { status: 400 });
    }
    parsedBody = parsedUnknown as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: 'Malformed JSON body.' }, { status: 400 });
  }

  const objectType = String(parsedBody.object || '').toLowerCase();
  const isWhatsApp = objectType === 'whatsapp_business_account';
  const appSecret = isWhatsApp ? waSecret : metaSecret;

  const signatureValid = verifyMetaWebhookSignature({
    rawBody,
    signatureHeader,
    appSecret,
  });

  if (!signatureValid) {
    return Response.json(
      { ok: false, error: 'Invalid or missing X-Hub-Signature-256.' },
      { status: 403 }
    );
  }

  const deliveryStatuses = isWhatsApp ? parseWhatsAppDeliveryStatuses(parsedBody) : [];
  const inboundEvents = isWhatsApp
    ? parseWhatsAppCloudEvents(parsedBody)
    : parseMetaInboundWebhookEvents(parsedBody);

  if (inboundEvents.length === 0) {
    return Response.json({
      ok: true,
      processed: 0,
      deliveryStatusesCount: deliveryStatuses.length,
      deliveryStatuses,
      results: [],
    });
  }

  const [config, settings, faqs] = await Promise.all([
    fetchServerChatbotConfig('published'),
    fetchServerStoreSettings(),
    fetchServerChatbotFaqs(false),
  ]);
  const batch = await fetchServerBatchRecord(settings.activeBatchCode);
  const facts = buildStoreFactsSnapshot({ settings, batch, config });

  const results: Array<Record<string, unknown>> = [];
  const nowMs = Date.now();

  for (const ev of inboundEvents) {
    if (!isReplayTimestampValid(ev.timestampMs, nowMs, 300)) {
      await recordOrCheckWebhookEventIdempotency({
        channel: ev.channel,
        eventId: ev.eventId,
        senderId: ev.senderId,
        status: 'rejected',
      });
      results.push({
        eventId: ev.eventId,
        channel: ev.channel,
        status: 'rejected_replay',
      });
      continue;
    }

    // Only trust verified WhatsApp sender identity; never auto-link or unsubscribe arbitrary phones typed in text
    const senderNormalized = ev.channel === 'whatsapp' ? normalizeBangladeshPhone(ev.senderId) : '';
    const verifiedPhone = isValidBangladeshPhone(senderNormalized) ? senderNormalized : '';

    const idem = await recordOrCheckWebhookEventIdempotency({
      channel: ev.channel,
      eventId: ev.eventId,
      senderId: ev.senderId,
      verifiedPhone: verifiedPhone || undefined,
      status: 'processed',
    });

    if (idem.isDuplicate) {
      results.push({
        eventId: ev.eventId,
        channel: ev.channel,
        status: 'duplicate',
      });
      continue;
    }

    const sessionId = buildChannelSessionId(ev.channel, ev.senderId);
    const sessionState = await loadSessionAndDraft(sessionId);

    if (verifiedPhone) {
      await linkSessionVerifiedPhone({
        sessionId,
        phone: verifiedPhone,
        channel: ev.channel,
        externalUserId: ev.senderId,
      });

      if (/^(stop|unsubscribe|opt\s*out|বন্ধ)\b/i.test(ev.text.trim())) {
        await upsertMarketingConsent({
          phone: verifiedPhone,
          customerName: ev.displayName,
          channel: ev.channel,
          optIn: false,
          unsubscribed: true,
          source: ev.channel === 'whatsapp' ? 'whatsapp' : 'chat',
        });
      }
    }

    const langRes = detectLanguageAndSignals(
      ev.text,
      config.languageBehavior,
      'bn',
      sessionState.session?.lockedLang
    );

    if (sessionState.session?.aiPaused) {
      results.push({
        eventId: ev.eventId,
        sessionId,
        channel: ev.channel,
        status: 'paused_for_human',
        verifiedPhone: verifiedPhone || undefined,
      });
      continue;
    }

    // S0-11: Per-channel / per-sender Firestore rate limit before processing.
    const senderRateKey = `ch_sender_${ev.channel}_${hashIdentifier(`${ev.channel}:${ev.senderId}`)}`;
    const senderLimit = await checkAndIncrementFirestoreRateLimit(senderRateKey, 15, 60_000);
    if (!senderLimit.allowed) {
      results.push({
        eventId: ev.eventId,
        sessionId,
        channel: ev.channel,
        status: 'rate_limited',
        retryAfterSec: senderLimit.retryAfterSec,
      });
      continue;
    }

    // S0-11: Shared pre-generation guards (credential/PIN/OTP shield, prompt injection, domain lock).
    let preGuardBlocked = false;
    let preGuardCategory = '';
    let preGuardReply = '';

    if (detectSensitiveSecret(ev.text)) {
      preGuardBlocked = true;
      preGuardCategory = 'sensitive_secret_shield';
      preGuardReply =
        langRes.replyLang === 'bn'
          ? 'নিরাপত্তার স্বার্থে অনুগ্রহ করে কখনোই আপনার বিকাশ/নগদ পিন, OTP, কার্ড নম্বর বা পাসওয়ার্ড শেয়ার করবেন না। আমাদের সহায়তার জন্য শুধু অর্ডার নম্বর বা সাধারণ প্রশ্ন লিখুন।'
          : 'For your safety, please never share bKash/Nagad PINs, OTPs, CVV, or passwords here. Desi Ghee never asks for banking credentials.';
    } else if (detectPromptInjection(ev.text)) {
      preGuardBlocked = true;
      preGuardCategory = 'prompt_injection_blocked';
      preGuardReply =
        langRes.replyLang === 'bn'
          ? 'আমি শুধুমাত্র Desi Ghee-এর ঘি, দাম, অর্ডার ও ডেলিভারি বিষয়ে সাহায্য করতে পারি। কীভাবে সহযোগিতা করতে পারি?'
          : 'I can only help with Desi Ghee cow ghee, pricing, orders, and delivery questions. How may I assist you?';
    } else {
      const domainCheck = classifyDomainRequest(ev.text, Boolean(sessionState.draft));
      if (domainCheck.category === 'disallowed_off_topic') {
        preGuardBlocked = true;
        preGuardCategory = 'off_topic_blocked';
        preGuardReply =
          langRes.replyLang === 'bn'
            ? 'দুঃখিত, আমি কেবল Desi Ghee পাবনা বিলোনা গাওয়া ঘি, দাম, সাইজ, অর্ডার ও ডেলিভারি বিষয়ে সহায়তা করতে পারি।'
            : 'Sorry, I can only assist with Desi Ghee Pabna Bilona Cow Ghee, pricing, jar sizes, orders, and delivery.';
      }
    }

    let nextDraft = sessionState.draft;
    let fallback: ReturnType<typeof generateLiveFallbackReply>;
    let safeReply: string;

    if (preGuardBlocked) {
      fallback = {
        replyText: preGuardReply,
        intent: 'unknown',
        actions: [],
        noVerifiedInfo: false,
        factsVersion: facts.factsVersion,
        extraVerifiedAmounts: [],
      };
      safeReply = preGuardReply;
    } else {
      const extracted = extractOrderSlotsFromText(ev.text, sessionState.draft);
      const hasOrderCue =
        Boolean(sessionState.draft) ||
        Boolean(extracted.phone || extracted.address || extracted.weight || extracted.qty);
      nextDraft = hasOrderCue
        ? applySlotsToOrderDraft({
            sessionId,
            currentDraft: sessionState.draft,
            extracted,
            settings,
          }).draft
        : sessionState.draft;

      fallback = generateLiveFallbackReply({
        userMessage: ev.text,
        replyLang: langRes.replyLang,
        settings,
        batch,
        config,
        matchedFaqs: faqs,
        activeDraft: nextDraft,
        facts,
      });

      const verifiedAmounts = getSeededVerifiedMonetaryAmounts(facts);
      for (const amt of fallback.extraVerifiedAmounts || []) {
        if (Number.isFinite(amt) && amt > 0) {
          verifiedAmounts.add(Math.round(amt));
        }
      }

      const guard = validateChatbotResponse({
        replyText: fallback.replyText,
        replyLang: langRes.replyLang,
        settings,
        config,
        verifiedMonetaryAmounts: Array.from(verifiedAmounts),
        hasPreparedOrderSummary: false,
        customerPhoneInTurn: verifiedPhone || sessionState.session?.linkedPhone || undefined,
        isMixedQuestion: false,
      });
      safeReply = guard.passed
        ? fallback.replyText
        : langRes.replyLang === 'bn'
          ? config.fallbackMessageBn
          : config.fallbackMessageEn;
    }

    const sessionDoc = buildInitialSessionDoc(sessionId, sessionState.session, {
      replyLang: langRes.replyLang,
      explicitSwitchRequested: langRes.explicitSwitchRequested,
      scriptPreference: langRes.scriptPreference,
      intent: fallback.intent,
      orderDraftId: nextDraft?.draftId,
      channel: ev.channel,
      externalUserId: ev.senderId,
      linkedPhone: verifiedPhone || sessionState.session?.linkedPhone || '',
    });

    await Promise.all([
      saveSessionAndDraft({ session: sessionDoc, draft: nextDraft }),
      createServerChatLog({
        sessionId,
        channel: ev.channel,
        lang: langRes.detectedInputLang,
        userMessage: ev.text,
        assistantReply: safeReply,
        intent: fallback.intent,
        isUnanswered: Boolean(fallback.noVerifiedInfo),
        isError: false,
        handoverRequested: false,
        latencyMs: Math.max(1, Date.now() - nowMs),
        promptTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        errorCode: '',
        isTestPlayground: false,
        path: 'fallback',
        model: `channel-${ev.channel}-engine`,
        guardCategory: preGuardCategory || undefined,
        factsVersion: fallback.factsVersion,
        confidence: preGuardBlocked ? 1 : 0.9,
      }),
    ]);

    let delivery: { status: string; detail: string } = {
      status: 'skipped_outside_24h_window',
      detail: 'Outside WhatsApp 24-hour customer care window.',
    };

    const waWindow =
      ev.channel === 'whatsapp'
        ? checkWhatsAppComplianceWindow(new Date(ev.timestampMs).toISOString(), new Date(nowMs))
        : { within24hWindow: true };

    if (waWindow.within24hWindow) {
      delivery = await sendMetaOrWhatsAppReply({
        channel: ev.channel,
        recipientId: ev.senderId,
        text: safeReply,
      });
    }

    await scheduleAfterResponse(async () => {
      await publishBusinessEventSafe({
        type: 'CUSTOMER_MESSAGE_RECEIVED',
        idempotencyKey: `inbound_${ev.channel}_${ev.eventId}`,
        title: `Inbound ${ev.channel.toUpperCase()} Message`,
        summary: ev.text.slice(0, 220),
        customerName: ev.displayName || 'Customer',
        customerPhone: verifiedPhone || sessionDoc.linkedPhone || undefined,
        channel: ev.channel,
        withinWhatsapp24hWindow: ev.channel === 'whatsapp' && waWindow.within24hWindow,
        adminPath: '/admin',
      });
    });

    results.push({
      eventId: ev.eventId,
      sessionId,
      channel: ev.channel,
      intent: fallback.intent,
      guardCategory: preGuardCategory || undefined,
      replyText: safeReply,
      verifiedPhone: verifiedPhone || sessionDoc.linkedPhone || undefined,
      deliveryStatus: delivery.status,
      deliveryDetail: delivery.detail,
      status: 'processed',
    });
  }

  return Response.json(
    {
      ok: true,
      processed: results.filter((r) => r.status === 'processed').length,
      deliveryStatusesCount: deliveryStatuses.length,
      deliveryStatuses,
      results,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
