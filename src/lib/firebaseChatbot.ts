'use client';

import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatbotConfigDoc,
  type ChatbotFaqDoc,
  type ChatbotFeedbackDoc,
  type ChatbotKbDocRecord,
  type ChatbotLogRecord,
  type ChatbotSupportRequestRecord,
  type ChatbotVersionRecord,
  type FeedbackReason,
} from './chatbot/types';
import {
  resolveAssistantUiConfig,
  sanitizeAssistantBehaviours,
  type AssistantUiConfig,
} from './chatbot/assistantConfig';
import { ALLOWED_ADMIN_GEMINI_MODELS } from './chatbot/schema';
import { authedAdminFetch } from './clientAuth';

function sanitizeConfigPayload(cfg: ChatbotConfigDoc): Record<string, unknown> {
  const ui = resolveAssistantUiConfig(cfg);
  const behaviours = sanitizeAssistantBehaviours(cfg.behaviours);
  const syncedQuickBn = ui.suggestedQuestions
    .filter((q) => q.enabled)
    .map((q) => q.labelBn)
    .filter(Boolean)
    .slice(0, 8);
  const syncedQuickEn = ui.suggestedQuestions
    .filter((q) => q.enabled)
    .map((q) => q.labelEn)
    .filter(Boolean)
    .slice(0, 8);

  return {
    enabled: Boolean(cfg.enabled),
    maintenanceMode: Boolean(cfg.maintenanceMode),
    maintenanceMessageEn: String(cfg.maintenanceMessageEn || '').slice(0, 300),
    maintenanceMessageBn: String(cfg.maintenanceMessageBn || '').slice(0, 400),
    botName: (String(cfg.botName || 'Surmi').trim() || 'Surmi').slice(0, 60),
    assistantDescriptionBn: ui.assistantDescriptionBn,
    assistantDescriptionEn: ui.assistantDescriptionEn,
    onlineStatus: ui.onlineStatus,
    showOnlineIndicator: ui.showOnlineIndicator,
    showAssistantName: ui.showAssistantName,
    defaultLanguage: ui.defaultLanguage,
    avatarUrl: ui.avatarUrl,
    widgetPosition: ui.widgetPosition,
    chatWindowStyle: ui.chatWindowStyle,
    desktopAvatarSize: ui.desktopAvatarSize,
    mobileAvatarSize: ui.mobileAvatarSize,
    primaryColor: ui.primaryColor,
    backgroundColor: ui.backgroundColor,
    accentColor: ui.accentColor,
    greetingEnabled: ui.greetingEnabled,
    greetingRotation: ui.greetingRotation,
    greetingDelaySec: ui.greetingDelaySec,
    greetingIntervalSec: ui.greetingIntervalSec,
    greetingRememberDismissal: ui.greetingRememberDismissal,
    greetingMessagesBn: ui.greetingMessagesBn,
    greetingMessagesEn: ui.greetingMessagesEn,
    animations: ui.animations,
    suggestedQuestionsEnabled: ui.suggestedQuestionsEnabled,
    suggestedQuestions: ui.suggestedQuestions,
    behaviours,
    notificationSoundEnabled: ui.notificationSoundEnabled,
    notificationBadgeEnabled: ui.notificationBadgeEnabled,
    brandName: (String(cfg.brandName || 'Desi Ghee').trim() || 'Desi Ghee').slice(0, 80),
    brandIntro: String(cfg.brandIntro || '').slice(0, 800),
    brandStory: String(cfg.brandStory || '').slice(0, 2500),
    brandMission: String(cfg.brandMission || '').slice(0, 1000),
    founderInfo: String(cfg.founderInfo || '').slice(0, 1000),
    productDescription: String(cfg.productDescription || '').slice(0, 1500),
    ingredients: String(cfg.ingredients || '').slice(0, 600),
    taste: String(cfg.taste || '').slice(0, 400),
    aroma: String(cfg.aroma || '').slice(0, 400),
    texture: String(cfg.texture || '').slice(0, 400),
    productionMethod: String(cfg.productionMethod || '').slice(0, 1200),
    shelfLife: String(cfg.shelfLife || '').slice(0, 300),
    storageInstructions: String(cfg.storageInstructions || '').slice(0, 800),
    approvedClaims: String(cfg.approvedClaims || '').slice(0, 1200),
    blockedClaims: String(cfg.blockedClaims || '').slice(0, 800),
    approvedClaimsMeta: (Array.isArray(cfg.approvedClaimsMeta) ? cfg.approvedClaimsMeta : [])
      .slice(0, 20)
      .map((item) => ({
        claim: String(item?.claim || '').trim().slice(0, 200),
        evidenceNote: String(item?.evidenceNote || '').trim().slice(0, 300),
        expiresAt: String(item?.expiresAt || '').trim().slice(0, 32),
        status: (item?.status === 'draft' ? 'draft' : 'approved') as 'draft' | 'approved',
        updatedAt: String(item?.updatedAt || '').trim().slice(0, 40),
        updatedBy: String(item?.updatedBy || '').trim().slice(0, 120),
      }))
      .filter((item) => item.claim.length > 0),
    claimAuditHistory: (Array.isArray(cfg.claimAuditHistory) ? cfg.claimAuditHistory : [])
      .slice(0, 30)
      .map((entry) => ({
        timestamp: String(entry?.timestamp || '').trim().slice(0, 40),
        actor: String(entry?.actor || '').trim().slice(0, 120),
        action: String(entry?.action || '').trim().slice(0, 60),
        summary: String(entry?.summary || '').trim().slice(0, 240),
      }))
      .filter((entry) => entry.summary.length > 0),
    currentOffers: String(cfg.currentOffers || '').slice(0, 800),
    district: String(cfg.district || '').slice(0, 80),
    city: String(cfg.city || '').slice(0, 80),
    googleMapsUrl: String(cfg.googleMapsUrl || '').slice(0, 300),
    directionsUrl: String(cfg.directionsUrl || '').slice(0, 300),
    businessHours: String(cfg.businessHours || '').slice(0, 200),
    openHourBst: Math.max(0, Math.min(23, Math.round(Number(cfg.openHourBst) || 0))),
    closeHourBst: Math.max(0, Math.min(23, Math.round(Number(cfg.closeHourBst) || 0))),
    closedDays: String(cfg.closedDays || '').slice(0, 80),
    supportAvailabilityNote: String(cfg.supportAvailabilityNote || '').slice(0, 300),
    humanSupportEnabled: cfg.humanSupportEnabled !== false,
    slaStandardMinutes: Math.max(
      15,
      Math.min(1440, Math.round(Number(cfg.slaStandardMinutes ?? 120) || 120))
    ),
    slaUrgentMinutes: Math.max(
      5,
      Math.min(720, Math.round(Number(cfg.slaUrgentMinutes ?? 30) || 30))
    ),
    deliveryPolicy: String(cfg.deliveryPolicy || '').slice(0, 1200),
    returnPolicy: String(cfg.returnPolicy || '').slice(0, 1200),
    replacementPolicy: String(cfg.replacementPolicy || '').slice(0, 1200),
    otherPaymentInfo: String(cfg.otherPaymentInfo || '').slice(0, 800),
    supportInstructions: String(cfg.supportInstructions || '').slice(0, 1200),
    customInstructions: String(cfg.customInstructions || '').slice(0, 4000),
    responseTone: ['warm', 'concise', 'formal'].includes(cfg.responseTone)
      ? cfg.responseTone
      : 'warm',
    responseLength: ['short', 'balanced', 'detailed'].includes(cfg.responseLength)
      ? cfg.responseLength
      : 'short',
    languageBehavior: [
      'bangla_script',
      'auto',
      'prefer_bn',
      'prefer_en',
      'always_bn',
      'mirror',
      'customer_choice',
    ].includes(cfg.languageBehavior)
      ? cfg.languageBehavior
      : 'bangla_script',
    synonyms: Object.fromEntries(
      Object.entries(cfg.synonyms || {})
        .slice(0, 40)
        .map(([k, arr]) => [
          String(k).trim().slice(0, 40),
          (Array.isArray(arr) ? arr : [])
            .map((v) => String(v).trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 12),
        ])
        .filter(([k, arr]) => (k as string).length > 0 && (arr as string[]).length > 0)
    ),
    primaryModel: (ALLOWED_ADMIN_GEMINI_MODELS as readonly string[]).includes(
      String(cfg.primaryModel || '')
    )
      ? cfg.primaryModel
      : 'gemini-4-hydrogen',
    fallbackModel: (ALLOWED_ADMIN_GEMINI_MODELS as readonly string[]).includes(
      String(cfg.fallbackModel || '')
    )
      ? cfg.fallbackModel
      : 'gemini-3.1-flash-lite',
    fallbackMessageBn: String(cfg.fallbackMessageBn || '').slice(0, 400),
    fallbackMessageEn: String(cfg.fallbackMessageEn || '').slice(0, 400),
    welcomeMessageBn: String(cfg.welcomeMessageBn || '').slice(0, 500),
    welcomeMessageEn: String(cfg.welcomeMessageEn || '').slice(0, 500),
    quickQuestionsBn:
      syncedQuickBn.length > 0
        ? syncedQuickBn
        : (cfg.quickQuestionsBn || [])
            .map((q) => String(q).trim().slice(0, 120))
            .filter(Boolean)
            .slice(0, 8),
    quickQuestionsEn:
      syncedQuickEn.length > 0
        ? syncedQuickEn
        : (cfg.quickQuestionsEn || [])
            .map((q) => String(q).trim().slice(0, 120))
            .filter(Boolean)
            .slice(0, 8),
    retentionDays: Math.max(1, Math.min(365, Math.round(Number(cfg.retentionDays) || 90))),
    dailyRequestLimit: Math.max(
      10,
      Math.min(100000, Math.round(Number(cfg.dailyRequestLimit) || 2000))
    ),
    enableVoiceFeatures: cfg.enableVoiceFeatures === true,
    version: Math.max(1, Math.round(Number(cfg.version) || 1)),
    lastSyncStatus: String(cfg.lastSyncStatus || 'Published').slice(0, 160),
  };
}

export async function fetchPublishedChatbotConfig(): Promise<ChatbotConfigDoc> {
  try {
    const res = await fetch('/api/chatbot/public-config?ui=1', {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return DEFAULT_CHATBOT_CONFIG;
    const pub = (await res.json()) as {
      enabled?: boolean;
      botName?: string;
      welcomeMessage?: string;
      quickQuestions?: string[];
      enableVoiceFeatures?: boolean;
      ui?: Partial<AssistantUiConfig>;
    };
    const ui = resolveAssistantUiConfig({
      ...(pub.ui || {}),
      quickQuestionsBn:
        Array.isArray(pub.quickQuestions) && pub.quickQuestions.length > 0
          ? pub.quickQuestions
          : undefined,
    });
    return {
      ...DEFAULT_CHATBOT_CONFIG,
      ...ui,
      enabled: pub.enabled !== false,
      botName: pub.botName || DEFAULT_CHATBOT_CONFIG.botName,
      welcomeMessageBn: pub.welcomeMessage || DEFAULT_CHATBOT_CONFIG.welcomeMessageBn,
      welcomeMessageEn: ui.welcomeMessageEn || DEFAULT_CHATBOT_CONFIG.welcomeMessageEn,
      quickQuestionsBn:
        Array.isArray(pub.quickQuestions) && pub.quickQuestions.length > 0
          ? pub.quickQuestions
          : DEFAULT_CHATBOT_CONFIG.quickQuestionsBn,
      enableVoiceFeatures: pub.enableVoiceFeatures === true,
    };
  } catch {
    return DEFAULT_CHATBOT_CONFIG;
  }
}

export async function fetchDraftChatbotConfig(): Promise<ChatbotConfigDoc> {
  const res = await authedAdminFetch('/api/admin/chatbot-data?resource=draft');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    config?: Partial<ChatbotConfigDoc>;
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load chatbot draft config.');
  return { ...DEFAULT_CHATBOT_CONFIG, ...(data.config || {}) };
}

export async function saveDraftChatbotConfig(cfg: ChatbotConfigDoc): Promise<void> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'POST',
    body: JSON.stringify({ action: 'save_draft', payload: sanitizeConfigPayload(cfg) }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save draft chatbot config.');
}

export async function publishChatbotChanges(
  cfg: ChatbotConfigDoc,
  _adminEmail: string,
  summary: string
): Promise<number> {
  void _adminEmail;
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'POST',
    body: JSON.stringify({
      action: 'publish',
      config: cfg,
      payload: sanitizeConfigPayload(cfg),
      summary,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    version?: number;
    error?: string;
  };
  if (!res.ok || !data.ok || typeof data.version !== 'number') {
    throw new Error(data.error || 'Could not publish chatbot changes.');
  }
  return data.version;
}

export async function fetchChatbotVersions(): Promise<ChatbotVersionRecord[]> {
  const res = await authedAdminFetch('/api/admin/chatbot-data?resource=versions');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    items?: ChatbotVersionRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load versions.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchAdminChatbotFaqs(): Promise<ChatbotFaqDoc[]> {
  const res = await authedAdminFetch('/api/admin/chatbot-data?resource=faqs');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    items?: ChatbotFaqDoc[];
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load FAQs.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchPublicChatbotFaqs(): Promise<ChatbotFaqDoc[]> {
  return [];
}

export async function saveAdminChatbotFaq(faq: ChatbotFaqDoc): Promise<string> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'POST',
    body: JSON.stringify({ action: 'save_faq', faq }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
  if (!res.ok || !data.ok || !data.id) throw new Error(data.error || 'Could not save FAQ.');
  return data.id;
}

export async function deleteAdminChatbotFaq(faqId: string): Promise<void> {
  const res = await authedAdminFetch(
    `/api/admin/chatbot-data?resource=faq&id=${encodeURIComponent(faqId)}`,
    { method: 'DELETE' }
  );
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not delete FAQ.');
}

export async function fetchAdminChatbotKbDocs(): Promise<ChatbotKbDocRecord[]> {
  const res = await authedAdminFetch('/api/admin/chatbot-data?resource=kb_docs');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    items?: ChatbotKbDocRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load knowledge docs.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function saveAdminChatbotKbDoc(docItem: ChatbotKbDocRecord): Promise<string> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'POST',
    body: JSON.stringify({ action: 'save_kb_doc', doc: docItem }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
  if (!res.ok || !data.ok || !data.id) throw new Error(data.error || 'Could not save knowledge doc.');
  return data.id;
}

export async function deleteAdminChatbotKbDoc(docId: string): Promise<void> {
  const res = await authedAdminFetch(
    `/api/admin/chatbot-data?resource=kb_doc&id=${encodeURIComponent(docId)}`,
    { method: 'DELETE' }
  );
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not delete knowledge doc.');
}

export const ADMIN_LIST_PAGE = { logs: 300, tickets: 500, feedback: 200 } as const;

export async function fetchAdminChatbotLogs(
  max: number = ADMIN_LIST_PAGE.logs
): Promise<ChatbotLogRecord[]> {
  const res = await authedAdminFetch(`/api/admin/chatbot-data?resource=logs&limit=${max}`);
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    items?: ChatbotLogRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load chatbot logs.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function markChatbotLogResolved(logId: string, resolved: boolean): Promise<void> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'PATCH',
    body: JSON.stringify({ action: 'resolve_log', id: logId, resolved }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not update log.');
}

export async function deleteChatbotLogEntry(logId: string): Promise<void> {
  const res = await authedAdminFetch(
    `/api/admin/chatbot-data?resource=log&id=${encodeURIComponent(logId)}`,
    { method: 'DELETE' }
  );
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not delete log.');
}

export async function fetchAdminSupportRequests(
  max: number = ADMIN_LIST_PAGE.tickets
): Promise<ChatbotSupportRequestRecord[]> {
  const res = await authedAdminFetch(
    `/api/admin/chatbot-data?resource=support_requests&limit=${max}`
  );
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    items?: ChatbotSupportRequestRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load support requests.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function updateSupportRequestStatus(
  reqId: string,
  status: 'open' | 'contacted' | 'resolved'
): Promise<void> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'PATCH',
    body: JSON.stringify({ action: 'update_support_status', id: reqId, status }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not update support request.');
}

export async function fetchAdminChatbotFeedback(
  max: number = ADMIN_LIST_PAGE.feedback
): Promise<ChatbotFeedbackDoc[]> {
  const res = await authedAdminFetch(`/api/admin/chatbot-data?resource=feedback&limit=${max}`);
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    items?: ChatbotFeedbackDoc[];
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load feedback.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function resolveChatbotFeedback(feedbackId: string, resolved: boolean): Promise<void> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'PATCH',
    body: JSON.stringify({ action: 'resolve_feedback', id: feedbackId, resolved }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not resolve feedback.');
}

export async function updateChatbotLogFeedback(
  logId: string,
  feedback: 'up' | 'down' | '',
  feedbackReason: FeedbackReason = ''
): Promise<void> {
  const res = await authedAdminFetch('/api/admin/chatbot-data', {
    method: 'PATCH',
    body: JSON.stringify({
      action: 'update_log_feedback',
      id: logId,
      feedback,
      feedbackReason,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || 'Could not update log feedback.');
}
