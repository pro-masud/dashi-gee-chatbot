import type { ReviewRecord, StoreSettingsDoc } from './storeTypes';
import type { CmsContent } from './cms/cms';
import type { PublicPackages } from './packages/packages';
import type { PublicTracking } from './marketing/marketing';
import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatbotConfigDoc,
} from './chatbot/types';
import {
  resolveAssistantUiConfig,
  type AssistantUiConfig,
} from './chatbot/assistantConfig';

export interface StorefrontPublicChatbotBootstrap {
  enabled: boolean;
  botName: string;
  welcomeMessage: string;
  quickQuestions: string[];
  enableVoiceFeatures: boolean;
  ui: AssistantUiConfig;
}

export interface StorefrontBootstrapPayload {
  settings: StoreSettingsDoc;
  confirmedFromDb: boolean;
  source: 'postgres' | 'default_fallback';
  reviews: ReviewRecord[];
  cms: CmsContent | null;
  packages: PublicPackages | null;
  chatbot: StorefrontPublicChatbotBootstrap;
  tracking: PublicTracking | null;
}

export function hydrateChatbotConfigFromBootstrap(
  pub: StorefrontPublicChatbotBootstrap | null | undefined
): ChatbotConfigDoc {
  if (!pub) return DEFAULT_CHATBOT_CONFIG;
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
}

export function hasConfiguredTrackingIds(
  tracking: PublicTracking | null | undefined
): boolean {
  if (!tracking) return false;
  return Boolean(
    tracking.pixelId ||
      tracking.ga4Id ||
      tracking.gtmId ||
      tracking.googleAdsId
  );
}
