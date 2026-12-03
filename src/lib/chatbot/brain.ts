import { createHash } from 'crypto';
import type { GoogleGenAI } from '@google/genai';
import { convertBanglaDigitsToEnglish, maskSensitivePii, normalizeWeight } from './domain-guard';
import { expandQueryTokens, normalizeBanglaAndBanglishToken } from './security';
import type { StoreFactsSnapshot } from './storeFacts';
import type { ChatbotConfigDoc, OrderDraftDoc } from './types';

export interface BrainHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
  atIso: string;
}

export interface ChatBrainMemory {
  sessionId: string;
  customerName?: string;
  preferredWeight?: '500g' | '1kg';
  preferredDistrict?: string;
  preferredArea?: string;
  paymentPreference?: 'cod' | 'bkash' | 'nagad';
  topicsAsked: string[];
  factsRemembered: string[];
  rollingSummary: string;
  recentHistory: BrainHistoryTurn[];
  turnCount: number;
  updatedAtIso: string;
}

export type LearningBrainStatus = 'pending' | 'approved' | 'dismissed';

export interface LearningBrainItem {
  id: string;
  signature: string;
  canonicalQuestion: string;
  questionVariants: string[];
  lang: 'bn' | 'en' | 'both';
  detectedIntent: string;
  askCount: number;
  negativeFeedbackCount: number;
  status: LearningBrainStatus;
  draftAnswerBn: string;
  draftAnswerEn: string;
  suggestedKeywords: string[];
  draftConfidence: number;
  approvedFaqId?: string;
  lastBotReply?: string;
  lastErrorCode?: string;
  createdAtIso: string;
  updatedAtIso: string;
  lastAskedAtIso: string;
}

const ANAPHORIC_FOLLOWUP_RX =
  /^(\s*(এটা|এটার|এটির|ওটা|ওটার|সেটা|সেটার|এইটা|এখানে|ওখানে|সেখানে|তাতে|কয়দিন|কবে|কত\s*লাগবে|চার্জ\s*কত|দাম\s*কত|স্টক\s*আছে|this|that|it|its|there|here|how\s*much|what\s*about|and\s*delivery|deliver\s*there|eta|etar|ota|otar|okhane|kotodin)\b)/i;

const CONTEXT_FOLLOWUP_TRIGGER_RX =
  /(এটা|এটার|এটির|ওটা|ওটার|সেটা|সেটার|এইটা|ওখানে|সেখানে|this\s*one|that\s*one|\bit\b|\bits\b|\bthere\b|etar|otar|okhane)/i;

/**
 * Enriches short/anaphoric follow-up questions ("এটার দাম কত?", "ওখানে চার্জ কত?")
 * with recent conversation memory and active draft context so search/fallback understands them.
 */
export function rewriteQueryWithBrainContext(params: {
  query: string;
  recentMessages?: { role: 'user' | 'assistant'; text: string }[];
  memory?: ChatBrainMemory | null;
  activeDraft?: OrderDraftDoc | null;
}): string {
  const clean = String(params.query || '').trim();
  if (!clean) return clean;

  const explicitWeight = normalizeWeight(clean);
  const hints: string[] = [];

  const needsContext =
    CONTEXT_FOLLOWUP_TRIGGER_RX.test(clean) ||
    ANAPHORIC_FOLLOWUP_RX.test(clean) ||
    clean.split(/\s+/).length <= 4;

  if (!needsContext) {
    return clean;
  }

  const knownWeight = explicitWeight || params.activeDraft?.weight || params.memory?.preferredWeight;
  if (!explicitWeight && knownWeight) {
    hints.push(knownWeight);
  }

  const knownDistrict = params.activeDraft?.district || params.memory?.preferredDistrict;
  const knownArea = params.activeDraft?.area || params.memory?.preferredArea;
  if (
    knownDistrict &&
    !clean.toLowerCase().includes(knownDistrict.toLowerCase()) &&
    /(delivery|shipping|charge|fee|days|time|চার্জ|ডেলিভারি|কবে|কতদিন|কোথায়|ওখানে|সেখানে|there)/i.test(
      clean
    )
  ) {
    hints.push(knownArea ? `${knownArea} ${knownDistrict}` : knownDistrict);
  }

  // Also grab key topic terms from the immediately preceding user turn if still short
  const prevUserMsgs = (params.recentMessages || [])
    .slice(0, -1)
    .filter((m) => m.role === 'user')
    .slice(-2);
  if (prevUserMsgs.length > 0 && clean.split(/\s+/).length <= 5) {
    const prevTokens = expandQueryTokens(prevUserMsgs[prevUserMsgs.length - 1].text)
      .filter((t) => t.length >= 3)
      .slice(0, 4);
    for (const tok of prevTokens) {
      if (!clean.toLowerCase().includes(tok.toLowerCase()) && !hints.includes(tok)) {
        hints.push(tok);
      }
    }
  }

  if (hints.length === 0) return clean;
  return `${clean} (${hints.join(' ')})`.slice(0, 800);
}

export function createEmptyBrainMemory(sessionId: string): ChatBrainMemory {
  return {
    sessionId: sessionId.slice(0, 64),
    topicsAsked: [],
    factsRemembered: [],
    rollingSummary: '',
    recentHistory: [],
    turnCount: 0,
    updatedAtIso: new Date().toISOString(),
  };
}

function appendUniqueLimited(list: string[], item: string, maxItems: number): string[] {
  const clean = item.trim();
  if (!clean) return list;
  const filtered = list.filter((x) => x.toLowerCase() !== clean.toLowerCase());
  filtered.push(clean);
  return filtered.slice(-maxItems);
}

function summarizeTurnsCompact(turns: BrainHistoryTurn[]): string {
  const parts: string[] = [];
  for (const t of turns) {
    const label = t.role === 'user' ? 'User' : 'Bot';
    const compact = t.text.replace(/\s+/g, ' ').trim().slice(0, 110);
    if (compact) parts.push(`${label}: ${compact}`);
  }
  return parts.join(' | ').slice(0, 880);
}

/**
 * Updates long-term per-session Memory Brain deterministically in 0ms.
 * Compresses overflow turns into `rollingSummary` so early facts are never lost.
 */
export function updateBrainMemoryTurn(
  prev: ChatBrainMemory | null,
  turn: {
    sessionId: string;
    userMessage: string;
    assistantReply: string;
    intent: string;
    activeDraft?: OrderDraftDoc | null;
    extractedWeight?: '500g' | '1kg' | null;
    extractedDistrict?: string;
    extractedArea?: string;
    extractedName?: string;
    extractedPayment?: 'cod' | 'bkash' | 'nagad';
  }
): ChatBrainMemory {
  const nowIso = new Date().toISOString();
  const base: ChatBrainMemory = prev
    ? {
        ...prev,
        topicsAsked: [...(prev.topicsAsked || [])],
        factsRemembered: [...(prev.factsRemembered || [])],
        recentHistory: [...(prev.recentHistory || [])],
      }
    : createEmptyBrainMemory(turn.sessionId);

  const safeUserText = maskSensitivePii(turn.userMessage).replace(/\s+/g, ' ').trim().slice(0, 400);
  const safeBotText = maskSensitivePii(turn.assistantReply).replace(/\s+/g, ' ').trim().slice(0, 500);

  if (turn.extractedName || turn.activeDraft?.customerName) {
    base.customerName = (turn.extractedName || turn.activeDraft?.customerName || '').slice(0, 80);
    base.factsRemembered = appendUniqueLimited(
      base.factsRemembered,
      `Customer name: ${base.customerName}`,
      14
    );
  }

  const weight = turn.extractedWeight || turn.activeDraft?.weight;
  if (weight) {
    base.preferredWeight = weight;
    base.factsRemembered = appendUniqueLimited(
      base.factsRemembered,
      `Preferred/discussed jar size: ${weight}`,
      14
    );
  }

  const district = turn.extractedDistrict || turn.activeDraft?.district;
  const area = turn.extractedArea || turn.activeDraft?.area;
  if (district) {
    base.preferredDistrict = district;
    base.preferredArea = area || base.preferredArea;
    base.factsRemembered = appendUniqueLimited(
      base.factsRemembered,
      area ? `Delivery location mentioned: ${area}, ${district}` : `Delivery district mentioned: ${district}`,
      14
    );
  }

  const pay = turn.extractedPayment || turn.activeDraft?.paymentMethod;
  if (pay) {
    base.paymentPreference = pay;
    base.factsRemembered = appendUniqueLimited(
      base.factsRemembered,
      `Preferred payment method: ${pay.toUpperCase()}`,
      14
    );
  }

  if (turn.intent && !['greeting', 'off_topic_refusal'].includes(turn.intent)) {
    base.topicsAsked = appendUniqueLimited(base.topicsAsked, turn.intent, 12);
  }

  if (safeUserText && safeUserText.length >= 8 && !/^(ok|yes|হ্যাঁ|ধন্যবাদ|thanks)$/i.test(safeUserText)) {
    const topicHint = safeUserText.slice(0, 120);
    base.factsRemembered = appendUniqueLimited(
      base.factsRemembered,
      `Asked (${turn.intent || 'general'}): "${topicHint}"`,
      14
    );
  }

  if (safeUserText) {
    base.recentHistory.push({ role: 'user', text: safeUserText, atIso: nowIso });
  }
  if (safeBotText) {
    base.recentHistory.push({ role: 'assistant', text: safeBotText, atIso: nowIso });
  }

  const MAX_SERVER_RECENT_TURNS = 24;
  if (base.recentHistory.length > MAX_SERVER_RECENT_TURNS) {
    const overflow = base.recentHistory.slice(0, base.recentHistory.length - MAX_SERVER_RECENT_TURNS);
    base.recentHistory = base.recentHistory.slice(-MAX_SERVER_RECENT_TURNS);
    const overflowSummary = summarizeTurnsCompact(overflow);
    if (overflowSummary) {
      base.rollingSummary = base.rollingSummary
        ? `${base.rollingSummary} || ${overflowSummary}`.slice(-880)
        : overflowSummary;
    }
  } else if (!base.rollingSummary && base.recentHistory.length >= 6) {
    base.rollingSummary = summarizeTurnsCompact(base.recentHistory.slice(0, -4));
  }

  base.turnCount = (base.turnCount || 0) + 1;
  base.updatedAtIso = nowIso;
  return base;
}

export function buildMemoryBrainPromptContext(memory?: ChatBrainMemory | null): string {
  if (!memory) return '';
  const lines: string[] = [];
  if (memory.customerName) lines.push(`- Customer Name: ${memory.customerName}`);
  if (memory.preferredWeight) lines.push(`- Last Discussed Jar Size: ${memory.preferredWeight}`);
  if (memory.preferredDistrict) {
    lines.push(
      `- Customer Location: ${memory.preferredArea ? `${memory.preferredArea}, ` : ''}${memory.preferredDistrict}`
    );
  }
  if (memory.paymentPreference) {
    lines.push(`- Payment Preference: ${memory.paymentPreference.toUpperCase()}`);
  }
  if (memory.topicsAsked && memory.topicsAsked.length > 0) {
    lines.push(`- Topics Discussed So Far: ${memory.topicsAsked.join(', ')}`);
  }
  if (memory.factsRemembered && memory.factsRemembered.length > 0) {
    lines.push(`- Remembered Facts:\n  ${memory.factsRemembered.slice(-8).join('\n  ')}`);
  }
  if (memory.rollingSummary) {
    lines.push(`- Earlier Conversation Summary: ${memory.rollingSummary}`);
  }
  if (lines.length === 0) return '';
  return lines.join('\n');
}

/**
 * Normalizes a customer question into a stable clustering signature so similar phrasings
 * ("diabetes rogi khete parbe?", "ডায়াবেটিস রোগী ঘি খেতে পারবে?") group into one Brain item.
 */
export function normalizeQuestionClusterKey(question: string): {
  id: string;
  signature: string;
  keywords: string[];
} {
  const clean = convertBanglaDigitsToEnglish(maskSensitivePii(question || ''))
    .replace(/\[MASKED_[A-Z_]+\]/gi, ' ')
    .replace(/(?:\+?88)?01[3-9]\*{5}\d{3}/g, ' ')
    .normalize('NFC')
    .replace(/য়/g, 'য়')
    .replace(/ড়/g, 'ড়')
    .replace(/ঢ়/g, 'ঢ়')
    .toLowerCase()
    .trim();

  const stopWords = new Set([
    'কি',
    'কী',
    'কেন',
    'কেমন',
    'কত',
    'কবে',
    'কখন',
    'আপনার',
    'আপনাদের',
    'আমার',
    'আমাদের',
    'এই',
    'সেই',
    'একটু',
    'বলুন',
    'জানতে',
    'চাই',
    'পারব',
    'পারবো',
    'হবে',
    'হয়',
    'হয়ে',
    'নাকি',
    'বা',
    'ও',
    'এবং',
    'থাকলে',
    'করলে',
    'হলে',
    'যায়',
    'যাবে',
    'খেতে',
    'খাওয়া',
    'নম্বর',
    'নাম্বার',
    'ফোন',
    'দিয়ে',
    'থেকে',
    'নিয়ে',
    'জন্য',
    'the',
    'is',
    'are',
    'can',
    'you',
    'your',
    'what',
    'how',
    'when',
    'where',
    'please',
    'tell',
    'about',
    'phone',
    'redacted',
  ]);

  const rawTokens = clean
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((raw) => raw.length >= 2 && !stopWords.has(raw))
    .map((t) => normalizeBanglaAndBanglishToken(t))
    .filter((t) => t.length >= 2 && !stopWords.has(t));

  const uniqueSorted = Array.from(new Set(rawTokens)).sort().slice(0, 8);
  const signature = uniqueSorted.join(' ') || clean.slice(0, 80);
  const id = `brn_${createHash('sha256').update(signature).digest('hex').slice(0, 16)}`;
  return {
    id,
    signature,
    keywords: Array.from(new Set([...uniqueSorted, ...expandQueryTokens(clean).slice(0, 6)])).slice(0, 12),
  };
}

export function shouldCaptureForLearningBrain(params: {
  userMessage: string;
  intent: string;
  isUnanswered: boolean;
  isError: boolean;
  guardCategory?: string;
  noVerifiedRagMatch?: boolean;
  feedbackRating?: 'up' | 'down';
}): boolean {
  const clean = String(params.userMessage || '').trim();
  if (clean.length < 6) return false;
  const blockedGuards = new Set([
    'sensitive_secret_blocked',
    'prompt_injection_blocked',
    'domain_guard_blocked',
    'typed_confirmation_guard',
  ]);
  if (params.guardCategory && blockedGuards.has(params.guardCategory)) return false;
  if (
    [
      'greeting',
      'off_topic_refusal',
      'security_credential_shield',
      'prompt_injection_blocked',
      'human_agent_active',
    ].includes(params.intent)
  ) {
    return false;
  }
  if (params.feedbackRating === 'down') return true;
  if (params.isUnanswered || params.isError) return true;
  if (params.intent === 'unknown' && params.noVerifiedRagMatch) return true;
  return false;
}

export function buildDeterministicLearningDraft(params: {
  question: string;
  lang: 'bn' | 'en';
  facts: StoreFactsSnapshot;
  config: ChatbotConfigDoc;
}): {
  draftAnswerBn: string;
  draftAnswerEn: string;
  confidence: number;
} {
  const clean = convertBanglaDigitsToEnglish(params.question || '').toLowerCase();
  const phone = params.facts.contact.phoneConfigured ? params.facts.contact.supportPhone : '';
  const supportNoteBn = phone
    ? `বিস্তারিত জানতে ${phone}-এ কল অথবা WhatsApp করতে পারেন।`
    : 'বিস্তারিত জানতে আমাদের সাপোর্ট টিমের সাথে যোগাযোগ করতে পারেন।';
  const supportNoteEn = phone
    ? `For verified assistance, please contact ${phone} or message us on WhatsApp.`
    : 'Please contact our support team for verified assistance.';

  if (/(health|sugar|diabetes|cholest|heart|pregnant|baby|child|ডায়াবেটিস|ডায়াবেটিস|হৃদরোগ|বাচ্চা|শিশু|গর্ভবতী|স্বাস্থ্য)/i.test(clean)) {
    return {
      draftAnswerBn: `আমাদের দেশী ঘি প্রাকৃতিকভাবে খাঁটি দুধের ক্রিম থেকে তৈরি (কোনো চিকিৎসাজনিত দাবি ছাড়াই)। স্বাস্থ্য বা ডায়েট সংক্রান্ত নির্দিষ্ট পরামর্শের জন্য অনুগ্রহ করে আপনার চিকিৎসকের পরামর্শ নিন। ${supportNoteBn}`,
      draftAnswerEn: `Deshi Gee is traditionally clarified pure cow milkfat ghee (without any medical claims). For specific health or dietary advice, please consult a qualified physician. ${supportNoteEn}`,
      confidence: 0.65,
    };
  }

  return {
    draftAnswerBn: `[অ্যাডমিন যাচাই প্রয়োজন] ক্রেতার প্রশ্ন: "${maskSensitivePii(params.question).slice(0, 120)}"। অনুগ্রহ করে সঠিক উত্তরটি এখানে লিখে Approve করুন যাতে ভবিষ্যতে চ্যাটবট নিজে থেকেই উত্তর দিতে পারে।`,
    draftAnswerEn: `[Owner review required] Customer asked: "${maskSensitivePii(params.question).slice(0, 120)}". Edit and approve a verified answer here so the Chatbot Brain learns it.`,
    confidence: 0.35,
  };
}

/**
 * Uses Gemini (when API key is configured) in background to propose a safe, honest
 * bilingual draft answer for Admin review in the Brain Queue. Never writes unapproved claims.
 */
export async function synthesizeBrainDraftWithGemini(params: {
  ai: GoogleGenAI | null;
  question: string;
  facts: StoreFactsSnapshot;
  config: ChatbotConfigDoc;
}): Promise<{ draftAnswerBn?: string; draftAnswerEn?: string; suggestedKeywords?: string[]; confidence?: number } | null> {
  if (!params.ai || typeof params.ai.models?.generateContent !== 'function') return null;

  try {
    const prompt = [
      'You are helping an e-commerce store owner train their Deshi Gee (Pabna Bilona Cow Ghee) chatbot brain.',
      'A customer asked a question the bot could not answer with certainty:',
      `Question: ${maskSensitivePii(params.question).slice(0, 300)}`,
      `Verified Brand Context: Product=${params.facts.productNameEn}; 500g=৳${params.facts.pricesBdt['500g']}, 1kg=৳${params.facts.pricesBdt['1kg']}; Craft=${params.config.productionMethod}; Storage=${params.config.storageInstructions}; Return=${params.facts.policies.returnPolicy}`,
      'Rules: NEVER invent prices, discounts, lab-verified/A2/organic/BSTI/medical-cure claims. If the answer requires owner confirmation, clearly mark [Review] and write a polite honest draft.',
      'Return strictly JSON with keys: draftAnswerBn, draftAnswerEn, suggestedKeywords (array of 3-6 Bangla/Banglish/EN terms), confidence (0.0 to 1.0).',
    ].join('\n');

    let timer: ReturnType<typeof setTimeout> | undefined;
    const res = await Promise.race([
      params.ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          abortSignal: AbortSignal.timeout(10_000),
          responseMimeType: 'application/json',
          maxOutputTokens: 500,
        },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('BRAIN_GEMINI_TIMEOUT')), 10_000);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    const text = (res.text || '').trim();
    if (!text) return null;
    const parsed = JSON.parse(text) as {
      draftAnswerBn?: string;
      draftAnswerEn?: string;
      suggestedKeywords?: unknown;
      confidence?: unknown;
    };
    const kw = Array.isArray(parsed.suggestedKeywords)
      ? parsed.suggestedKeywords.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
      : undefined;
    const conf = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
      ? Math.max(0, Math.min(1, parsed.confidence))
      : undefined;
    return {
      draftAnswerBn: typeof parsed.draftAnswerBn === 'string' ? parsed.draftAnswerBn.trim().slice(0, 900) : undefined,
      draftAnswerEn: typeof parsed.draftAnswerEn === 'string' ? parsed.draftAnswerEn.trim().slice(0, 900) : undefined,
      suggestedKeywords: kw,
      confidence: conf,
    };
  } catch {
    return null;
  }
}
