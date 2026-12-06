import { FieldValue } from '../db/pgDocDb';
import { GoogleGenAI } from '@google/genai';
import {
  ensureAdminSdkAdcReady,
  getAdminDb,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  buildDeterministicLearningDraft,
  createEmptyBrainMemory,
  normalizeQuestionClusterKey,
  shouldCaptureForLearningBrain,
  synthesizeBrainDraftWithGemini,
  updateBrainMemoryTurn,
  type ChatBrainMemory,
  type LearningBrainItem,
} from '../chatbot/brain';
import { maskSensitivePii } from '../chatbot/domain-guard';
import type { StoreFactsSnapshot } from '../chatbot/storeFacts';
import type { ChatbotConfigDoc, ChatbotFaqDoc, OrderDraftDoc } from '../chatbot/types';
import { isTestProcessRuntime } from './runtimeGuards';

const COL_BRAIN_MEMORY = 'chatbot_brain_memory';
const COL_LEARNING_QUEUE = 'chatbot_learning_queue';

const MEMORY_CACHE_TTL_MS = 10 * 60_000;
const LEARNING_CACHE_TTL_MS = 30_000;

const globalBrainStore = globalThis as unknown as {
  __deshiGeeBrainMemoryMap?: Map<string, { value: ChatBrainMemory; expiresAt: number }>;
  __deshiGeeLearningQueueMap?: Map<string, LearningBrainItem>;
  __deshiGeeLearningLoadedAt?: number;
};

const memoryMap: Map<string, { value: ChatBrainMemory; expiresAt: number }> =
  globalBrainStore.__deshiGeeBrainMemoryMap ??
  (globalBrainStore.__deshiGeeBrainMemoryMap = new Map());

const learningQueueMap: Map<string, LearningBrainItem> =
  globalBrainStore.__deshiGeeLearningQueueMap ??
  (globalBrainStore.__deshiGeeLearningQueueMap = new Map());

const MAX_LEARNING_QUEUE_CACHE = 400;

function cacheLearningBrainItem(item: LearningBrainItem): void {
  if (learningQueueMap.has(item.id)) {
    learningQueueMap.delete(item.id);
  }
  while (learningQueueMap.size >= MAX_LEARNING_QUEUE_CACHE) {
    const oldest = learningQueueMap.keys().next().value;
    if (!oldest) break;
    learningQueueMap.delete(oldest);
  }
  learningQueueMap.set(item.id, item);
}

export function clearChatbotBrainMemoryForTests(): void {
  if (isTestProcessRuntime()) {
    memoryMap.clear();
    learningQueueMap.clear();
    globalBrainStore.__deshiGeeLearningLoadedAt = 0;
  }
}

export function seedEmptyBrainMemoryCache(sessionId: string): void {
  if (isTestProcessRuntime()) return;
  const cleanId = String(sessionId || '').trim().slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleanId)) return;
  if (!memoryMap.has(cleanId)) {
    if (memoryMap.size > 1500) {
      const oldest = memoryMap.keys().next().value;
      if (oldest) memoryMap.delete(oldest);
    }
    memoryMap.set(cleanId, {
      value: createEmptyBrainMemory(cleanId),
      expiresAt: Date.now() + MEMORY_CACHE_TTL_MS,
    });
  }
}

export async function getSessionBrainMemory(sessionId: string): Promise<ChatBrainMemory | null> {
  const cleanId = String(sessionId || '').trim().slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleanId)) return null;

  const cached = memoryMap.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      ...cached.value,
      topicsAsked: [...cached.value.topicsAsked],
      factsRemembered: [...cached.value.factsRemembered],
      recentHistory: [...cached.value.recentHistory],
    };
  }

  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) {
    return cached ? cached.value : null;
  }

  try {
    const snap = await withAdminSdkTimeout(
      getAdminDb().collection(COL_BRAIN_MEMORY).doc(cleanId).get(),
      900
    );
    markAdminSdkAvailability(true);
    if (!snap.exists) return null;
    const raw = snap.data() as Partial<ChatBrainMemory>;
    const normalized: ChatBrainMemory = {
      ...createEmptyBrainMemory(cleanId),
      ...raw,
      sessionId: cleanId,
      topicsAsked: Array.isArray(raw.topicsAsked) ? raw.topicsAsked : [],
      factsRemembered: Array.isArray(raw.factsRemembered) ? raw.factsRemembered : [],
      recentHistory: Array.isArray(raw.recentHistory) ? raw.recentHistory : [],
    };
    memoryMap.set(cleanId, { value: normalized, expiresAt: Date.now() + MEMORY_CACHE_TTL_MS });
    return normalized;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return null;
  }
}

export async function saveSessionBrainMemory(memory: ChatBrainMemory): Promise<void> {
  const cleanId = String(memory.sessionId || '').trim().slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleanId)) return;

  if (memoryMap.size > 1500) {
    const oldest = memoryMap.keys().next().value;
    if (oldest) memoryMap.delete(oldest);
  }
  memoryMap.set(cleanId, { value: memory, expiresAt: Date.now() + MEMORY_CACHE_TTL_MS });

  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return;

  try {
    await withAdminSdkTimeout(
      getAdminDb()
        .collection(COL_BRAIN_MEMORY)
        .doc(cleanId)
        .set(
          {
            ...memory,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        ),
      1500
    );
    markAdminSdkAvailability(true);
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
  }
}

export async function deleteSessionBrainMemory(sessionId: string): Promise<void> {
  const cleanId = String(sessionId || '').trim().slice(0, 64);
  if (!cleanId) return;
  memoryMap.delete(cleanId);
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return;
  try {
    await withAdminSdkTimeout(
      getAdminDb().collection(COL_BRAIN_MEMORY).doc(cleanId).delete(),
      1000
    );
  } catch {
    // Non-blocking
  }
}

export async function recordConversationTurnInBrain(params: {
  sessionId: string;
  prevMemory: ChatBrainMemory | null;
  userMessage: string;
  assistantReply: string;
  intent: string;
  activeDraft?: OrderDraftDoc | null;
  extractedWeight?: '500g' | '1kg' | null;
  extractedDistrict?: string;
  extractedArea?: string;
  extractedName?: string;
  extractedPayment?: 'cod' | 'bkash' | 'nagad';
}): Promise<ChatBrainMemory> {
  const updated = updateBrainMemoryTurn(params.prevMemory, params);
  await saveSessionBrainMemory(updated);
  return updated;
}

export async function captureQuestionForLearningBrain(params: {
  userMessage: string;
  assistantReply: string;
  lang: 'bn' | 'en';
  intent: string;
  isUnanswered: boolean;
  isError: boolean;
  guardCategory?: string;
  errorCode?: string;
  noVerifiedRagMatch?: boolean;
  feedbackRating?: 'up' | 'down';
  facts: StoreFactsSnapshot;
  config: ChatbotConfigDoc;
  ai?: GoogleGenAI | null;
}): Promise<LearningBrainItem | null> {
  if (
    !shouldCaptureForLearningBrain({
      userMessage: params.userMessage,
      intent: params.intent,
      isUnanswered: params.isUnanswered,
      isError: params.isError,
      guardCategory: params.guardCategory,
      noVerifiedRagMatch: params.noVerifiedRagMatch,
      feedbackRating: params.feedbackRating,
    })
  ) {
    return null;
  }

  const cleanQ = maskSensitivePii(params.userMessage).replace(/\s+/g, ' ').trim().slice(0, 300);
  if (cleanQ.length < 6) return null;

  const cluster = normalizeQuestionClusterKey(cleanQ);
  const nowIso = new Date().toISOString();

  let existing = learningQueueMap.get(cluster.id) || null;
  if (!existing && !isTestProcessRuntime() && (await ensureAdminSdkAdcReady())) {
    try {
      const snap = await withAdminSdkTimeout(
        getAdminDb().collection(COL_LEARNING_QUEUE).doc(cluster.id).get(),
        900
      );
      markAdminSdkAvailability(true);
      if (snap.exists) {
        existing = snap.data() as LearningBrainItem;
      }
    } catch (err) {
      if (isAdminSdkCredentialOrIamError(err)) markAdminSdkAvailability(false);
    }
  }

  if (existing) {
    const variants = Array.from(
      new Set([...(existing.questionVariants || []), cleanQ])
    ).slice(-6);
    const updated: LearningBrainItem = {
      ...existing,
      questionVariants: variants,
      askCount: (existing.askCount || 1) + 1,
      negativeFeedbackCount:
        (existing.negativeFeedbackCount || 0) + (params.feedbackRating === 'down' ? 1 : 0),
      lastBotReply: maskSensitivePii(params.assistantReply).slice(0, 400),
      lastErrorCode: params.errorCode || existing.lastErrorCode || '',
      // Re-open if an approved item gets negative feedback
      status: params.feedbackRating === 'down' && existing.status === 'approved' ? 'pending' : existing.status,
      updatedAtIso: nowIso,
      lastAskedAtIso: nowIso,
    };
    learningQueueMap.set(cluster.id, updated);
    await persistLearningBrainItem(updated);
    return updated;
  }

  const baseDraft = buildDeterministicLearningDraft({
    question: cleanQ,
    lang: params.lang,
    facts: params.facts,
    config: params.config,
  });

  // Optionally let Gemini flash-lite propose a clean initial draft in non-test runtime
  let aiDraft: Awaited<ReturnType<typeof synthesizeBrainDraftWithGemini>> = null;
  if (!isTestProcessRuntime() && params.ai) {
    aiDraft = await synthesizeBrainDraftWithGemini({
      ai: params.ai,
      question: cleanQ,
      facts: params.facts,
      config: params.config,
    });
  }

  const newItem: LearningBrainItem = {
    id: cluster.id,
    signature: cluster.signature,
    canonicalQuestion: cleanQ,
    questionVariants: [cleanQ],
    lang: params.lang === 'bn' ? 'bn' : 'both',
    detectedIntent: params.intent || 'unknown',
    askCount: 1,
    negativeFeedbackCount: params.feedbackRating === 'down' ? 1 : 0,
    status: 'pending',
    draftAnswerBn: aiDraft?.draftAnswerBn || baseDraft.draftAnswerBn,
    draftAnswerEn: aiDraft?.draftAnswerEn || baseDraft.draftAnswerEn,
    suggestedKeywords: Array.from(
      new Set([...cluster.keywords, ...(aiDraft?.suggestedKeywords || [])])
    ).slice(0, 12),
    draftConfidence: aiDraft?.confidence ?? baseDraft.confidence,
    lastBotReply: maskSensitivePii(params.assistantReply).slice(0, 400),
    lastErrorCode: params.errorCode || '',
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    lastAskedAtIso: nowIso,
  };

  cacheLearningBrainItem(newItem);
  await persistLearningBrainItem(newItem);
  return newItem;
}

async function persistLearningBrainItem(item: LearningBrainItem): Promise<void> {
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return;
  try {
    await withAdminSdkTimeout(
      getAdminDb()
        .collection(COL_LEARNING_QUEUE)
        .doc(item.id)
        .set({ ...item, updatedAt: FieldValue.serverTimestamp() }, { merge: true }),
      1400
    );
    markAdminSdkAvailability(true);
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
  }
}

export async function listLearningBrainItems(limit = 100): Promise<LearningBrainItem[]> {
  if (
    !isTestProcessRuntime() &&
    Date.now() - (globalBrainStore.__deshiGeeLearningLoadedAt || 0) > LEARNING_CACHE_TTL_MS &&
    (await ensureAdminSdkAdcReady())
  ) {
    try {
      const snap = await withAdminSdkTimeout(
        getAdminDb().collection(COL_LEARNING_QUEUE).orderBy('lastAskedAtIso', 'desc').limit(limit).get(),
        1400
      );
      markAdminSdkAvailability(true);
      for (const doc of snap.docs) {
        const d = doc.data() as LearningBrainItem;
        cacheLearningBrainItem({ ...d, id: doc.id });
      }
      globalBrainStore.__deshiGeeLearningLoadedAt = Date.now();
    } catch (err) {
      if (isAdminSdkCredentialOrIamError(err)) {
        markAdminSdkAvailability(false);
      }
    }
  }

  return Array.from(learningQueueMap.values())
    .sort((a, b) => {
      const rank: Record<LearningBrainItem['status'], number> = { pending: 0, approved: 1, dismissed: 2 };
      const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      if (diff !== 0) return diff;
      if (b.askCount !== a.askCount) return b.askCount - a.askCount;
      return b.lastAskedAtIso.localeCompare(a.lastAskedAtIso);
    })
    .slice(0, limit);
}

/**
 * Returns approved learned items projected as ChatbotFaqDoc entries so the chatbot
 * can immediately recall Brain-approved answers even in NO_ADC / fallback setups.
 */
export function getApprovedBrainFaqsFromMemory(): ChatbotFaqDoc[] {
  const out: ChatbotFaqDoc[] = [];
  for (const item of learningQueueMap.values()) {
    if (item.status !== 'approved') continue;
    const answer = (item.draftAnswerBn || item.draftAnswerEn || '').trim();
    if (!answer) continue;
    const combinedAnswer =
      item.draftAnswerBn && item.draftAnswerEn && item.draftAnswerBn !== item.draftAnswerEn
        ? `${item.draftAnswerBn}\n\n${item.draftAnswerEn}`
        : answer;
    out.push({
      id: item.approvedFaqId || `brain_${item.id}`,
      question: [item.canonicalQuestion, ...(item.suggestedKeywords || [])].join(' ').slice(0, 290),
      answer: combinedAnswer.slice(0, 1950),
      lang: item.lang || 'both',
      category: 'Brain Learned',
      active: true,
      published: true,
    });
  }
  return out;
}

export async function approveLearningBrainItem(input: {
  id?: string;
  question: string;
  answerBn: string;
  answerEn?: string;
  keywords?: string[];
  lang?: 'bn' | 'en' | 'both';
}): Promise<{ ok: boolean; item: LearningBrainItem; faq: ChatbotFaqDoc }> {
  const nowIso = new Date().toISOString();
  const cleanQ = String(input.question || '').trim().slice(0, 300);
  const cleanBn = String(input.answerBn || '').trim().slice(0, 1500);
  const cleanEn = String(input.answerEn || '').trim().slice(0, 1500);
  const cluster = normalizeQuestionClusterKey(cleanQ);
  const itemId = input.id && /^brn_[a-f0-9]{8,32}$/.test(input.id) ? input.id : cluster.id;
  const faqId = `faq_brain_${itemId.replace(/^brn_/, '')}`;
  const combinedAnswer =
    cleanBn && cleanEn && cleanBn !== cleanEn ? `${cleanBn}\n\n${cleanEn}` : cleanBn || cleanEn;

  const faq: ChatbotFaqDoc = {
    id: faqId,
    question: cleanQ,
    answer: combinedAnswer.slice(0, 2000),
    lang: input.lang || 'both',
    category: 'Brain Learned',
    active: true,
    published: true,
  };

  const prev = learningQueueMap.get(itemId);
  const item: LearningBrainItem = {
    id: itemId,
    signature: prev?.signature || cluster.signature,
    canonicalQuestion: cleanQ,
    questionVariants: Array.from(new Set([...(prev?.questionVariants || []), cleanQ])).slice(-6),
    lang: input.lang || prev?.lang || 'both',
    detectedIntent: prev?.detectedIntent || 'product_question',
    askCount: prev?.askCount || 1,
    negativeFeedbackCount: prev?.negativeFeedbackCount || 0,
    status: 'approved',
    draftAnswerBn: cleanBn || cleanEn,
    draftAnswerEn: cleanEn || cleanBn,
    suggestedKeywords: Array.from(
      new Set([...(input.keywords || []), ...(prev?.suggestedKeywords || cluster.keywords)])
    ).slice(0, 12),
    draftConfidence: 1,
    approvedFaqId: faqId,
    lastBotReply: prev?.lastBotReply,
    lastErrorCode: prev?.lastErrorCode,
    createdAtIso: prev?.createdAtIso || nowIso,
    updatedAtIso: nowIso,
    lastAskedAtIso: prev?.lastAskedAtIso || nowIso,
  };

  cacheLearningBrainItem(item);

  if (!isTestProcessRuntime() && (await ensureAdminSdkAdcReady())) {
    try {
      const db = getAdminDb();
      await withAdminSdkTimeout(
        Promise.all([
          db.collection(COL_LEARNING_QUEUE).doc(itemId).set({
            ...item,
            updatedAt: FieldValue.serverTimestamp(),
          }),
          db.collection('chatbot_faqs').doc(faqId).set({
            question: faq.question,
            answer: faq.answer,
            lang: faq.lang,
            category: faq.category,
            active: true,
            published: true,
            updatedAt: FieldValue.serverTimestamp(),
          }),
        ]),
        1800
      );
      markAdminSdkAvailability(true);
    } catch (err) {
      if (isAdminSdkCredentialOrIamError(err)) {
        markAdminSdkAvailability(false);
      }
    }
  }

  return { ok: true, item, faq };
}

export async function dismissLearningBrainItem(id: string): Promise<boolean> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return false;
  const existing = learningQueueMap.get(cleanId);
  if (existing) {
    const updated: LearningBrainItem = {
      ...existing,
      status: 'dismissed',
      updatedAtIso: new Date().toISOString(),
    };
    cacheLearningBrainItem(updated);
    await persistLearningBrainItem(updated);
    return true;
  }
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return false;
  try {
    await withAdminSdkTimeout(
      getAdminDb()
        .collection(COL_LEARNING_QUEUE)
        .doc(cleanId)
        .set({ status: 'dismissed', updatedAtIso: new Date().toISOString(), updatedAt: FieldValue.serverTimestamp() }, { merge: true }),
      1200
    );
    return true;
  } catch {
    return false;
  }
}
