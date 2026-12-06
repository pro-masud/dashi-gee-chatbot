import { NextResponse } from 'next/server';
import { fetchServerChatbotConfig } from '../../../../src/lib/chatbot/firestoreRest';
import {
  projectPublicChatbotConfig,
  projectPublicChatbotUiConfig,
} from '../../../../src/lib/server/adminRepository';

export const dynamic = 'force-dynamic';

/**
 * Decision D2 (Stage 2.9):
 * Public chatbot config endpoint returns ONLY the minimal safe storefront UI fields:
 * `{ enabled, botName, welcomeMessage, quickQuestions, enableVoiceFeatures }`.
 * When `?ui=1` is requested by the storefront widget, also attaches sanitized public-safe
 * visual/greeting/animation settings under `ui` (never prompts, contacts, or secrets).
 */
export async function GET(request?: Request) {
  let includeUi = false;
  if (request && typeof request.url === 'string') {
    try {
      includeUi = new URL(request.url).searchParams.get('ui') === '1';
    } catch {
      includeUi = false;
    }
  }

  try {
    const cfg = await fetchServerChatbotConfig('published');
    const minimal = projectPublicChatbotConfig(cfg);
    const payload = includeUi
      ? { ...minimal, ui: projectPublicChatbotUiConfig(cfg) }
      : minimal;
    return NextResponse.json(payload, {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=30, stale-while-revalidate=60',
      },
    });
  } catch {
    const minimal = projectPublicChatbotConfig(null);
    const payload = includeUi
      ? { ...minimal, ui: projectPublicChatbotUiConfig(null) }
      : minimal;
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
