import type { ChatbotConfigDoc } from './types';

export type AssistantOnlineStatus = 'online' | 'away' | 'offline';
export type WidgetPosition = 'bottom-right' | 'bottom-left';
export type AnimationIntensity = 'subtle' | 'normal';
export type ChatWindowStyle = 'warm' | 'crisp';

export interface AssistantAnimationsConfig {
  enabled: boolean;
  idle: boolean;
  greeting: boolean;
  thinking: boolean;
  speaking: boolean;
  notification: boolean;
  intensity: AnimationIntensity;
}

export interface AssistantBehavioursConfig {
  welcome: boolean;
  helpful: boolean;
  curious: boolean;
  productExpert: boolean;
  salesAssistant: boolean;
  customerSupport: boolean;
  friendly: boolean;
}

export interface AssistantSuggestedQuestionItem {
  id: string;
  labelBn: string;
  labelEn: string;
  enabled: boolean;
}

export interface AssistantUiConfig {
  assistantDescriptionBn: string;
  assistantDescriptionEn: string;
  onlineStatus: AssistantOnlineStatus;
  showOnlineIndicator: boolean;
  showAssistantName: boolean;
  avatarUrl: string;
  widgetPosition: WidgetPosition;
  chatWindowStyle: ChatWindowStyle;
  desktopAvatarSize: number;
  mobileAvatarSize: number;
  primaryColor: string;
  backgroundColor: string;
  accentColor: string;
  greetingEnabled: boolean;
  greetingRotation: boolean;
  greetingDelaySec: number;
  greetingIntervalSec: number;
  greetingRememberDismissal: boolean;
  greetingMessagesBn: string[];
  greetingMessagesEn: string[];
  animations: AssistantAnimationsConfig;
  suggestedQuestionsEnabled: boolean;
  suggestedQuestions: AssistantSuggestedQuestionItem[];
  notificationSoundEnabled: boolean;
  notificationBadgeEnabled: boolean;
  welcomeMessageEn: string;
  defaultLanguage: 'bn' | 'en';
}

export const DEFAULT_SURMI_AVATAR_URL = '/assets/images/fresh/surmi-assistant-avatar.webp';

export const DEFAULT_GREETING_MESSAGES_BN: string[] = [
  'আসসালামু আলাইকুম! আমি এখানে আছি। 😊',
  'আমাদের খাঁটি দেশি ঘি সম্পর্কে কিছু জানতে চান?',
  'ঘি কীভাবে তৈরি হয় জানতে চাইলে আমাকে জিজ্ঞেস করতে পারেন।',
  'আপনার জন্য সঠিক প্যাকেজটি খুঁজে দিতে পারি!',
  'ডেলিভারি বা অর্ডার সম্পর্কে কোনো প্রশ্ন আছে?',
  'পাবনার ঐতিহ্যবাহী বিলোনার খাঁটি গাওয়া ঘি সম্পর্কে জানুন।',
  'Cash on Delivery ও হোম ডেলিভারি সুবিধা রয়েছে!',
  'আমি আপনাকে সাহায্য করতে প্রস্তুত!',
  'আমাদের ঘি সম্পর্কে কিছু জানতে চাইলে নির্দ্বিধায় জিজ্ঞেস করুন।',
];

export const DEFAULT_GREETING_MESSAGES_EN: string[] = [
  'Hello! I am here to help you. 😊',
  'Would you like to know about our pure Desi Ghee?',
  'Ask me how our traditional bilona ghee is made.',
  'I can help you pick the right jar size!',
  'Have any questions about delivery or ordering?',
  'Discover authentic Pabna bilona cow ghee!',
  'Cash on Delivery & home delivery are available.',
  'I am ready to assist you!',
  'Feel free to ask anything about our Desi Ghee.',
];

export const DEFAULT_SUGGESTED_QUESTIONS: AssistantSuggestedQuestionItem[] = [
  {
    id: 'sq_price',
    labelBn: 'ঘির দাম ও প্যাকেজ কত?',
    labelEn: 'What are the ghee prices and jar sizes?',
    enabled: true,
  },
  {
    id: 'sq_process',
    labelBn: 'আমাদের ঘি কীভাবে তৈরি হয়?',
    labelEn: 'How is your Desi Ghee made?',
    enabled: true,
  },
  {
    id: 'sq_purity',
    labelBn: 'ঘির উপাদান ও বিশুদ্ধতা সম্পর্কে জানতে চাই।',
    labelEn: 'Tell me about the ingredients and quality.',
    enabled: true,
  },
  {
    id: 'sq_storage',
    labelBn: 'ঘি কতদিন সংরক্ষণ করা যায়?',
    labelEn: 'How should I store the ghee?',
    enabled: true,
  },
  {
    id: 'sq_delivery',
    labelBn: 'ডেলিভারি চার্জ কত?',
    labelEn: 'What is the delivery charge?',
    enabled: true,
  },
  {
    id: 'sq_cod',
    labelBn: 'Cash on Delivery আছে কি?',
    labelEn: 'Is Cash on Delivery available?',
    enabled: true,
  },
  {
    id: 'sq_order',
    labelBn: 'কীভাবে অর্ডার করব?',
    labelEn: 'How can I place an order?',
    enabled: true,
  },
];

export const DEFAULT_ASSISTANT_ANIMATIONS: AssistantAnimationsConfig = {
  enabled: true,
  idle: true,
  greeting: true,
  thinking: true,
  speaking: true,
  notification: true,
  intensity: 'subtle',
};

export const DEFAULT_ASSISTANT_BEHAVIOURS: AssistantBehavioursConfig = {
  welcome: true,
  helpful: true,
  curious: true,
  productExpert: true,
  salesAssistant: true,
  customerSupport: true,
  friendly: true,
};

export const DEFAULT_ASSISTANT_UI_CONFIG: AssistantUiConfig = {
  assistantDescriptionBn: 'আমি এখন অনলাইনে আছি',
  assistantDescriptionEn: 'Ready to help you',
  onlineStatus: 'online',
  showOnlineIndicator: true,
  showAssistantName: true,
  avatarUrl: DEFAULT_SURMI_AVATAR_URL,
  widgetPosition: 'bottom-right',
  chatWindowStyle: 'warm',
  desktopAvatarSize: 56,
  mobileAvatarSize: 50,
  primaryColor: '#155B3B',
  backgroundColor: '#FAF7F2',
  accentColor: '#B47B2B',
  greetingEnabled: true,
  greetingRotation: true,
  greetingDelaySec: 2,
  greetingIntervalSec: 10,
  greetingRememberDismissal: true,
  greetingMessagesBn: [...DEFAULT_GREETING_MESSAGES_BN],
  greetingMessagesEn: [...DEFAULT_GREETING_MESSAGES_EN],
  animations: { ...DEFAULT_ASSISTANT_ANIMATIONS },
  suggestedQuestionsEnabled: true,
  suggestedQuestions: DEFAULT_SUGGESTED_QUESTIONS.map((item) => ({ ...item })),
  notificationSoundEnabled: false,
  notificationBadgeEnabled: true,
  welcomeMessageEn:
    "Welcome to Desi Ghee! I'm Surmi, your Desi Ghee assistant. I can help you with our ghee, available sizes, orders, delivery, and customer support.",
  defaultLanguage: 'bn',
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const SAFE_LOCAL_ASSET_RE = /^\/assets\/[A-Za-z0-9/_.-]+\.(webp|png|jpe?g)$/i;
const SAFE_HTTPS_URL_RE = /^https:\/\/[^\s"'<>`]+$/i;

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeHexColor(value: unknown, fallback: string): string {
  const clean = String(value || '').trim();
  return HEX_COLOR_RE.test(clean) ? clean : fallback;
}

export function sanitizeAvatarUrl(value: unknown): string {
  const clean = String(value || '').trim();
  if (!clean) return DEFAULT_SURMI_AVATAR_URL;
  if (clean.includes('..')) return DEFAULT_SURMI_AVATAR_URL;
  if (SAFE_LOCAL_ASSET_RE.test(clean)) return clean;
  if (SAFE_DATA_IMAGE_RE.test(clean) && clean.length <= 120_000) return clean;
  if (SAFE_HTTPS_URL_RE.test(clean) && clean.length <= 400) return clean;
  return DEFAULT_SURMI_AVATAR_URL;
}

export function sanitizeGreetingMessages(
  raw: unknown,
  fallback: string[]
): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const cleaned = raw
    .map((item) => String(item || '').trim().slice(0, 140))
    .filter(Boolean)
    .slice(0, 12);
  return cleaned.length > 0 ? cleaned : [...fallback];
}

export function sanitizeSuggestedQuestions(
  raw: unknown,
  fallbackBn?: string[],
  fallbackEn?: string[]
): AssistantSuggestedQuestionItem[] {
  if (Array.isArray(raw) && raw.length > 0) {
    const cleaned: AssistantSuggestedQuestionItem[] = [];
    for (let i = 0; i < Math.min(raw.length, 10); i += 1) {
      const item = raw[i] as Partial<AssistantSuggestedQuestionItem> | null;
      if (!item || typeof item !== 'object') continue;
      const labelBn = String(item.labelBn || '').trim().slice(0, 120);
      const labelEn = String(item.labelEn || '').trim().slice(0, 120);
      if (!labelBn && !labelEn) continue;
      const rawId = String(item.id || `sq_${i + 1}`)
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 32);
      cleaned.push({
        id: rawId || `sq_${i + 1}`,
        labelBn: labelBn || labelEn,
        labelEn: labelEn || labelBn,
        enabled: item.enabled !== false,
      });
    }
    if (cleaned.length > 0) return cleaned;
  }

  if (Array.isArray(fallbackBn) && fallbackBn.length > 0) {
    return fallbackBn.slice(0, 8).map((qBn, idx) => ({
      id: `sq_legacy_${idx + 1}`,
      labelBn: String(qBn).trim().slice(0, 120),
      labelEn:
        String(fallbackEn?.[idx] || DEFAULT_SUGGESTED_QUESTIONS[idx]?.labelEn || qBn)
          .trim()
          .slice(0, 120),
      enabled: true,
    }));
  }

  return DEFAULT_SUGGESTED_QUESTIONS.map((item) => ({ ...item }));
}

export function sanitizeAssistantAnimations(
  raw: Partial<AssistantAnimationsConfig> | null | undefined
): AssistantAnimationsConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: src.enabled !== false,
    idle: src.idle !== false,
    greeting: src.greeting !== false,
    thinking: src.thinking !== false,
    speaking: src.speaking !== false,
    notification: src.notification !== false,
    intensity: src.intensity === 'normal' ? 'normal' : 'subtle',
  };
}

export function sanitizeAssistantBehaviours(
  raw: Partial<AssistantBehavioursConfig> | null | undefined
): AssistantBehavioursConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    welcome: src.welcome !== false,
    helpful: src.helpful !== false,
    curious: src.curious !== false,
    productExpert: src.productExpert !== false,
    salesAssistant: src.salesAssistant !== false,
    customerSupport: src.customerSupport !== false,
    friendly: src.friendly !== false,
  };
}

export function resolveAssistantUiConfig(
  cfg: Partial<ChatbotConfigDoc> | null | undefined
): AssistantUiConfig {
  const src = cfg || {};
  const statusRaw = String(src.onlineStatus || DEFAULT_ASSISTANT_UI_CONFIG.onlineStatus);
  const onlineStatus: AssistantOnlineStatus =
    statusRaw === 'away' || statusRaw === 'offline' ? statusRaw : 'online';
  const posRaw = String(src.widgetPosition || DEFAULT_ASSISTANT_UI_CONFIG.widgetPosition);
  const widgetPosition: WidgetPosition = posRaw === 'bottom-left' ? 'bottom-left' : 'bottom-right';
  const styleRaw = String(src.chatWindowStyle || DEFAULT_ASSISTANT_UI_CONFIG.chatWindowStyle);
  const chatWindowStyle: ChatWindowStyle = styleRaw === 'crisp' ? 'crisp' : 'warm';
  const defaultLanguage: 'bn' | 'en' = src.defaultLanguage === 'en' ? 'en' : 'bn';

  return {
    assistantDescriptionBn: String(
      src.assistantDescriptionBn ?? DEFAULT_ASSISTANT_UI_CONFIG.assistantDescriptionBn
    )
      .trim()
      .slice(0, 90) || DEFAULT_ASSISTANT_UI_CONFIG.assistantDescriptionBn,
    assistantDescriptionEn: String(
      src.assistantDescriptionEn ?? DEFAULT_ASSISTANT_UI_CONFIG.assistantDescriptionEn
    )
      .trim()
      .slice(0, 90) || DEFAULT_ASSISTANT_UI_CONFIG.assistantDescriptionEn,
    onlineStatus,
    showOnlineIndicator: src.showOnlineIndicator !== false,
    showAssistantName: src.showAssistantName !== false,
    avatarUrl: sanitizeAvatarUrl(src.avatarUrl),
    widgetPosition,
    chatWindowStyle,
    desktopAvatarSize: clampInt(src.desktopAvatarSize, 48, 68, 56),
    mobileAvatarSize: clampInt(src.mobileAvatarSize, 44, 60, 50),
    primaryColor: sanitizeHexColor(src.primaryColor, DEFAULT_ASSISTANT_UI_CONFIG.primaryColor),
    backgroundColor: sanitizeHexColor(
      src.backgroundColor,
      DEFAULT_ASSISTANT_UI_CONFIG.backgroundColor
    ),
    accentColor: sanitizeHexColor(src.accentColor, DEFAULT_ASSISTANT_UI_CONFIG.accentColor),
    greetingEnabled: src.greetingEnabled !== false,
    greetingRotation: src.greetingRotation !== false,
    greetingDelaySec: clampInt(src.greetingDelaySec, 2, 30, 2),
    greetingIntervalSec: clampInt(src.greetingIntervalSec, 8, 90, 10),
    greetingRememberDismissal: src.greetingRememberDismissal !== false,
    greetingMessagesBn: sanitizeGreetingMessages(
      src.greetingMessagesBn,
      DEFAULT_GREETING_MESSAGES_BN
    ),
    greetingMessagesEn: sanitizeGreetingMessages(
      src.greetingMessagesEn,
      DEFAULT_GREETING_MESSAGES_EN
    ),
    animations: sanitizeAssistantAnimations(src.animations),
    suggestedQuestionsEnabled: src.suggestedQuestionsEnabled !== false,
    suggestedQuestions: sanitizeSuggestedQuestions(
      src.suggestedQuestions,
      src.quickQuestionsBn,
      src.quickQuestionsEn
    ),
    notificationSoundEnabled: src.notificationSoundEnabled === true,
    notificationBadgeEnabled: src.notificationBadgeEnabled !== false,
    welcomeMessageEn: String(
      src.welcomeMessageEn || DEFAULT_ASSISTANT_UI_CONFIG.welcomeMessageEn
    ).slice(0, 400),
    defaultLanguage,
  };
}

export function getActiveSuggestedQuestions(
  cfg: Partial<ChatbotConfigDoc> | null | undefined,
  lang: 'bn' | 'en',
  maxItems = 5
): string[] {
  const ui = resolveAssistantUiConfig(cfg);
  if (!ui.suggestedQuestionsEnabled) return [];
  const enabledItems = ui.suggestedQuestions.filter((item) => item.enabled);
  const picked = enabledItems
    .map((item) => (lang === 'bn' ? item.labelBn : item.labelEn))
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, maxItems);
  return picked;
}

export function pickNextGreetingIndex(
  currentIndex: number,
  total: number,
  rotationEnabled: boolean
): number {
  if (total <= 1) return 0;
  if (!rotationEnabled) return 0;
  return (currentIndex + 1) % total;
}

export function buildBehavioursPromptDirective(
  raw: Partial<AssistantBehavioursConfig> | null | undefined
): string {
  const b = sanitizeAssistantBehaviours(raw);
  const activeModes: string[] = [];

  if (b.welcome) {
    activeModes.push(
      'Welcome Mode: Greet first-time visitors warmly in 1 short sentence without repeating greetings later in the conversation.'
    );
  }
  if (b.helpful) {
    activeModes.push(
      'Helpful Mode: Give clear, structured, easy-to-scan answers that directly solve the customer question.'
    );
  }
  if (b.curious) {
    activeModes.push(
      'Curious Mode: When intent is broad (e.g. choosing size or usage), ask 1 brief natural clarifying question such as family daily use vs special occasion.'
    );
  }
  if (b.productExpert) {
    activeModes.push(
      'Product Expert Mode: Explain bilona craft, ingredients, danadar texture, aroma, storage, and available 500g/1kg jars accurately using only verified facts.'
    );
  }
  if (b.salesAssistant) {
    activeModes.push(
      'Sales Assistant Mode: Match the customer to 500g or 1kg based on need and offer a gentle, zero-pressure path to order.'
    );
  }
  if (b.customerSupport) {
    activeModes.push(
      'Customer Support Mode: Assist smoothly with delivery charges, COD/bKash/Nagad payment, order tracking, returns, and human support handover.'
    );
  }
  if (b.friendly) {
    activeModes.push(
      'Friendly Mode: Sound like a warm, polite, trustworthy Bangladeshi shopping assistant — natural and human-like, never pushy or robotic.'
    );
  }

  if (activeModes.length === 0) {
    return 'Respond politely, concisely, and accurately using only verified Desi Ghee store facts.';
  }
  return activeModes.join('\n- ');
}

const NON_TYPING_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'range',
  'color',
  'file',
  'hidden',
  'image',
]);

export function isEditableFormTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: unknown;
    type?: unknown;
    isContentEditable?: unknown;
  };
  if (el.isContentEditable === true) return true;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = String(el.type || 'text').toLowerCase();
    return !NON_TYPING_INPUT_TYPES.has(inputType);
  }
  return false;
}
