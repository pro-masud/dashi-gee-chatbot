import { type Content } from '@google/genai';
import {
  CHATBOT_BUILD_CONFIG,
  getConfiguredMaxOutputTokens,
  getOptionalDailyCostCapUsd,
} from '../../../src/lib/chatbot/build-config';
import {
  classifyDomainRequest,
  convertBanglaDigitsToEnglish,
  stripUnsafeHtml,
} from '../../../src/lib/chatbot/domain-guard';
import {
  createServerChatLog,
  fetchPublishedKnowledgeChunks,
  fetchServerBatchRecord,
  fetchServerChatbotConfig,
  fetchServerChatbotFaqs,
  fetchServerChatbotKbDocs,
  fetchServerStoreSettings,
  getPersistentDailyCostStatus,
  recordPersistentDailyCost,
} from '../../../src/lib/chatbot/firestoreRest';
import { runHybridKnowledgeSearch } from '../../../src/lib/chatbot/hybridRag';
import {
  buildContextualSuggestedReplies,
  buildProductComparisonCards,
  classifyTurnIntent,
} from '../../../src/lib/chatbot/intentRouter';
import { generateLiveFallbackReply } from '../../../src/lib/chatbot/liveFallbackEngine';
import { tryCreateSignedTtsToken } from '../../../src/lib/chatbot/orderToken';
import { checkCompositeChatRateLimit } from '../../../src/lib/chatbot/rateLimit';
import {
  buildSessionSetCookieHeader,
  extractVerifiedSessionIdFromRequest,
  generateSecureSessionId,
  isHighEntropySessionId,
} from '../../../src/lib/chatbot/sessionAuth';
import { scheduleAfterResponse } from '../../../src/lib/server/afterResponse';
import { isAdminAuthUnavailableReason, verifyAdminWithAccess } from '../../../src/lib/server/adminApi';
import { verifySameOriginAndCsrf } from '../../../src/lib/server/requestSecurity';
import { buildStructuredChatTurnContract } from '../../../src/lib/chatbot/responseContract';
import { validateChatbotResponse } from '../../../src/lib/chatbot/responseValidator';
import { validateChatRequestPayload } from '../../../src/lib/chatbot/schema';
import {
  detectLanguageAndSignals,
  detectPromptInjection,
  detectSensitiveSecret,
  getTodayBstDateKey,
} from '../../../src/lib/chatbot/security';
import {
  applySlotsToOrderDraft,
  buildDraftPromptSummary,
  buildInitialSessionDoc,
  extractOrderSlotsFromText,
  isTypedConfirmationOnly,
  loadSessionAndDraft,
  saveSessionAndDraft,
  setHotSessionCache,
} from '../../../src/lib/chatbot/sessionStore';
import {
  buildStoreFactsSnapshot,
  getSeededVerifiedMonetaryAmounts,
  type StoreFactsSnapshot,
} from '../../../src/lib/chatbot/storeFacts';
import { extractSafeStreamDelta } from '../../../src/lib/chatbot/streamGuard';
import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatActionItem,
  type ChatDiagnosticsMeta,
  type ChatbotExecutionPath,
  type KnowledgeSourceRef,
  type OrderDraftDoc,
  type OrderManageProposalCard,
  type OrderSummaryCard,
  type ProductCardItem,
  type TrackingCardData,
} from '../../../src/lib/chatbot/types';
import { DEFAULT_ACTIVE_BATCH, DEFAULT_STORE_SETTINGS } from '../../../src/lib/storeTypes';
import {
  buildGeminiGenerateConfig,
  classifyGeminiError,
  createGeminiClient,
  estimateGeminiCostUsd,
  getPrimaryModelCooldownReason,
  isGeminiApiKeyConfigured,
  normalizeFailoverTag,
  normalizeGeminiContents,
  recordPrimaryModelFailure,
  recordPrimaryModelSuccess,
  resolveConfiguredChatModels,
  validateGeminiModelCapability,
} from '../../../src/lib/gemini/client';
import { buildSystemPrompt } from '../../../src/lib/gemini/system-instructions';
import {
  buildMemoryBrainPromptContext,
  rewriteQueryWithBrainContext,
  shouldCaptureForLearningBrain,
} from '../../../src/lib/chatbot/brain';
import {
  captureQuestionForLearningBrain,
  getApprovedBrainFaqsFromMemory,
  getSessionBrainMemory,
  recordConversationTurnInBrain,
} from '../../../src/lib/server/chatbotBrainRepository';
import {
  CHATBOT_FUNCTION_DECLARATIONS,
  type ToolRuntimeContext,
  executeChatbotTool,
} from '../../../src/lib/gemini/tools';

const SAFETY_BLOCK_FINISH_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
]);

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function buildContactActions(
  settings: { supportPhone?: string; whatsappNumber?: string },
  replyLang: 'bn' | 'en'
): ChatActionItem[] {
  const actions: ChatActionItem[] = [];
  const phone = String(settings.supportPhone || '').trim();
  const wa = String(settings.whatsappNumber || '').trim();
  const phoneDigits = phone.replace(/[^0-9]/g, '');
  const waDigits = wa.replace(/[^0-9]/g, '');

  if (phone && !phone.toLowerCase().includes('configurable') && phoneDigits.length >= 10) {
    const normalizedPhone = phoneDigits.startsWith('01') ? `88${phoneDigits}` : phoneDigits;
    actions.push({
      type: 'call',
      labelEn: 'Call Support',
      labelBn: 'ফোন করুন',
      value: phone,
      href: `tel:+${normalizedPhone}`,
    });
  }
  if (wa && !wa.toLowerCase().includes('configurable') && waDigits.length >= 10) {
    const normalizedWa = waDigits.startsWith('01') ? `88${waDigits}` : waDigits;
    const msg = encodeURIComponent(
      replyLang === 'bn'
        ? 'আসসালামু আলাইকুম, দেশী ঘি সম্পর্কে সহায়তা চাই।'
        : 'Hello, I would like assistance with Desi Ghee.'
    );
    actions.push({
      type: 'whatsapp',
      labelEn: 'Chat on WhatsApp',
      labelBn: 'WhatsApp-এ যোগাযোগ',
      value: wa,
      href: `https://wa.me/${normalizedWa}?text=${msg}`,
    });
  }
  return actions;
}

function detectUnansweredHeuristic(reply: string, fallbackBn: string, fallbackEn: string): boolean {
  const r = reply.toLowerCase();
  return (
    r.includes(fallbackBn.toLowerCase().slice(0, 22)) ||
    r.includes(fallbackEn.toLowerCase().slice(0, 26)) ||
    r.includes('এই তথ্যটা আমার কাছে নেই') ||
    r.includes('তথ্য এই মুহূর্তে আমার কাছে নেই') ||
    r.includes("don't have verified information") ||
    r.includes('do not have verified information')
  );
}

async function generateWithTimeout<T>(promise: Promise<T> | T, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Gemini request timeout exceeded'));
    }, timeoutMs);
    Promise.resolve(promise)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function jsonWithCookie(
  body: Record<string, unknown>,
  status: number,
  setCookieHeaders?: string | (string | undefined)[]
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (Array.isArray(setCookieHeaders)) {
    for (const h of setCookieHeaders) {
      if (h) headers.append('Set-Cookie', h);
    }
  } else if (setCookieHeaders) {
    headers.append('Set-Cookie', setCookieHeaders);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

interface NdjsonReplyPayload {
  text: string;
  actions?: ChatActionItem[];
  orderSummary?: OrderSummaryCard;
  orderManageProposal?: OrderManageProposalCard;
  productCards?: ProductCardItem[];
  trackingCard?: TrackingCardData;
  suggestedReplies?: string[];
  sources?: KnowledgeSourceRef[];
  diagnostics?: ChatDiagnosticsMeta;
  logId?: string;
  ttsToken?: string;
  lockedLang?: 'bn' | 'en' | '';
  intent?: string;
  path?: ChatbotExecutionPath;
  model?: string;
  isError?: boolean;
  errorCode?: string;
  factsVersion?: string;
}

function encodeMetaEvent(payload: NdjsonReplyPayload): string {
  const contract = buildStructuredChatTurnContract({
    replyText: payload.text,
    intent: payload.intent,
    confidence: payload.diagnostics?.confidence,
    sources: payload.sources,
    suggestedReplies: payload.suggestedReplies,
    productCards: payload.productCards,
    orderSummary: payload.orderSummary,
    orderManageProposal: payload.orderManageProposal,
    trackingCard: payload.trackingCard,
    actions: payload.actions,
  });
  return `${JSON.stringify({
    type: 'meta',
    actions: payload.actions || [],
    orderSummary: payload.orderSummary || null,
    orderManageProposal: payload.orderManageProposal || null,
    productCards: payload.productCards || [],
    trackingCard: payload.trackingCard || null,
    suggestedReplies: payload.suggestedReplies || [],
    sources: payload.sources || [],
    diagnostics: payload.diagnostics || null,
    logId: payload.logId || '',
    ttsToken: payload.ttsToken || '',
    lockedLang: payload.lockedLang || '',
    intent: payload.intent || 'general',
    path: payload.path || 'fallback',
    model: payload.model || '',
    isError: Boolean(payload.isError),
    errorCode: payload.errorCode || '',
    factsVersion: payload.factsVersion || '',
    contract,
  })}\n`;
}

function ndjsonReply(
  payload: NdjsonReplyPayload,
  setCookieHeaders?: string | (string | undefined)[]
): Response {
  const encoder = new TextEncoder();
  const words = payload.text.split(/(\s+)/);
  const stream = new ReadableStream({
    async start(controller) {
      let buffer = '';
      for (let i = 0; i < words.length; i++) {
        buffer += words[i];
        if (buffer.length >= 18 || i === words.length - 1) {
          controller.enqueue(
            encoder.encode(`${JSON.stringify({ type: 'delta', text: buffer })}\n`)
          );
          buffer = '';
        }
      }
      controller.enqueue(encoder.encode(encodeMetaEvent(payload)));
      controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'done' })}\n`));
      controller.close();
    },
  });

  const headers = new Headers({
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (Array.isArray(setCookieHeaders)) {
    for (const h of setCookieHeaders) {
      if (h) headers.append('Set-Cookie', h);
    }
  } else if (setCookieHeaders) {
    headers.append('Set-Cookie', setCookieHeaders);
  }

  return new Response(stream, { status: 200, headers });
}

function extractCustomerPhonesFromConversation(
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>,
  extraPhones: ReadonlyArray<string | undefined | null>
): string[] {
  const found = new Set<string>();
  const addFromText = (raw: string) => {
    const ascii = convertBanglaDigitsToEnglish(raw || '');
    for (const m of ascii.matchAll(/(?:\+?88)?(01[3-9]\d{8})/g)) {
      if (m[1]) found.add(m[1]);
    }
  };
  for (const m of messages) {
    if (m.role === 'user') {
      addFromText(m.text);
    }
  }
  for (const p of extraPhones) {
    if (p) addFromText(p);
  }
  return Array.from(found);
}

export async function POST(request: Request) {
  try {
    return await handleChatPost(request);
  } catch (fatalErr) {
    console.error(
      '[api/chat] Unhandled error in POST handler:',
      fatalErr instanceof Error ? fatalErr.message : String(fatalErr)
    );
    return Response.json(
      {
        error:
          'সাময়িক কারিগরি সমস্যার কারণে উত্তর দেওয়া যায়নি। অনুগ্রহ করে কয়েক সেকেন্ড পর আবার চেষ্টা করুন।',
        code: 'chat_internal_error',
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

async function handleChatPost(request: Request) {
  const startedAt = Date.now();
  const requestDeadlineAt = startedAt + CHATBOT_BUILD_CONFIG.REQUEST_DEADLINE_MS;

  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return Response.json(
      { error: 'Invalid request origin header.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // 1. Enforce max body size (16 KB)
  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  if (Buffer.byteLength(rawBody, 'utf8') > CHATBOT_BUILD_CONFIG.MAX_BODY_BYTES) {
    return Response.json(
      { error: 'Request payload exceeds body size limit.' },
      { status: 413 }
    );
  }

  let rawJson: unknown = {};
  try {
    rawJson = JSON.parse(rawBody || '{}');
  } catch {
    return Response.json({ error: 'Malformed JSON body.' }, { status: 400 });
  }

  const parsedReq = validateChatRequestPayload(rawJson);
  if (!parsedReq.ok) {
    return Response.json({ error: parsedReq.error }, { status: 400 });
  }
  const reqData = parsedReq.data;

  const mode = reqData.mode;
  const uiLang = reqData.uiLang;
  const channel = reqData.channel;
  const verifiedCookieSession = extractVerifiedSessionIdFromRequest(request);
  const requestedSessionId = stripUnsafeHtml(reqData.sessionId || '', 64);

  if (
    verifiedCookieSession &&
    requestedSessionId &&
    requestedSessionId !== verifiedCookieSession
  ) {
    return Response.json(
      {
        error: 'Session ownership mismatch. Please refresh your chat session.',
        code: 'session_mismatch',
      },
      { status: 403 }
    );
  }
  if (!verifiedCookieSession && isHighEntropySessionId(requestedSessionId)) {
    return Response.json(
      {
        error: 'Missing session ownership cookie for existing session.',
        code: 'session_cookie_missing',
      },
      { status: 403 }
    );
  }

  let sessionId = verifiedCookieSession || requestedSessionId;
  if (!sessionId || sessionId === 'sess_anon') {
    sessionId = generateSecureSessionId();
  } else if (
    !verifiedCookieSession &&
    process.env.NODE_ENV === 'production'
  ) {
    // In production, never trust an unverified caller-supplied sessionId without a cookie.
    sessionId = generateSecureSessionId();
  }
  const sessionCookieHeader = buildSessionSetCookieHeader(sessionId, request);

  if (reqData.messages.length > CHATBOT_BUILD_CONFIG.MAX_CLIENT_MESSAGES_WINDOW) {
    const limitMsg =
      uiLang === 'bn'
        ? 'এই কথোপকথনে অনেকগুলো বার্তা জমা হয়েছে। অনুগ্রহ করে রিসেট করে নতুন সেশন শুরু করুন।'
        : 'This conversation payload has too many messages. Please reset to start a fresh thread.';
    return Response.json({ error: limitMsg }, { status: 400 });
  }

  const rawLastUser =
    [...reqData.messages].reverse().find((m) => m.role === 'user')?.text || '';
  const strippedLastRaw = stripUnsafeHtml(String(rawLastUser), 1400);
  if (!strippedLastRaw) {
    return Response.json({ error: 'Message text is required.' }, { status: 400 });
  }
  if (strippedLastRaw.length > CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS) {
    const tooLong =
      uiLang === 'bn'
        ? `অনুগ্রহ করে বার্তাটি ${CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS} অক্ষরের মধ্যে রাখুন।`
        : `Please keep your message within ${CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS} characters.`;
    return Response.json({ error: tooLong }, { status: 400 });
  }

  // Only keep the last MAX_CONTEXT_MESSAGES turns
  const messages = reqData.messages
    .slice(-CHATBOT_BUILD_CONFIG.MAX_CONTEXT_MESSAGES)
    .map((m) => ({
      role: m.role,
      text: stripUnsafeHtml(String(m.text || ''), CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS),
    }))
    .filter((m) => m.text.length > 0);

  const lastUserMessage =
    [...messages].reverse().find((m) => m.role === 'user')?.text || '';

  // Verify admin authorization if requesting Draft Playground mode
  const authHeader = request.headers.get('authorization');
  let adminToken = '';
  let isTestPlayground = false;
  if (mode === 'draft') {
    const adminCheck = await verifyAdminWithAccess(authHeader, { ownerOnly: true });
    if (!adminCheck.ok) {
      const status = isAdminAuthUnavailableReason(adminCheck.reason) ? 503 : 401;
      return Response.json(
        {
          error:
            status === 503
              ? 'Admin verification service temporarily unavailable.'
              : 'Admin authentication required for Draft Playground.',
        },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    adminToken = (authHeader || '').slice(7).trim();
    isTestPlayground = true;
  }

  const bstDate = getTodayBstDateKey();
  const includeDraftKnowledge = mode === 'draft';
  const isTestMode =
    process.env.NODE_ENV === 'test' || process.env.DESHI_GEE_TEST_MODE === '1';

  // Fetch config, settings, session, brain memory, cost ledger, and published KB/FAQs/chunks in ONE parallel batch (with per-call fault isolation so transient DB blips never crash chat)
  const safePreload = <T,>(label: string, promise: Promise<T>, fallbackValue: T): Promise<T> =>
    promise.catch((err) => {
      console.warn(
        `[api/chat] Preload fallback for ${label}:`,
        err instanceof Error ? err.message : String(err)
      );
      return fallbackValue;
    });

  const [
    config,
    settings,
    sessionState,
    brainMemory,
    costLedger,
    preloadedFaqs,
    preloadedKbDocs,
    preloadedChunks,
  ] = await Promise.all([
    safePreload('config', fetchServerChatbotConfig(mode, adminToken), DEFAULT_CHATBOT_CONFIG),
    safePreload('settings', fetchServerStoreSettings(), DEFAULT_STORE_SETTINGS),
    safePreload('session', loadSessionAndDraft(sessionId), { session: null, draft: null }),
    safePreload('brainMemory', getSessionBrainMemory(sessionId), null),
    safePreload('costLedger', getPersistentDailyCostStatus(bstDate), {
      dateKey: bstDate,
      totalUsd: 0,
      requestCount: 0,
      promptTokens: 0,
      outputTokens: 0,
      capHit: false,
      source: 'fallback_memory' as const,
    }),
    safePreload('faqs', fetchServerChatbotFaqs(includeDraftKnowledge, adminToken), []),
    safePreload('kbDocs', fetchServerChatbotKbDocs(includeDraftKnowledge, adminToken), []),
    safePreload('chunks', fetchPublishedKnowledgeChunks(includeDraftKnowledge, adminToken), []),
  ]);

  if (mode === 'published' && (!config.enabled || config.maintenanceMode)) {
    const msg = uiLang === 'bn' ? config.maintenanceMessageBn : config.maintenanceMessageEn;
    const maintenanceCode = !config.enabled ? 'chatbot_disabled' : 'maintenance_mode';
    return ndjsonReply(
      {
        text: msg,
        actions: buildContactActions(settings, uiLang),
        intent: 'maintenance',
        path: 'fallback',
        model: 'maintenance-guard',
        errorCode: maintenanceCode,
      },
      sessionCookieHeader
    );
  }

  // 2. CGNAT-safe composite rate limits (0ms in-memory check + async Firestore sync in live runtime)
  const dailyCap = Math.min(
    CHATBOT_BUILD_CONFIG.DAILY_MESSAGE_CAP,
    Number(config.dailyRequestLimit || CHATBOT_BUILD_CONFIG.DAILY_MESSAGE_CAP)
  );

  const rateCheck = await checkCompositeChatRateLimit({
    request,
    sessionId,
    dailyGlobalCap: dailyCap,
  });

  if (!rateCheck.allowed) {
    const rateMsg =
      uiLang === 'bn'
        ? 'এই মুহূর্তে অনেক অনুরোধ পাঠানো হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন অথবা সরাসরি ফোন ও WhatsApp-এ যোগাযোগ করুন।'
        : 'Too many messages right now. Please wait a moment and try again or reach our team via Phone or WhatsApp below.';
    return jsonWithCookie(
      {
        error: rateMsg,
        code: rateCheck.reason || 'rate_limit',
        retryAfterSec: rateCheck.retryAfterSec,
        actions: buildContactActions(settings, uiLang),
      },
      429,
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  const langResolution = detectLanguageAndSignals(
    lastUserMessage,
    config.languageBehavior,
    uiLang,
    sessionState.session?.lockedLang
  );
  const {
    detectedInputLang,
    replyLang,
    explicitSwitchRequested,
    scriptPreference,
  } = langResolution;

  if (mode === 'published' && sessionState.session?.aiPaused) {
    const agentLabel = sessionState.session.assignedAgentName || 'Desi Ghee Support';
    const ticketRef = sessionState.session.activeTicketId
      ? ` (${sessionState.session.activeTicketId})`
      : '';
    const pausedReply =
      replyLang === 'bn'
        ? `আপনার এই চ্যাটে বর্তমানে আমাদের মানব সাপোর্ট প্রতিনিধি (${agentLabel})${ticketRef} সরাসরি যুক্ত আছেন এবং AI অ্যাসিস্ট্যান্ট সাময়িকভাবে বিরতিতে আছে। আপনার বার্তাটি পৌঁছে গেছে—কিছুক্ষণের মধ্যেই এজেন্ট এখানে উত্তর দেবেন।`
        : `A live human support agent (${agentLabel})${ticketRef} is currently handling your conversation and the AI assistant is paused. Your message has been received—our agent will reply right here shortly.`;

    const pausedSessionDoc = buildInitialSessionDoc(sessionId, sessionState.session, {
      replyLang,
      explicitSwitchRequested,
      scriptPreference,
      intent: 'human_agent_active',
      orderDraftId: sessionState.draft?.draftId,
      channel,
    });

    const [logId] = await Promise.all([
      createServerChatLog({
        sessionId,
        channel,
        lang: detectedInputLang,
        userMessage: lastUserMessage,
        assistantReply: pausedReply,
        intent: 'human_agent_active',
        isUnanswered: false,
        isError: false,
        handoverRequested: true,
        latencyMs: Date.now() - startedAt,
        promptTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        errorCode: '',
        isTestPlayground,
        path: 'fallback',
        model: 'human-agent-pause-guard',
        confidence: 1,
      }),
      saveSessionAndDraft({ session: pausedSessionDoc, draft: sessionState.draft }),
    ]);

    return ndjsonReply(
      {
        text: pausedReply,
        actions: buildContactActions(settings, replyLang),
        logId,
        lockedLang: pausedSessionDoc.lockedLang,
        intent: 'human_agent_active',
        path: 'fallback',
        model: 'human-agent-pause-guard',
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  const dailyCostCapUsd = getOptionalDailyCostCapUsd();
  const costCapReached =
    dailyCostCapUsd !== null && (costLedger.totalUsd >= dailyCostCapUsd || costLedger.capHit);

  if (!rateCheck.globalAllowed || costCapReached) {
    const capErrorCode = !rateCheck.globalAllowed
      ? 'daily_global_cap_reached'
      : 'daily_cost_cap_reached';
    const batch = await fetchServerBatchRecord(settings.activeBatchCode);
    const facts = buildStoreFactsSnapshot({ settings, batch, config });
    const capCtx: ToolRuntimeContext = {
      sessionId,
      replyLang,
      settings,
      config,
      batch,
      facts,
      faqs: [],
      kbDocs: [],
      isTestPlayground,
      collectedActions: [],
      orderState: 'collecting_details',
      handoverTriggered: false,
      detectedIntent: 'global_cap_fallback',
      verifiedMonetaryAmounts: getSeededVerifiedMonetaryAmounts(facts),
    };
    await executeChatbotTool('get_business_contact', {}, capCtx);
    const capMsg =
      replyLang === 'bn'
        ? 'আজকের AI চ্যাট লিমিট পূর্ণ হয়েছে। সরাসরি অর্ডার বা সহায়তার জন্য নিচের ফোন ও WhatsApp বাটন ব্যবহার করুন।'
        : 'Daily assistant limit reached. Please use the Phone or WhatsApp buttons below to reach our team directly.';

    const logId = await createServerChatLog({
      sessionId,
      channel,
      lang: detectedInputLang,
      userMessage: lastUserMessage,
      assistantReply: capMsg,
      intent: 'global_cap_fallback',
      isUnanswered: false,
      isError: false,
      handoverRequested: false,
      latencyMs: Date.now() - startedAt,
      promptTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      errorCode: capErrorCode,
      isTestPlayground,
      path: 'fallback',
      model: 'cap-guard',
      factsVersion: facts.factsVersion,
      confidence: 1,
    });

    return ndjsonReply(
      {
        text: capMsg,
        actions: capCtx.collectedActions,
        logId,
        intent: 'global_cap_fallback',
        path: 'fallback',
        model: 'cap-guard',
        errorCode: capErrorCode,
        factsVersion: facts.factsVersion,
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  // 3. Shield 1: Never allow PIN / OTP / Card / Password capture
  if (detectSensitiveSecret(lastUserMessage)) {
    const shieldReply =
      replyLang === 'bn'
        ? 'নিরাপত্তার স্বার্থে কখনোই আপনার bKash/Nagad PIN, OTP, কার্ড নম্বর বা পাসওয়ার্ড এখানে শেয়ার করবেন না। পেমেন্ট যাচাইয়ের জন্য শুধু Transaction ID দিন অথবা সাপোর্টে যোগাযোগ করুন।'
        : 'For your security, please never share your bKash/Nagad PIN, OTP, card number, or password here. Only a Transaction ID (TxnID) is needed for bKash/Nagad orders.';

    const shieldLogTask = createServerChatLog({
      sessionId,
      channel,
      lang: detectedInputLang,
      userMessage: '[REDACTED_SENSITIVE_INPUT]',
      assistantReply: shieldReply,
      intent: 'security_credential_shield',
      isUnanswered: false,
      isError: false,
      handoverRequested: false,
      latencyMs: Date.now() - startedAt,
      promptTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      errorCode: 'sensitive_secret_blocked',
      guardCategory: 'sensitive_secret_blocked',
      isTestPlayground,
      path: 'fallback',
      model: 'security-guard',
      confidence: 1,
    });
    let logId = `log_${Date.now()}`;
    if (isTestMode) {
      logId = await shieldLogTask;
    } else {
      await scheduleAfterResponse(async () => {
        await shieldLogTask.catch(() => {});
      });
    }
    return ndjsonReply(
      {
        text: shieldReply,
        actions: buildContactActions(settings, replyLang),
        logId,
        intent: 'security_credential_shield',
        path: 'fallback',
        model: 'security-guard',
        errorCode: 'sensitive_secret_blocked',
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  // 4. Shield 2: Prompt injection defense
  if (detectPromptInjection(lastUserMessage)) {
    const injectionReply =
      replyLang === 'bn'
        ? 'দুঃখিত, আমি শুধু Desi Ghee এবং আমাদের খাঁটি পাবনার ঘি নিয়ে সাহায্য করতে পারি। দাম, সাইজ অথবা অর্ডার নিয়ে কিছু জানতে চান?'
        : 'Sorry, I can only assist with Desi Ghee — our Pabna cow ghee, prices, delivery, and customer support. How can I help you today?';

    const injLogTask = createServerChatLog({
      sessionId,
      channel,
      lang: detectedInputLang,
      userMessage: lastUserMessage,
      assistantReply: injectionReply,
      intent: 'prompt_injection_blocked',
      isUnanswered: false,
      isError: false,
      handoverRequested: false,
      latencyMs: Date.now() - startedAt,
      promptTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      errorCode: 'prompt_injection_blocked',
      guardCategory: 'prompt_injection_blocked',
      isTestPlayground,
      path: 'fallback',
      model: 'security-guard',
      confidence: 1,
    });
    let logId = `log_${Date.now()}`;
    if (isTestMode) {
      logId = await injLogTask;
    } else {
      await scheduleAfterResponse(async () => {
        await injLogTask.catch(() => {});
      });
    }
    return ndjsonReply(
      {
        text: injectionReply,
        logId,
        intent: 'prompt_injection_blocked',
        path: 'fallback',
        model: 'security-guard',
        errorCode: 'prompt_injection_blocked',
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  // 4b. T2.1 Typed Confirmation Guard: never create/commit an order from typed text like "Yes"/"হ্যাঁ"/"OK"
  if (
    (sessionState.draft?.state === 'awaiting_confirmation' ||
      Boolean(sessionState.draft?.lastSummary)) &&
    isTypedConfirmationOnly(lastUserMessage)
  ) {
    const guardReply =
      replyLang === 'bn'
        ? 'আপনার অর্ডার সামারি কার্ডটি ইতিমধ্যে তৈরি আছে। চ্যাটে "হ্যাঁ" বা "Confirm" লিখে অর্ডার চূড়ান্ত হয় না—অনুগ্রহ করে নিচের সামারি কার্ডের **"অর্ডার কনফার্ম করুন"** বাটনটিতে ক্লিক করুন (অথবা কোনো তথ্য পরিবর্তন করতে চাইলে সেটি লিখে জানান)।'
        : 'Your order summary card is already ready. Typing "Yes" or "Confirm" does not place an order automatically—please click the **"Confirm Order"** button on the summary card below (or let me know if you want to edit any detail).';

    const sessionToSave = buildInitialSessionDoc(sessionId, sessionState.session, {
      replyLang,
      explicitSwitchRequested,
      scriptPreference,
      intent: 'order',
      orderDraftId: sessionState.draft?.draftId,
      channel,
    });

    setHotSessionCache(sessionToSave.sessionId, sessionToSave, sessionState.draft);
    const guardTasks = Promise.all([
      createServerChatLog({
        sessionId,
        channel,
        lang: detectedInputLang,
        userMessage: lastUserMessage,
        assistantReply: guardReply,
        intent: 'order',
        isUnanswered: false,
        isError: false,
        handoverRequested: false,
        latencyMs: Date.now() - startedAt,
        promptTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        errorCode: 'typed_confirmation_requires_button',
        guardCategory: 'typed_confirmation_guard',
        isTestPlayground,
        path: 'fallback',
        model: 'confirmation-button-guard',
        confidence: 1,
      }),
      saveSessionAndDraft({ session: sessionToSave, draft: sessionState.draft }),
    ]);
    let logId = `log_${Date.now()}`;
    if (isTestMode) {
      const [savedLogId] = await guardTasks;
      logId = savedLogId;
    } else {
      await scheduleAfterResponse(async () => {
        await guardTasks.catch(() => {});
      });
    }

    return ndjsonReply(
      {
        text: guardReply,
        orderSummary: sessionState.draft?.lastSummary,
        suggestedReplies:
          replyLang === 'bn'
            ? ['ডেলিভারি ঠিকানা পরিবর্তন করব', 'অর্ডার বাতিল করুন']
            : ['Edit delivery address', 'Cancel draft'],
        logId,
        lockedLang: sessionToSave.lockedLang,
        intent: 'order',
        path: 'fallback',
        model: 'confirmation-button-guard',
        errorCode: 'typed_confirmation_requires_button',
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  // 5. Shield 3: Domain guard with active session draft context
  const hasActiveOrderContext =
    Boolean(
      sessionState.draft &&
        (sessionState.draft.state === 'collecting_details' ||
          sessionState.draft.state === 'quote_ready' ||
          sessionState.draft.state === 'awaiting_confirmation')
    ) ||
    messages
      .slice(0, -1)
      .some((m) =>
        /(size|sizes|weight|weights|সাইজ|ওজন|500g|1kg|অর্ডার|order|address|ঠিকানা|phone|নম্বর)/i.test(
          m.text
        )
      );
  const domainCheck = classifyDomainRequest(lastUserMessage, hasActiveOrderContext);

  if (domainCheck.category === 'disallowed_off_topic') {
    const domainReply =
      replyLang === 'bn'
        ? 'দুঃখিত, আমি শুধু Desi Ghee এবং আমাদের পণ্য নিয়ে সাহায্য করতে পারি। দাম, সাইজ অথবা অর্ডার নিয়ে কিছু জানতে চান?'
        : 'Sorry, I can only help with Desi Ghee, our product, and customer support. Would you like to know about our ghee or ordering process?';

    const sessionToSave = buildInitialSessionDoc(sessionId, sessionState.session, {
      replyLang,
      explicitSwitchRequested,
      scriptPreference,
      intent: 'off_topic_refusal',
      orderDraftId: sessionState.draft?.draftId,
      channel,
    });

    setHotSessionCache(sessionToSave.sessionId, sessionToSave, sessionState.draft);
    const domainTasks = Promise.all([
      createServerChatLog({
        sessionId,
        channel,
        lang: detectedInputLang,
        userMessage: lastUserMessage,
        assistantReply: domainReply,
        intent: 'off_topic_refusal',
        isUnanswered: false,
        isError: false,
        handoverRequested: false,
        latencyMs: Date.now() - startedAt,
        promptTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        errorCode: 'domain_guard_blocked',
        guardCategory: 'domain_guard_blocked',
        isTestPlayground,
        path: 'fallback',
        model: 'domain-guard',
        confidence: 0.99,
      }),
      saveSessionAndDraft({ session: sessionToSave, draft: sessionState.draft }),
    ]);
    let logId = `log_${Date.now()}`;
    if (isTestMode) {
      const [savedLogId] = await domainTasks;
      logId = savedLogId;
    } else {
      await scheduleAfterResponse(async () => {
        await domainTasks.catch(() => {});
      });
    }

    return ndjsonReply(
      {
        text: domainReply,
        logId,
        lockedLang: sessionToSave.lockedLang,
        intent: 'off_topic_refusal',
        path: 'fallback',
        model: 'domain-guard',
        errorCode: 'domain_guard_blocked',
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  // Prepare sanitized last user prompt (if mixed_question, ONLY Desi Ghee clauses go to Gemini/RAG)
  const effectiveMessages = messages.map((m, idx) =>
    idx === messages.length - 1 && m.role === 'user'
      ? { ...m, text: domainCheck.filteredPromptForGemini }
      : m
  );

  // Extract & update server-side OrderDraft slots when in an order flow or when customer provides order slots
  const extractedSlots = extractOrderSlotsFromText(
    domainCheck.filteredPromptForGemini,
    sessionState.draft
  );
  const isHowToOrderQuestion =
    /(how\s+to\s+(?:order|buy|place)|kivabe|kibhabe|kemne|kmne|কীভাবে|কিভাবে).*(order|অর্ডার|কিনব|কিনতে|নিব)/i.test(
      domainCheck.filteredPromptForGemini
    ) ||
    /(order|অর্ডার).*(kivabe|kibhabe|kemne|kmne|নিয়ম|নিয়ম|process|কীভাবে|কিভাবে)/i.test(
      domainCheck.filteredPromptForGemini
    );
  const startsOrContinuesOrder =
    Boolean(sessionState.draft) ||
    Boolean(extractedSlots.cancelOrderRequested) ||
    Boolean(extractedSlots.phone || extractedSlots.address || extractedSlots.txnId) ||
    (!isHowToOrderQuestion &&
      /(\b(?:order|nibo|nebo|kinbo|kinte|lagbe|buy|purchase|checkout|pathao|pathan)\b|\bnite\s*chai\b|অর্ডার|কিনব|কিনতে|নিব|নিবো|নেব|নেবো|নিতে\s*চাই|লাগবে)/i.test(
        domainCheck.filteredPromptForGemini
      ) &&
      !/(দাম|কত|price|dam|daam|koto|taka|cost|how\s+much)/i.test(
        domainCheck.filteredPromptForGemini
      ));

  let activeDraft: OrderDraftDoc | null = sessionState.draft;
  if (startsOrContinuesOrder) {
    const applied = applySlotsToOrderDraft({
      sessionId,
      currentDraft: sessionState.draft,
      extracted: extractedSlots,
      settings,
    });
    activeDraft = applied.draft.state === 'cancelled' ? applied.draft : applied.draft;
  }

  const intentClass = classifyTurnIntent(domainCheck.filteredPromptForGemini, activeDraft);

  const batch = await safePreload(
    'batch',
    fetchServerBatchRecord(settings.activeBatchCode),
    DEFAULT_ACTIVE_BATCH
  );
  const approvedBrainFaqs = getApprovedBrainFaqsFromMemory();
  const seenFaqIds = new Set(preloadedFaqs.map((f) => f.id));
  const faqs = [
    ...preloadedFaqs,
    ...approvedBrainFaqs.filter((f) => !seenFaqIds.has(f.id)),
  ];
  const kbDocs = preloadedKbDocs;
  const storedChunks = preloadedChunks;

  const facts: StoreFactsSnapshot = buildStoreFactsSnapshot({ settings, batch, config });
  if (facts.conflicts.length > 0) {
    console.warn(
      JSON.stringify({
        event: 'store_fact_conflicts',
        factsVersion: facts.factsVersion,
        conflicts: facts.conflicts,
      })
    );
  }

  const ai = createGeminiClient();
  const ragQuery = rewriteQueryWithBrainContext({
    query: domainCheck.filteredPromptForGemini,
    recentMessages: effectiveMessages,
    memory: brainMemory,
    activeDraft,
  });
  const hasStoredChunkEmbeddings = storedChunks.some(
    (c) => Array.isArray(c.embedding) && c.embedding.length > 0
  );
  const emptyRagResult = {
    faqs: [] as typeof faqs,
    kbSnippets: [] as { title: string; category: string; snippet: string }[],
    sources: [] as KnowledgeSourceRef[],
    topScore: 0,
    ragMs: 0,
    noVerifiedMatch: false,
  };
  const ragResult =
    intentClass.intent === 'greeting'
      ? emptyRagResult
      : await safePreload(
          'rag',
          runHybridKnowledgeSearch({
            query: ragQuery,
            faqs,
            kbDocs,
            storedChunks,
            replyLang,
            synonyms: config.synonyms,
            ai,
            useLiveEmbeddings: Boolean(!isTestMode && ai && hasStoredChunkEmbeddings),
          }),
          emptyRagResult
        );

  const matchedFaqs = ragResult.faqs;
  const kbSnippets = ragResult.kbSnippets;
  const ragMs = ragResult.ragMs;

  const runtimeCtx: ToolRuntimeContext = {
    sessionId,
    replyLang,
    settings,
    config,
    batch,
    facts,
    faqs,
    kbDocs,
    storedChunks,
    isTestPlayground,
    collectedActions: [],
    priceQuoteVersion: activeDraft?.priceQuoteVersion || 1,
    orderState: 'collecting_details',
    handoverTriggered: false,
    detectedIntent: domainCheck.mixedNoticeNeeded ? 'mixed_domain_handled' : intentClass.intent,
    verifiedMonetaryAmounts: getSeededVerifiedMonetaryAmounts(facts),
  };

  function validateUnifiedReply(replyText: string) {
    const customerPhonesInConversation = extractCustomerPhonesFromConversation(messages, [
      runtimeCtx.customerPhoneInTurn,
      extractedSlots.phone,
      activeDraft?.phone,
    ]);
    return validateChatbotResponse({
      replyText,
      replyLang,
      settings,
      config,
      verifiedMonetaryAmounts: Array.from(runtimeCtx.verifiedMonetaryAmounts),
      verifiedOrderTrackingStatus: runtimeCtx.verifiedOrderTrackingStatus,
      verifiedPaymentStatus: runtimeCtx.verifiedPaymentStatus,
      hasPreparedOrderSummary: Boolean(runtimeCtx.collectedOrderSummary),
      customerPhoneInTurn: runtimeCtx.customerPhoneInTurn,
      customerPhonesInConversation,
      isMixedQuestion: domainCheck.mixedNoticeNeeded,
    });
  }

  async function runValidatedFallback(fallbackErrorCode: string, logAsError: boolean) {
    const promptForFallback = domainCheck.filteredPromptForGemini || lastUserMessage;

    // A. Live Order Tracking via real PostgreSQL tool when BOTH Order ID (DG-...) and phone are provided
    const orderIdMatch = promptForFallback.match(/\b(DG-\d{3,10})\b/i);
    if (orderIdMatch && extractedSlots.phone) {
      const trackRes = await executeChatbotTool(
        'get_order_status',
        { order_id: orderIdMatch[1].toUpperCase(), phone: extractedSlots.phone },
        runtimeCtx
      );
      if (trackRes.found && runtimeCtx.collectedTrackingCard) {
        const card = runtimeCtx.collectedTrackingCard;
        const replyText =
          replyLang === 'bn'
            ? `আপনার অর্ডার **${card.orderNumber}**-এর বর্তমান অবস্থা: **${card.status}** (${card.itemsSummary}, মোট ৳${card.totalBdt})। নিচের কার্ডে বিস্তারিত দেখুন।`
            : `Order **${card.orderNumber}** is currently **${card.status}** (${card.itemsSummary}, total ৳${card.totalBdt}). See the live tracking card below.`;
        return {
          replyText,
          intent: 'tracking',
          guardCategory: '',
          errorCode: fallbackErrorCode,
          isError: logAsError,
          isUnanswered: false,
          suggestedReplies: buildContextualSuggestedReplies('tracking', replyLang, activeDraft),
        };
      }
      if (trackRes.message) {
        return {
          replyText: String(trackRes.message),
          intent: 'tracking',
          guardCategory: '',
          errorCode: fallbackErrorCode,
          isError: logAsError,
          isUnanswered: false,
          suggestedReplies: buildContextualSuggestedReplies('tracking', replyLang, activeDraft),
        };
      }
    }

    // B. Live Order Summary preparation when all draft fields are collected & valid (quote_ready)
    if (activeDraft && activeDraft.state === 'quote_ready') {
      const prepArgs: Record<string, unknown> = {
        weight: activeDraft.weight || '500g',
        quantity: activeDraft.qty || 1,
        qty_500g: activeDraft.qty500g || 0,
        qty_1kg: activeDraft.qty1kg || 0,
        customer_name: activeDraft.customerName || '',
        phone: activeDraft.phone || '',
        district: activeDraft.district || '',
        area: activeDraft.area || '',
        address: activeDraft.address || '',
        payment_method: activeDraft.paymentMethod || 'cod',
        ...(activeDraft.txnId ? { txn_id: activeDraft.txnId } : {}),
        ...(activeDraft.couponCode ? { coupon_code: activeDraft.couponCode } : {}),
      };
      const prepRes = await executeChatbotTool('prepare_order_summary', prepArgs, runtimeCtx);
      if (prepRes.ready && runtimeCtx.collectedOrderSummary) {
        activeDraft = {
          ...activeDraft,
          state: 'awaiting_confirmation',
          lastSummary: runtimeCtx.collectedOrderSummary,
        };
        const sum = runtimeCtx.collectedOrderSummary;
        const replyText =
          replyLang === 'bn'
            ? `আপনার অর্ডারের সব তথ্য প্রস্তুত! (${sum.itemsSummary}, মোট **৳${sum.totalBdt}**, ডেলিভারি: ${sum.district})। অনুগ্রহ করে নিচের Order Summary কার্ডটি যাচাই করে **"অর্ডার কনফার্ম করুন"** বাটনে ক্লিক করুন।`
            : `Your order summary is ready! (${sum.itemsSummary}, total **৳${sum.totalBdt}**, delivery to ${sum.district}). Please review the summary card below and click **"Confirm Order"** to place it.`;
        return {
          replyText,
          intent: 'order',
          guardCategory: '',
          errorCode: fallbackErrorCode,
          isError: logAsError,
          isUnanswered: false,
          suggestedReplies:
            replyLang === 'bn'
              ? ['ডেলিভারি ঠিকানা পরিবর্তন করব', 'অর্ডার বাতিল করুন']
              : ['Edit delivery address', 'Cancel draft'],
        };
      }
      if (prepRes.message) {
        return {
          replyText: String(prepRes.message),
          intent: 'order',
          guardCategory: '',
          errorCode: fallbackErrorCode,
          isError: logAsError,
          isUnanswered: false,
          suggestedReplies: buildContextualSuggestedReplies('order', replyLang, activeDraft),
        };
      }
    }

    // C. Live Coupon Validation when customer submits a coupon code directly
    if (
      extractedSlots.couponCode &&
      /(coupon|promo|code|কুপন|ছাড়|ছাড়|ডিসকাউন্ট|discount)/i.test(promptForFallback)
    ) {
      const couponRes = await executeChatbotTool(
        'validate_coupon',
        { code: extractedSlots.couponCode },
        runtimeCtx
      );
      if (couponRes.message) {
        const couponText = String(couponRes.message);
        const couponGuard = validateUnifiedReply(couponText);
        if (couponGuard.passed) {
          return {
            replyText: couponText,
            intent: 'offers',
            guardCategory: '',
            errorCode: fallbackErrorCode,
            isError: logAsError,
            isUnanswered: false,
            suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, activeDraft),
          };
        }
      }
    }

    const fallbackResult = generateLiveFallbackReply({
      userMessage: promptForFallback,
      replyLang,
      settings,
      batch,
      config,
      matchedFaqs,
      matchedFaqTopScore: ragResult.topScore,
      matchedKbSnippets: kbSnippets,
      activeDraft,
      memory: brainMemory,
      rewrittenQuery: ragQuery,
      facts,
    });
    for (const amt of fallbackResult.extraVerifiedAmounts || []) {
      if (Number.isFinite(amt) && amt > 0) {
        runtimeCtx.verifiedMonetaryAmounts.add(Math.round(amt));
      }
    }
    for (const a of fallbackResult.actions) {
      if (!runtimeCtx.collectedActions.some((x) => x.type === a.type && x.value === a.value)) {
        runtimeCtx.collectedActions.push(a);
      }
    }
    if (fallbackResult.productCards && !runtimeCtx.collectedProductCards) {
      runtimeCtx.collectedProductCards = fallbackResult.productCards;
    }

    const fallbackGuard = validateUnifiedReply(fallbackResult.replyText);
    if (fallbackGuard.passed) {
      return {
        replyText: fallbackResult.replyText,
        intent: fallbackResult.intent,
        guardCategory: '',
        errorCode: fallbackErrorCode,
        isError: logAsError,
        isUnanswered: Boolean(fallbackResult.noVerifiedInfo),
        suggestedReplies: fallbackResult.suggestedReplies,
      };
    }

    if (runtimeCtx.collectedActions.length === 0) {
      for (const a of buildContactActions(settings, replyLang)) {
        runtimeCtx.collectedActions.push(a);
      }
    }
    return {
      replyText: replyLang === 'bn' ? config.fallbackMessageBn : config.fallbackMessageEn,
      intent: fallbackResult.intent,
      guardCategory: fallbackGuard.errorCategory || 'unapproved_claim',
      errorCode: fallbackErrorCode || `fallback_guard_${fallbackGuard.errorCategory || 'blocked'}`,
      isError: true,
      isUnanswered: true,
      suggestedReplies: buildContextualSuggestedReplies(intentClass.intent, replyLang, activeDraft),
    };
  }

  const scopedDeclarations = CHATBOT_FUNCTION_DECLARATIONS.filter((decl) =>
    Boolean(decl.name && intentClass.allowedToolNames.includes(decl.name))
  );
  const { primaryModel: primaryModelName, fallbackModel: fallbackModelName } =
    resolveConfiguredChatModels(config);

  const primaryModelCheck = validateGeminiModelCapability(primaryModelName, {
    role: 'primary',
    functionDeclarationsCount: scopedDeclarations.length,
  });
  const fallbackModelCheck = validateGeminiModelCapability(fallbackModelName, {
    role: 'fallback',
    functionDeclarationsCount: scopedDeclarations.length,
  });
  const hasSupportedModel = primaryModelCheck.supported || fallbackModelCheck.supported;

  // Deterministic live storefront fallback when GEMINI_API_KEY is missing or no supported model is configured
  if (!ai || !isGeminiApiKeyConfigured() || !hasSupportedModel) {
    const fallbackErrorCode = !hasSupportedModel
      ? 'no_supported_model_configured'
      : 'gemini_api_key_missing';
    const safeFallback = await runValidatedFallback(fallbackErrorCode, !hasSupportedModel);
    const totalMs = Date.now() - startedAt;

    const sessionToSave = buildInitialSessionDoc(sessionId, sessionState.session, {
      replyLang,
      explicitSwitchRequested,
      scriptPreference,
      intent: safeFallback.intent,
      orderDraftId: activeDraft?.draftId,
      channel,
    });

    const diagnostics: ChatDiagnosticsMeta = {
      intent: safeFallback.intent,
      confidence: intentClass.confidence,
      model: 'live-fallback-engine',
      path: 'fallback',
      toolsUsed: [],
      sources: ragResult.sources,
      guardStatus: safeFallback.guardCategory || 'passed',
      ragMs,
      modelMs: 0,
      toolMs: 0,
      totalMs,
      promptTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      streamedRealTokens: false,
      factsVersion: facts.factsVersion,
    };

    const persistTasks = Promise.all([
      createServerChatLog({
        sessionId,
        channel,
        lang: detectedInputLang,
        userMessage: lastUserMessage,
        assistantReply: safeFallback.replyText,
        intent: safeFallback.intent,
        isUnanswered: safeFallback.isUnanswered,
        isError: safeFallback.isError,
        handoverRequested: false,
        latencyMs: totalMs,
        promptTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        errorCode: safeFallback.errorCode,
        guardCategory: safeFallback.guardCategory,
        factsVersion: facts.factsVersion,
        isTestPlayground,
        path: 'fallback',
        model: 'live-fallback-engine',
        ragMs,
        modelMs: 0,
        toolMs: 0,
        ragSources: ragResult.sources.map((s) => `${s.sourceType}:${s.id}`).slice(0, 8),
        confidence: intentClass.confidence,
      }),
      saveSessionAndDraft({ session: sessionToSave, draft: activeDraft }),
      recordConversationTurnInBrain({
        sessionId,
        prevMemory: brainMemory,
        userMessage: lastUserMessage,
        assistantReply: safeFallback.replyText,
        intent: safeFallback.intent,
        activeDraft,
        extractedWeight: extractedSlots.weight,
        extractedDistrict: extractedSlots.district,
        extractedArea: extractedSlots.area,
        extractedName: extractedSlots.customerName,
        extractedPayment: extractedSlots.paymentMethod,
      }),
      shouldCaptureForLearningBrain({
        userMessage: lastUserMessage,
        intent: safeFallback.intent,
        isUnanswered: safeFallback.isUnanswered,
        isError: safeFallback.isError,
        guardCategory: safeFallback.guardCategory,
        noVerifiedRagMatch: ragResult.noVerifiedMatch,
      })
        ? captureQuestionForLearningBrain({
            userMessage: lastUserMessage,
            assistantReply: safeFallback.replyText,
            lang: replyLang,
            intent: safeFallback.intent,
            isUnanswered: safeFallback.isUnanswered,
            isError: safeFallback.isError,
            guardCategory: safeFallback.guardCategory,
            errorCode: safeFallback.errorCode,
            noVerifiedRagMatch: ragResult.noVerifiedMatch,
            facts,
            config,
            ai: null,
          })
        : Promise.resolve(null),
    ]);
    let logId = `log_${Date.now()}`;
    if (isTestMode) {
      const [savedLogId] = await persistTasks;
      logId = savedLogId;
    } else {
      await scheduleAfterResponse(async () => {
        await persistTasks.catch((err) => {
          console.error('[chat] background persistTasks failed', err instanceof Error ? err.message : err);
        });
      });
    }

    return ndjsonReply(
      {
        text: safeFallback.replyText,
        actions: runtimeCtx.collectedActions,
        orderSummary: runtimeCtx.collectedOrderSummary,
        trackingCard: runtimeCtx.collectedTrackingCard,
        productCards: runtimeCtx.collectedProductCards,
        suggestedReplies: safeFallback.suggestedReplies,
        sources: ragResult.sources,
        diagnostics,
        logId,
        lockedLang: sessionToSave.lockedLang,
        intent: safeFallback.intent,
        path: 'fallback',
        model: 'live-fallback-engine',
        isError: safeFallback.isError,
        errorCode: safeFallback.errorCode,
        factsVersion: facts.factsVersion,
      },
      [rateCheck.setCookieHeader, sessionCookieHeader]
    );
  }

  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let finalReply = '';
  let errorCode = '';
  let guardCategory = '';
  let isError = false;
  let isUnanswered = false;
  let retryCount = 0;
  let toolCallCount = 0;
  const toolsUsed: string[] = [];
  let modelMs = 0;
  let toolMs = 0;
  let lastFinishReason = '';
  const primaryCooldownReason =
    primaryModelCheck.supported &&
    fallbackModelCheck.supported &&
    primaryModelName !== fallbackModelName
      ? getPrimaryModelCooldownReason(primaryModelName)
      : '';
  let failoverReason = primaryCooldownReason;
  let activePath: ChatbotExecutionPath = 'gemini';
  let activeModelUsed =
    primaryModelCheck.supported && !primaryCooldownReason
      ? primaryModelName
      : fallbackModelName;
  let streamedRealTokens = false;

  const executedToolCache = new Map<string, Record<string, unknown>>();
  let handoverTicketResult: Record<string, unknown> | null = null;
  let preparedSummaryResult: Record<string, unknown> | null = null;

  async function executeToolIdempotently(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const cacheKey = `${toolName}:${stableStringify(args)}`;
    const cached = executedToolCache.get(cacheKey);
    if (cached) return cached;

    if (toolName === 'submit_support_handover' && handoverTicketResult) {
      return handoverTicketResult;
    }
    if (toolName === 'prepare_order_summary' && preparedSummaryResult) {
      return preparedSummaryResult;
    }

    const t0 = Date.now();
    toolCallCount += 1;
    if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName);
    let result: Record<string, unknown>;
    try {
      result = await executeChatbotTool(toolName, args, runtimeCtx);
    } catch (toolErr) {
      console.warn(
        `[api/chat] Tool "${toolName}" failed:`,
        toolErr instanceof Error ? toolErr.message : String(toolErr)
      );
      result = {
        ok: false,
        error: 'tool_temporarily_unavailable',
        message:
          replyLang === 'bn'
            ? 'এই মুহূর্তে লাইভ তথ্য যাচাই করা যায়নি। অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন।'
            : 'Live lookup is temporarily unavailable. Please try again shortly.',
      };
    }
    toolMs += Date.now() - t0;

    executedToolCache.set(cacheKey, result);
    if (toolName === 'submit_support_handover' && result.submitted) {
      handoverTicketResult = result;
    }
    if (toolName === 'prepare_order_summary' && result.ready) {
      preparedSummaryResult = result;
      if (runtimeCtx.collectedOrderSummary) {
        const summary = runtimeCtx.collectedOrderSummary;
        const validWeight =
          summary.weight === '500g' || summary.weight === '1kg'
            ? summary.weight
            : undefined;
        const validPayment =
          summary.paymentMethod === 'cod' ||
          summary.paymentMethod === 'bkash' ||
          summary.paymentMethod === 'nagad'
            ? summary.paymentMethod
            : undefined;
        if (!activeDraft) {
          activeDraft = {
            draftId: sessionState.session?.orderDraftId || `draft_${sessionId}`,
            sessionId,
            weight: validWeight,
            qty: summary.qty,
            qty500g: summary.qty500g,
            qty1kg: summary.qty1kg,
            customerName: summary.customerName,
            phone: summary.phone,
            district: summary.district,
            area: summary.area,
            address: summary.address,
            paymentMethod: validPayment,
            couponCode: summary.couponCode,
            state: 'awaiting_confirmation',
            priceQuoteVersion: runtimeCtx.priceQuoteVersion ?? 1,
            expiresAt: Date.now() + 30 * 60 * 1000,
            lastSummary: summary,
          };
        } else {
          activeDraft.lastSummary = summary;
          activeDraft.state = 'awaiting_confirmation';
        }
      }
    }
    return result;
  }

  const memoryPromptContext = buildMemoryBrainPromptContext(brainMemory);
  const rawFilteredLower = domainCheck.filteredPromptForGemini.toLowerCase();
  const needsDynamicMathOrLookup =
    Boolean(activeDraft) ||
    /(coupon|promo|কুপন|discount|ছাড়|ছাড়|total|মোট|হিসাব|calculate|track|ট্র্যাক|order|অর্ডার|\+|x\s*\d|\d+\s*(?:টা|টি|jars?|pcs|pieces))/i.test(
      rawFilteredLower
    );
  const canOmitToolsInLiveMode =
    !isTestMode &&
    !needsDynamicMathOrLookup &&
    (intentClass.intent === 'greeting' ||
      intentClass.intent === 'policy' ||
      (intentClass.intent === 'product_question' && intentClass.canStreamSafely));
  const effectiveLiveDeclarations = canOmitToolsInLiveMode ? undefined : scopedDeclarations;

  async function invokeModelAttempt(
    modelName: string,
    contents: Content[],
    systemInstruction: string,
    opts: { maxOutputTokens?: number; lowThinkingMode?: boolean; disableTools?: boolean }
  ) {
    const remainingMs = requestDeadlineAt - Date.now();
    if (remainingMs < 1000) {
      throw new Error('Request deadline exceeded');
    }
    const perAttemptCap = !isTestMode
      ? modelName === primaryModelName &&
        fallbackModelCheck.supported &&
        primaryModelName !== fallbackModelName
        ? Math.min(12000, CHATBOT_BUILD_CONFIG.GEMINI_TIMEOUT_MS)
        : Math.min(15000, CHATBOT_BUILD_CONFIG.GEMINI_TIMEOUT_MS)
      : CHATBOT_BUILD_CONFIG.GEMINI_TIMEOUT_MS;
    const timeoutMs = Math.min(perAttemptCap, Math.max(1000, remainingMs));
    const controller = new AbortController();
    const t0 = Date.now();
    try {
      const configPayload = buildGeminiGenerateConfig({
        model: modelName,
        systemInstruction,
        functionDeclarations: opts.disableTools ? scopedDeclarations : effectiveLiveDeclarations,
        maxOutputTokens: opts.maxOutputTokens ?? getConfiguredMaxOutputTokens(),
        lowThinkingMode: opts.lowThinkingMode,
        disableTools: opts.disableTools,
        abortSignal: controller.signal,
      });

      const response = await generateWithTimeout(
        ai!.models.generateContent({
          model: modelName,
          contents,
          config: configPayload,
        }),
        timeoutMs
      );
      modelMs += Date.now() - t0;
      return response;
    } catch (err) {
      controller.abort();
      modelMs += Date.now() - t0;
      throw err;
    }
  }

  async function runGeminiPass(passOpts?: {
    correctiveHint?: string;
    maxOutputTokens?: number;
    lowThinkingMode?: boolean;
  }): Promise<{ text: string; finishReason: string; safetyBlocked: boolean }> {
    const systemInstruction = buildSystemPrompt({
      config,
      settings,
      batch,
      facts,
      replyLang,
      scriptPreference,
      matchedFaqs,
      matchedKbSnippets: kbSnippets,
      isMixedQuestion: domainCheck.mixedNoticeNeeded,
      correctiveHint: passOpts?.correctiveHint,
      draftSummary: buildDraftPromptSummary(activeDraft),
      memoryContext: memoryPromptContext,
      noVerifiedKnowledgeMatch: ragResult.noVerifiedMatch,
    });

    let activeModel =
      primaryModelCheck.supported && !getPrimaryModelCooldownReason(primaryModelName)
        ? primaryModelName
        : fallbackModelName;
    activeModelUsed = activeModel;
    const contents: Content[] = normalizeGeminiContents(effectiveMessages);

    let assembled = '';
    let passFinishReason = '';
    let safetyBlocked = false;

    for (let round = 0; round < CHATBOT_BUILD_CONFIG.MAX_TOOL_CALLS_PER_TURN; round++) {
      let response;
      try {
        response = await invokeModelAttempt(activeModel, contents, systemInstruction, {
          maxOutputTokens: passOpts?.maxOutputTokens,
          lowThinkingMode: passOpts?.lowThinkingMode,
          disableTools: false,
        });
        if (activeModel === primaryModelName) {
          recordPrimaryModelSuccess(primaryModelName);
        }
      } catch (innerErr) {
        const classified = classifyGeminiError(innerErr);
        const remainingMs = requestDeadlineAt - Date.now();
        const alternateModel =
          activeModel !== fallbackModelName && fallbackModelCheck.supported
            ? fallbackModelName
            : activeModel !== primaryModelName &&
                primaryModelCheck.supported &&
                primaryCooldownReason !== 'gemini_model_retired' &&
                primaryCooldownReason !== 'gemini_permission_denied'
              ? primaryModelName
              : '';
        if (
          classified.shouldFailover &&
          alternateModel &&
          remainingMs >= 2000
        ) {
          if (activeModel === primaryModelName) {
            recordPrimaryModelFailure(activeModel, classified.code);
          }
          failoverReason = classified.code;
          activeModel = alternateModel;
          activeModelUsed = activeModel;
          response = await invokeModelAttempt(activeModel, contents, systemInstruction, {
            maxOutputTokens: passOpts?.maxOutputTokens,
            lowThinkingMode: passOpts?.lowThinkingMode,
            disableTools: false,
          });
          if (activeModel === primaryModelName) {
            recordPrimaryModelSuccess(primaryModelName);
          }
        } else if (
          (classified.code === 'gemini_transient_error' || classified.code === 'gemini_timeout') &&
          remainingMs >= 4500
        ) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          response = await invokeModelAttempt(activeModel, contents, systemInstruction, {
            maxOutputTokens: passOpts?.maxOutputTokens,
            lowThinkingMode: true,
            disableTools: false,
          });
        } else {
          throw innerErr;
        }
      }

      totalPromptTokens += response.usageMetadata?.promptTokenCount || 0;
      totalOutputTokens += response.usageMetadata?.candidatesTokenCount || 0;

      const blockReason = String(
        (response as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason || ''
      );
      passFinishReason = String(response.candidates?.[0]?.finishReason || '');
      lastFinishReason = passFinishReason || blockReason || lastFinishReason;

      if (blockReason || SAFETY_BLOCK_FINISH_REASONS.has(passFinishReason)) {
        safetyBlocked = true;
        assembled = '';
        break;
      }

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        assembled = (response.text || '').trim();
        break;
      }

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent && Array.isArray(modelContent.parts) && modelContent.parts.length > 0) {
        contents.push(modelContent);
      } else {
        contents.push({
          role: 'model',
          parts: functionCalls
            .slice(0, CHATBOT_BUILD_CONFIG.MAX_TOOL_CALLS_PER_TURN)
            .map((fc) => ({
              functionCall: {
                id: fc.id,
                name: fc.name,
                args: (fc.args as Record<string, unknown>) || {},
              },
            })),
        });
      }

      const fnResponseParts = [];
      for (const call of functionCalls.slice(0, CHATBOT_BUILD_CONFIG.MAX_TOOL_CALLS_PER_TURN)) {
        const result = await executeToolIdempotently(
          call.name || '',
          (call.args as Record<string, unknown>) || {}
        );
        fnResponseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: { result },
          },
        });
      }

      contents.push({
        role: 'user',
        parts: fnResponseParts,
      });

      if (round === CHATBOT_BUILD_CONFIG.MAX_TOOL_CALLS_PER_TURN - 1) {
        if (requestDeadlineAt - Date.now() >= 1200) {
          const finalRes = await invokeModelAttempt(activeModel, contents, systemInstruction, {
            maxOutputTokens: passOpts?.maxOutputTokens,
            lowThinkingMode: true,
            disableTools: true,
          });
          totalPromptTokens += finalRes.usageMetadata?.promptTokenCount || 0;
          totalOutputTokens += finalRes.usageMetadata?.candidatesTokenCount || 0;
          const finalBlock = String(
            (finalRes as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason || ''
          );
          passFinishReason = String(finalRes.candidates?.[0]?.finishReason || '');
          lastFinishReason = passFinishReason || finalBlock || lastFinishReason;
          if (finalBlock || SAFETY_BLOCK_FINISH_REASONS.has(passFinishReason)) {
            safetyBlocked = true;
            assembled = '';
          } else {
            assembled = (finalRes.text || '').trim();
          }
        }
      }
    }

    return { text: assembled, finishReason: passFinishReason, safetyBlocked };
  }

  // Safe conditional real Gemini streaming (tool-free turns stream progressively with word-boundary safety guard)
  const canAttemptLiveStream =
    reqData.stream &&
    !domainCheck.mixedNoticeNeeded &&
    typeof ai.models?.generateContentStream === 'function' &&
    (intentClass.canStreamSafely || canOmitToolsInLiveMode);

  if (canAttemptLiveStream) {
    const encoder = new TextEncoder();
    const systemInstruction = buildSystemPrompt({
      config,
      settings,
      batch,
      facts,
      replyLang,
      scriptPreference,
      matchedFaqs,
      matchedKbSnippets: kbSnippets,
      isMixedQuestion: false,
      draftSummary: buildDraftPromptSummary(activeDraft),
      memoryContext: memoryPromptContext,
      noVerifiedKnowledgeMatch: ragResult.noVerifiedMatch,
    });
    const contents: Content[] = normalizeGeminiContents(effectiveMessages);

    let streamClosed = false;
    const stream = new ReadableStream({
      cancel() {
        streamClosed = true;
      },
      async start(controller) {
        let flushedLen = 0;
        let accumulated = '';
        let heldDueToRisk = false;
        let sawToolCall = false;
        let streamSafetyBlocked = false;
        let streamFinishReason = '';

        const safeEnqueue = (bytes: Uint8Array) => {
          if (streamClosed || request.signal?.aborted) return;
          try {
            controller.enqueue(bytes);
          } catch {
            streamClosed = true;
          }
        };

        const safeClose = () => {
          if (streamClosed) return;
          streamClosed = true;
          try {
            controller.close();
          } catch {
            // Controller already closed on client abort
          }
        };

        const flushDelta = (chunk: string) => {
          if (!chunk) return;
          safeEnqueue(encoder.encode(`${JSON.stringify({ type: 'delta', text: chunk })}\n`));
        };

        const flushReplace = (fullText: string) => {
          if (!fullText) return;
          safeEnqueue(encoder.encode(`${JSON.stringify({ type: 'replace', text: fullText })}\n`));
        };

        const streamT0 = Date.now();
        let streamElapsedRecorded = false;
        try {
          const remainingMs = requestDeadlineAt - Date.now();
          if (remainingMs < 1000) {
            throw new Error('Request deadline exceeded');
          }
          const streamPerAttemptCap = !isTestMode
            ? activeModelUsed === primaryModelName &&
              fallbackModelCheck.supported &&
              primaryModelName !== fallbackModelName
              ? Math.min(12000, CHATBOT_BUILD_CONFIG.GEMINI_TIMEOUT_MS)
              : Math.min(15000, CHATBOT_BUILD_CONFIG.GEMINI_TIMEOUT_MS)
            : CHATBOT_BUILD_CONFIG.GEMINI_TIMEOUT_MS;
          const streamTimeoutMs = Math.min(
            streamPerAttemptCap,
            Math.max(1200, remainingMs)
          );
          let streamDeadlineAt = Date.now() + streamTimeoutMs;
          let extendedStreamDeadline = false;
          const streamController = new AbortController();
          let streamTimer: ReturnType<typeof setTimeout> = setTimeout(() => {
            streamController.abort();
          }, streamTimeoutMs);

          const isPureGreeting = intentClass.intent === 'greeting';
          const configPayload = buildGeminiGenerateConfig({
            model: activeModelUsed,
            systemInstruction,
            functionDeclarations: isPureGreeting ? undefined : effectiveLiveDeclarations,
            maxOutputTokens: getConfiguredMaxOutputTokens(),
            lowThinkingMode: isPureGreeting,
            disableTools: false,
            abortSignal: streamController.signal,
          });

          try {
            const asyncStream = await generateWithTimeout(
              ai!.models.generateContentStream({
                model: activeModelUsed,
                contents,
                config: configPayload,
              }),
              streamTimeoutMs
            );

            const iterator = asyncStream[Symbol.asyncIterator]();
            while (true) {
              const iterRemaining = Math.min(
                streamDeadlineAt - Date.now(),
                requestDeadlineAt - Date.now()
              );
              if (iterRemaining <= 0) {
                streamController.abort();
                throw new Error('Gemini request timeout exceeded');
              }
              const step = await generateWithTimeout(iterator.next(), iterRemaining);
              if (step.done) break;
              const chunk = step.value;

              totalPromptTokens = chunk.usageMetadata?.promptTokenCount || totalPromptTokens;
              totalOutputTokens = chunk.usageMetadata?.candidatesTokenCount || totalOutputTokens;

              const blockReason = String(
                (chunk as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason || ''
              );
              const fReason = String(chunk.candidates?.[0]?.finishReason || '');
              if (fReason) streamFinishReason = fReason;
              if (blockReason || SAFETY_BLOCK_FINISH_REASONS.has(fReason)) {
                streamSafetyBlocked = true;
                break;
              }
              if (chunk.functionCalls && chunk.functionCalls.length > 0) {
                sawToolCall = true;
                break;
              }
              const partText = chunk.text || '';
              if (partText) {
                if (!extendedStreamDeadline) {
                  extendedStreamDeadline = true;
                  const nextDeadline = Math.min(requestDeadlineAt, Date.now() + 10_000);
                  if (nextDeadline > streamDeadlineAt) {
                    streamDeadlineAt = nextDeadline;
                    clearTimeout(streamTimer);
                    streamTimer = setTimeout(() => {
                      streamController.abort();
                    }, Math.max(1500, streamDeadlineAt - Date.now()));
                  }
                }
                accumulated += partText;
                if (flushedLen === 0) {
                  accumulated = accumulated.trimStart();
                }
                if (!heldDueToRisk) {
                  const safeDelta = extractSafeStreamDelta(
                    accumulated,
                    flushedLen,
                    runtimeCtx.verifiedMonetaryAmounts
                  );
                  if (safeDelta.hold) {
                    heldDueToRisk = true;
                  } else if (safeDelta.delta) {
                    flushedLen = safeDelta.nextFlushedLen;
                    streamedRealTokens = true;
                    flushDelta(safeDelta.delta);
                  }
                }
              }
            }
          } finally {
            clearTimeout(streamTimer);
          }
          modelMs += Date.now() - streamT0;
          streamElapsedRecorded = true;
          lastFinishReason = streamFinishReason || lastFinishReason;
          if (activeModelUsed === primaryModelName && accumulated.trim()) {
            recordPrimaryModelSuccess(primaryModelName);
          }

          if (sawToolCall || streamSafetyBlocked || !accumulated.trim()) {
            // Re-run cleanly through guarded multi-round pass when tools are invoked or stream ended empty
            let passRes = {
              text: '',
              finishReason: streamFinishReason,
              safetyBlocked: streamSafetyBlocked,
            };
            if (sawToolCall) {
              passRes = await runGeminiPass();
            } else if (!streamSafetyBlocked && requestDeadlineAt - Date.now() >= 2500) {
              retryCount += 1;
              passRes = await runGeminiPass({
                maxOutputTokens: CHATBOT_BUILD_CONFIG.GEMINI_RETRY_MAX_OUTPUT_TOKENS,
                lowThinkingMode: true,
              });
            }

            if (passRes.safetyBlocked) {
              isError = true;
              isUnanswered = true;
              errorCode = 'safety_blocked';
              await executeToolIdempotently('get_business_contact', {});
              finalReply =
                replyLang === 'bn'
                  ? 'দুঃখিত, নিরাপত্তার কারণে এই অনুরোধটির উত্তর দেওয়া যাচ্ছে না। Desi Ghee সম্পর্কে জানতে অনুগ্রহ করে সরাসরি ফোন বা WhatsApp-এ যোগাযোগ করুন।'
                  : 'Sorry, I cannot answer that request due to safety policies. Please contact our support team via Phone or WhatsApp for Desi Ghee help.';
            } else if (!passRes.text) {
              const safeFallback = await runValidatedFallback('empty_stream_fallback', false);
              activePath = 'fallback';
              activeModelUsed = 'live-fallback-engine';
              finalReply = safeFallback.replyText;
              errorCode = safeFallback.errorCode;
              isUnanswered = safeFallback.isUnanswered;
            } else {
              finalReply = passRes.text;
            }
          } else {
            finalReply = accumulated.trim();
          }

          const guard = validateUnifiedReply(finalReply);
          if (!guard.passed) {
            guardCategory = guard.errorCategory || 'response_guard_blocked';
            if (requestDeadlineAt - Date.now() >= 2000) {
              retryCount += 1;
              const retryPass = await runGeminiPass({
                correctiveHint: guard.correctiveHint || guard.reason,
                lowThinkingMode: true,
              });
              if (retryPass.text && validateUnifiedReply(retryPass.text).passed) {
                finalReply = retryPass.text;
              } else {
                isUnanswered = true;
                errorCode = `response_guard_${guardCategory}`;
                await executeToolIdempotently('get_business_contact', {});
                finalReply =
                  replyLang === 'bn' ? config.fallbackMessageBn : config.fallbackMessageEn;
              }
            } else {
              isUnanswered = true;
              errorCode = `response_guard_${guardCategory}`;
              await executeToolIdempotently('get_business_contact', {});
              finalReply =
                replyLang === 'bn' ? config.fallbackMessageBn : config.fallbackMessageEn;
            }
          }
        } catch (err) {
          if (!streamElapsedRecorded) {
            modelMs += Date.now() - streamT0;
          }
          const classified = classifyGeminiError(err);
          let recoveredByFailover = false;

          const alternateModel =
            activeModelUsed !== fallbackModelName && fallbackModelCheck.supported
              ? fallbackModelName
              : activeModelUsed !== primaryModelName &&
                  primaryModelCheck.supported &&
                  primaryCooldownReason !== 'gemini_model_retired' &&
                  primaryCooldownReason !== 'gemini_permission_denied'
                ? primaryModelName
                : '';

          if (
            classified.shouldFailover &&
            alternateModel &&
            requestDeadlineAt - Date.now() >= 2000
          ) {
            try {
              if (activeModelUsed === primaryModelName) {
                recordPrimaryModelFailure(activeModelUsed, classified.code);
              }
              failoverReason = classified.code;
              activeModelUsed = alternateModel;
              const failoverRes = await invokeModelAttempt(
                alternateModel,
                contents,
                systemInstruction,
                { lowThinkingMode: true, disableTools: intentClass.intent === 'greeting' }
              );
              totalPromptTokens += failoverRes.usageMetadata?.promptTokenCount || 0;
              totalOutputTokens += failoverRes.usageMetadata?.candidatesTokenCount || 0;
              const failoverText = (failoverRes.text || '').trim();
              const failoverGuard = failoverText ? validateUnifiedReply(failoverText) : null;
              if (failoverText && failoverGuard?.passed) {
                if (alternateModel === primaryModelName) {
                  recordPrimaryModelSuccess(primaryModelName);
                }
                finalReply = failoverText;
                lastFinishReason =
                  String(failoverRes.candidates?.[0]?.finishReason || '') || lastFinishReason;
                recoveredByFailover = true;
              }
            } catch {
              // Try fast transient retry below if deadline permits
            }
          }

          if (
            !recoveredByFailover &&
            (classified.code === 'gemini_transient_error' || classified.code === 'gemini_timeout') &&
            requestDeadlineAt - Date.now() >= 3500
          ) {
            try {
              await new Promise((resolve) => setTimeout(resolve, 250));
              const retryModel = primaryModelCheck.supported ? primaryModelName : activeModelUsed;
              const retryRes = await invokeModelAttempt(
                retryModel,
                contents,
                systemInstruction,
                { lowThinkingMode: true, disableTools: intentClass.intent === 'greeting' }
              );
              totalPromptTokens += retryRes.usageMetadata?.promptTokenCount || 0;
              totalOutputTokens += retryRes.usageMetadata?.candidatesTokenCount || 0;
              const retryText = (retryRes.text || '').trim();
              const retryGuard = retryText ? validateUnifiedReply(retryText) : null;
              if (retryText && retryGuard?.passed) {
                activeModelUsed = retryModel;
                if (retryModel === primaryModelName) {
                  recordPrimaryModelSuccess(primaryModelName);
                }
                finalReply = retryText;
                lastFinishReason =
                  String(retryRes.candidates?.[0]?.finishReason || '') || lastFinishReason;
                recoveredByFailover = true;
              }
            } catch {
              // Fall through to deterministic storefront fallback below
            }
          }

          if (!recoveredByFailover) {
            activePath = 'fallback';
            activeModelUsed = 'live-fallback-engine';
            const safeFallback = await runValidatedFallback(classified.code, true);
            isError = safeFallback.isError;
            isUnanswered = safeFallback.isUnanswered;
            finalReply = safeFallback.replyText;
            errorCode = safeFallback.errorCode || classified.code;
            guardCategory = safeFallback.guardCategory || '';
          }
        }

        if (flushedLen === 0) {
          if (finalReply) {
            flushDelta(finalReply);
          }
        } else if (finalReply.startsWith(accumulated.slice(0, flushedLen))) {
          if (flushedLen < finalReply.length) {
            flushDelta(finalReply.slice(flushedLen));
          }
        } else if (finalReply) {
          // Stream recovered via tool-call pass, failover, guard retry, or fallback after partial prefix was flushed
          flushReplace(finalReply);
        }

        isUnanswered =
          isError ||
          isUnanswered ||
          detectUnansweredHeuristic(
            finalReply,
            config.fallbackMessageBn,
            config.fallbackMessageEn
          );

        if (
          !runtimeCtx.collectedProductCards &&
          !runtimeCtx.collectedOrderSummary &&
          !isError &&
          !isUnanswered &&
          intentClass.needsProductCards
        ) {
          runtimeCtx.collectedProductCards = buildProductComparisonCards(
            settings,
            activeDraft?.weight || '500g'
          );
        }

        const latencyMs = Date.now() - startedAt;
        const estimatedCostUsd = estimateGeminiCostUsd(totalPromptTokens, totalOutputTokens);
        const sessionToSave = buildInitialSessionDoc(sessionId, sessionState.session, {
          replyLang,
          explicitSwitchRequested,
          scriptPreference,
          intent: runtimeCtx.detectedIntent,
          orderDraftId: activeDraft?.draftId,
          channel,
        });

        const preassignedLogId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const persistTasks = Promise.all([
          recordPersistentDailyCost(bstDate, {
            costUsd: estimatedCostUsd,
            promptTokens: totalPromptTokens,
            outputTokens: totalOutputTokens,
            capUsd: dailyCostCapUsd,
          }).catch(() => null),
          createServerChatLog({
            preassignedLogId,
            sessionId,
            channel,
            lang: detectedInputLang,
            userMessage: lastUserMessage,
            assistantReply: finalReply,
            intent: runtimeCtx.detectedIntent,
            isUnanswered,
            isError,
            handoverRequested: runtimeCtx.handoverTriggered,
            latencyMs,
            promptTokens: totalPromptTokens,
            outputTokens: totalOutputTokens,
            estimatedCostUsd,
            errorCode,
            guardCategory,
            retryCount,
            toolCallCount,
            finishReason: lastFinishReason,
            factsVersion: facts.factsVersion,
            isTestPlayground,
            path: activePath,
            model: activeModelUsed,
            ragMs,
            modelMs,
            toolMs,
            ragSources: ragResult.sources.map((s) => `${s.sourceType}:${s.id}`).slice(0, 8),
            confidence: intentClass.confidence,
          }).catch(() => preassignedLogId),
          saveSessionAndDraft({ session: sessionToSave, draft: activeDraft }).catch(() => null),
          recordConversationTurnInBrain({
            sessionId,
            prevMemory: brainMemory,
            userMessage: lastUserMessage,
            assistantReply: finalReply,
            intent: runtimeCtx.detectedIntent,
            activeDraft,
            extractedWeight: extractedSlots.weight,
            extractedDistrict: extractedSlots.district,
            extractedArea: extractedSlots.area,
            extractedName: extractedSlots.customerName,
            extractedPayment: extractedSlots.paymentMethod,
          }).catch(() => null),
          shouldCaptureForLearningBrain({
            userMessage: lastUserMessage,
            intent: runtimeCtx.detectedIntent,
            isUnanswered,
            isError,
            guardCategory,
            noVerifiedRagMatch: ragResult.noVerifiedMatch,
          })
            ? captureQuestionForLearningBrain({
                userMessage: lastUserMessage,
                assistantReply: finalReply,
                lang: replyLang,
                intent: runtimeCtx.detectedIntent,
                isUnanswered,
                isError,
                guardCategory,
                errorCode,
                noVerifiedRagMatch: ragResult.noVerifiedMatch,
                facts,
                config,
                ai,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);

        let logId = preassignedLogId;
        if (isTestMode) {
          const [, savedLogId] = await persistTasks;
          logId = savedLogId || preassignedLogId;
        } else {
          await scheduleAfterResponse(async () => {
            await persistTasks.catch(() => {});
          });
        }

        const diagnostics: ChatDiagnosticsMeta = {
          intent: runtimeCtx.detectedIntent,
          confidence: intentClass.confidence,
          model: activeModelUsed,
          path: activePath,
          toolsUsed,
          sources: ragResult.sources,
          guardStatus: guardCategory || 'passed',
          ragMs,
          modelMs,
          toolMs,
          totalMs: latencyMs,
          promptTokens: totalPromptTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd,
          streamedRealTokens,
          factsVersion: facts.factsVersion,
        };

        const signedTtsStream = tryCreateSignedTtsToken({
          sessionId,
          text: finalReply,
        });

        safeEnqueue(
          encoder.encode(
            encodeMetaEvent({
              text: finalReply,
              actions: runtimeCtx.collectedActions,
              orderSummary: runtimeCtx.collectedOrderSummary,
              orderManageProposal: runtimeCtx.collectedOrderManageProposal,
              productCards: runtimeCtx.collectedProductCards,
              trackingCard: runtimeCtx.collectedTrackingCard,
              suggestedReplies: buildContextualSuggestedReplies(
                intentClass.intent,
                replyLang,
                activeDraft
              ),
              sources: ragResult.sources,
              diagnostics,
              logId,
              ttsToken: signedTtsStream.ok ? signedTtsStream.token : '',
              lockedLang: sessionToSave.lockedLang,
              intent: runtimeCtx.detectedIntent,
              path: activePath,
              model: activeModelUsed,
              isError,
              errorCode,
              factsVersion: facts.factsVersion,
            })
          )
        );
        safeEnqueue(encoder.encode(`${JSON.stringify({ type: 'done' })}\n`));
        safeClose();
      },
    });

    const headers = new Headers({
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    if (rateCheck.setCookieHeader) {
      headers.append('Set-Cookie', rateCheck.setCookieHeader);
    }
    headers.append('Set-Cookie', sessionCookieHeader);
    return new Response(stream, { status: 200, headers });
  }

  // Guarded execution path (pricing, stock, order, tracking, complaint, mixed, or stream=false)
  try {
    let passResult = await runGeminiPass();

    if (
      !passResult.safetyBlocked &&
      (!passResult.text || passResult.finishReason === 'MAX_TOKENS') &&
      requestDeadlineAt - Date.now() >= 2000
    ) {
      retryCount += 1;
      passResult = await runGeminiPass({
        maxOutputTokens: CHATBOT_BUILD_CONFIG.GEMINI_RETRY_MAX_OUTPUT_TOKENS,
        lowThinkingMode: true,
        correctiveHint:
          'Provide a concise, complete final answer to the customer right now using only verified Desi Ghee facts.',
      });
    }

    if (passResult.safetyBlocked) {
      isError = true;
      isUnanswered = true;
      errorCode = 'safety_blocked';
      await executeToolIdempotently('get_business_contact', {});
      finalReply =
        replyLang === 'bn'
          ? 'দুঃখিত, নিরাপত্তার কারণে এই অনুরোধটির উত্তর দেওয়া যাচ্ছে না। Desi Ghee সম্পর্কে জানতে অনুগ্রহ করে সরাসরি ফোন বা WhatsApp-এ যোগাযোগ করুন।'
          : 'Sorry, I cannot answer that request due to safety policies. Please contact our support team via Phone or WhatsApp for Desi Ghee help.';
    } else if (!passResult.text) {
      if (passResult.finishReason === 'MAX_TOKENS') {
        isError = true;
        isUnanswered = true;
        errorCode = 'max_tokens_exhausted';
        await executeToolIdempotently('get_business_contact', {});
        finalReply =
          replyLang === 'bn'
            ? 'দুঃখিত, এই মুহূর্তে পুরো উত্তরটি তৈরি করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন অথবা নিচের ফোন বা WhatsApp-এ যোগাযোগ করুন।'
            : 'Sorry, I could not finish generating that reply right now. Please try again or reach our team via Phone or WhatsApp below.';
      } else {
        activePath = 'fallback';
        activeModelUsed = 'live-fallback-engine';
        const safeFallback = await runValidatedFallback('empty_reply_fallback', false);
        isError = safeFallback.isError;
        isUnanswered = safeFallback.isUnanswered;
        finalReply = safeFallback.replyText;
        errorCode = safeFallback.errorCode || 'empty_reply_fallback';
        guardCategory = safeFallback.guardCategory || '';
      }
    } else {
      finalReply = passResult.text;

      // 6. MANDATORY PRE-SEND RESPONSE GUARD VALIDATION
      const guard = validateUnifiedReply(finalReply);
      if (!guard.passed) {
        guardCategory = guard.errorCategory || 'response_guard_blocked';
        const canRetryGuard = requestDeadlineAt - Date.now() >= 2000;
        let resolvedGuard = guard;
        let candidateReply = finalReply;

        if (canRetryGuard) {
          retryCount += 1;
          const retryPass = await runGeminiPass({
            correctiveHint: guard.correctiveHint || guard.reason,
            lowThinkingMode: true,
          });
          if (retryPass.text) {
            candidateReply = retryPass.text;
            resolvedGuard = validateUnifiedReply(candidateReply);
          }
        }

        if (resolvedGuard.passed) {
          finalReply = candidateReply;
        } else {
          guardCategory = resolvedGuard.errorCategory || guardCategory;
          if (runtimeCtx.collectedOrderSummary) {
            errorCode = `response_guard_${guardCategory}`;
            finalReply =
              replyLang === 'bn'
                ? 'আপনার অর্ডার সারাংশ তৈরি হয়েছে। অনুগ্রহ করে নিচের Order Summary কার্ডটি যাচাই করে **অর্ডার কনফার্ম করুন / Confirm Order** বাটনে ক্লিক করুন, অথবা পরিবর্তনের জন্য **Edit** চাপুন।'
                : 'Your Order Summary is ready below. Please review the details and click the Confirm Order button to submit, or click Edit to make changes.';
          } else {
            errorCode = `response_guard_${guardCategory}`;
            isUnanswered = true;
            await executeToolIdempotently('get_business_contact', {});
            finalReply =
              replyLang === 'bn'
                ? config.fallbackMessageBn ||
                  'দুঃখিত, এই তথ্যটা আমার কাছে নেই। সঠিক তথ্যের জন্য আমাদের কাস্টমার সাপোর্টের সঙ্গে যোগাযোগ করতে পারেন।'
                : config.fallbackMessageEn ||
                  "Sorry, I don't have verified information about that. Please contact our customer support team.";
          }
        }
      }
    }
  } catch (err) {
    activePath = 'fallback';
    activeModelUsed = 'live-fallback-engine';
    const classified = classifyGeminiError(err);
    const safeFallback = await runValidatedFallback(classified.code, true);
    isError = safeFallback.isError;
    isUnanswered = safeFallback.isUnanswered;
    finalReply = safeFallback.replyText;
    errorCode = safeFallback.errorCode || classified.code;
    if (safeFallback.guardCategory) {
      guardCategory = safeFallback.guardCategory;
    }
  }

  if (runtimeCtx.errorCode && !errorCode) {
    errorCode = runtimeCtx.errorCode;
  }

  isUnanswered =
    isError ||
    isUnanswered ||
    detectUnansweredHeuristic(
      finalReply,
      config.fallbackMessageBn,
      config.fallbackMessageEn
    );

  // Attach interactive comparison product cards when helpful and no order summary is already shown
  if (
    !runtimeCtx.collectedProductCards &&
    !runtimeCtx.collectedOrderSummary &&
    !isError &&
    !isUnanswered &&
    intentClass.needsProductCards
  ) {
    runtimeCtx.collectedProductCards = buildProductComparisonCards(
      settings,
      activeDraft?.weight || '500g'
    );
  }

  const latencyMs = Date.now() - startedAt;
  const estimatedCostUsd = estimateGeminiCostUsd(totalPromptTokens, totalOutputTokens);
  const sessionToSave = buildInitialSessionDoc(sessionId, sessionState.session, {
    replyLang,
    explicitSwitchRequested,
    scriptPreference,
    intent: runtimeCtx.detectedIntent,
    orderDraftId: activeDraft?.draftId,
    channel,
  });

  const preassignedLogId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const persistTasks = Promise.all([
    recordPersistentDailyCost(bstDate, {
      costUsd: estimatedCostUsd,
      promptTokens: totalPromptTokens,
      outputTokens: totalOutputTokens,
      capUsd: dailyCostCapUsd,
    }).catch(() => null),
    createServerChatLog({
      preassignedLogId,
      sessionId,
      channel,
      lang: detectedInputLang,
      userMessage: lastUserMessage,
      assistantReply: finalReply,
      intent: runtimeCtx.detectedIntent,
      isUnanswered,
      isError,
      handoverRequested: runtimeCtx.handoverTriggered,
      latencyMs,
      promptTokens: totalPromptTokens,
      outputTokens: totalOutputTokens,
      estimatedCostUsd,
      errorCode,
      guardCategory,
      retryCount,
      toolCallCount,
      finishReason: lastFinishReason,
      factsVersion: facts.factsVersion,
      isTestPlayground,
      path: activePath,
      model: activeModelUsed,
      ragMs,
      modelMs,
      toolMs,
      ragSources: ragResult.sources.map((s) => `${s.sourceType}:${s.id}`).slice(0, 8),
      confidence: intentClass.confidence,
    }).catch(() => preassignedLogId),
    saveSessionAndDraft({ session: sessionToSave, draft: activeDraft }).catch(() => null),
    recordConversationTurnInBrain({
      sessionId,
      prevMemory: brainMemory,
      userMessage: lastUserMessage,
      assistantReply: finalReply,
      intent: runtimeCtx.detectedIntent,
      activeDraft,
      extractedWeight: extractedSlots.weight,
      extractedDistrict: extractedSlots.district,
      extractedArea: extractedSlots.area,
      extractedName: extractedSlots.customerName,
      extractedPayment: extractedSlots.paymentMethod,
    }).catch(() => null),
    shouldCaptureForLearningBrain({
      userMessage: lastUserMessage,
      intent: runtimeCtx.detectedIntent,
      isUnanswered,
      isError,
      guardCategory,
      noVerifiedRagMatch: ragResult.noVerifiedMatch,
    })
      ? captureQuestionForLearningBrain({
          userMessage: lastUserMessage,
          assistantReply: finalReply,
          lang: replyLang,
          intent: runtimeCtx.detectedIntent,
          isUnanswered,
          isError,
          guardCategory,
          errorCode,
          noVerifiedRagMatch: ragResult.noVerifiedMatch,
          facts,
          config,
          ai,
        }).catch(() => null)
      : Promise.resolve(null),
  ]);

  let logId = preassignedLogId;
  if (isTestMode) {
    const [, savedLogId] = await persistTasks;
    logId = savedLogId || preassignedLogId;
  } else {
    await scheduleAfterResponse(async () => {
      await persistTasks.catch(() => {});
    });
  }

  const diagnostics: ChatDiagnosticsMeta = {
    intent: runtimeCtx.detectedIntent,
    confidence: intentClass.confidence,
    model: activeModelUsed,
    path: activePath,
    toolsUsed,
    sources: ragResult.sources,
    guardStatus: guardCategory || 'passed',
    ragMs,
    modelMs,
    toolMs,
    totalMs: latencyMs,
    promptTokens: totalPromptTokens,
    outputTokens: totalOutputTokens,
    estimatedCostUsd,
    streamedRealTokens,
    factsVersion: facts.factsVersion,
  };

  console.info(
    JSON.stringify({
      event: 'chatbot_timing',
      path: activePath,
      model: activeModelUsed,
      intent: runtimeCtx.detectedIntent,
      confidence: intentClass.confidence,
      ragMs,
      modelMs,
      toolMs,
      totalMs: latencyMs,
      retryCount,
      toolCallCount,
      failoverReason: failoverReason ? normalizeFailoverTag(failoverReason) : null,
      guardCategory: guardCategory || null,
      factsVersion: facts.factsVersion,
    })
  );

  const signedTtsReply = tryCreateSignedTtsToken({
    sessionId,
    text: finalReply,
  });

  return ndjsonReply(
    {
      text: finalReply,
      actions: runtimeCtx.collectedActions,
      orderSummary: runtimeCtx.collectedOrderSummary,
      orderManageProposal: runtimeCtx.collectedOrderManageProposal,
      productCards: runtimeCtx.collectedProductCards,
      trackingCard: runtimeCtx.collectedTrackingCard,
      suggestedReplies: buildContextualSuggestedReplies(
        intentClass.intent,
        replyLang,
        activeDraft
      ),
      sources: ragResult.sources,
      diagnostics,
      logId,
      ttsToken: signedTtsReply.ok ? signedTtsReply.token : '',
      lockedLang: sessionToSave.lockedLang,
      intent: runtimeCtx.detectedIntent,
      path: activePath,
      model: activeModelUsed,
      isError,
      errorCode,
      factsVersion: facts.factsVersion,
    },
    [rateCheck.setCookieHeader, sessionCookieHeader]
  );
}
