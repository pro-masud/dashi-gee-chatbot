import { NextResponse } from 'next/server';
import {
  clearChatbotReadCaches,
  fetchServerBatchRecord,
  fetchServerChatbotConfig,
  fetchServerStoreSettings,
} from '../../../../src/lib/chatbot/firestoreRest';
import { buildStoreFactsSnapshot } from '../../../../src/lib/chatbot/storeFacts';
import { synthesizeBrainDraftWithGemini } from '../../../../src/lib/chatbot/brain';
import { createGeminiClient } from '../../../../src/lib/gemini/client';
import {
  approveLearningBrainItem,
  dismissLearningBrainItem,
  listLearningBrainItems,
} from '../../../../src/lib/server/chatbotBrainRepository';
import {
  readJsonObjectBody,
  verifySameOriginIfPresent,
} from '../../../../src/lib/server/requestSecurity';
import { isAdminAuthUnavailableReason, verifyAdminWithAccess } from '../../../../src/lib/server/adminApi';

export const dynamic = 'force-dynamic';

/**
 * GET /api/chatbot/brain — Lists the Self-Learning Brain queue (clustered unanswered questions,
 * customer negative-feedback turns, ask counts, and AI-drafted answers).
 */
export async function GET(request: Request) {
  const adminCheck = await verifyAdminWithAccess(request.headers.get('authorization'), { ownerOnly: true });
  if (!adminCheck.ok) {
    const status = isAdminAuthUnavailableReason(adminCheck.reason) ? 503 : 401;
    return NextResponse.json(
      { ok: false, error: status === 503 ? 'Admin verification service temporarily unavailable.' : 'Unauthorized admin request.' },
      { status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const items = await listLearningBrainItems(100);
  const pendingCount = items.filter((i) => i.status === 'pending').length;
  const approvedCount = items.filter((i) => i.status === 'approved').length;

  return NextResponse.json(
    {
      ok: true,
      pendingCount,
      approvedCount,
      items,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * POST /api/chatbot/brain — Admin actions to train, approve, dismiss, or synthesize Brain knowledge.
 */
export async function POST(request: Request) {
  const originCheck = verifySameOriginIfPresent(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { ok: false, code: originCheck.reason || 'cross_origin_rejected', error: 'Invalid request origin header.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const authHeader = request.headers.get('authorization');
  const adminCheck = await verifyAdminWithAccess(authHeader, { ownerOnly: true });
  if (!adminCheck.ok) {
    return NextResponse.json({ ok: false, error: 'Unauthorized admin request.' }, { status: 401 });
  }

  const parsedBody = await readJsonObjectBody(request, { allowEmpty: true });
  if (!parsedBody.ok) {
    return NextResponse.json(
      { ok: false, code: parsedBody.code, error: parsedBody.error },
      { status: parsedBody.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const body = parsedBody.body;
  const action = String(body.action || '').trim();

  if (action === 'approve_learn' || action === 'teach_direct') {
    const question = String(body.question || '').trim().slice(0, 300);
    const answerBn = String(body.answerBn || body.answer || '').trim().slice(0, 1500);
    const answerEn = String(body.answerEn || '').trim().slice(0, 1500);
    const keywords = Array.isArray(body.keywords)
      ? body.keywords.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 12)
      : typeof body.keywords === 'string'
        ? body.keywords.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 12)
        : [];
    const lang = body.lang === 'bn' || body.lang === 'en' ? body.lang : 'both';

    if (question.length < 2 || (answerBn.length < 2 && answerEn.length < 2)) {
      return NextResponse.json(
        { ok: false, error: 'Question and at least one verified answer (BN or EN) are required.' },
        { status: 400 }
      );
    }

    const res = await approveLearningBrainItem({
      id: typeof body.id === 'string' ? body.id : undefined,
      question,
      answerBn,
      answerEn,
      keywords,
      lang,
    });
    clearChatbotReadCaches();

    return NextResponse.json(
      { ok: true, item: res.item, faq: res.faq },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (action === 'dismiss_learn') {
    const id = String(body.id || '').trim();
    if (!id) {
      return NextResponse.json(
        { ok: false, error: 'Brain item id is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const ok = await dismissLearningBrainItem(id);
    if (!ok) {
      return NextResponse.json(
        { ok: false, error: 'Learning brain item not found or could not be dismissed.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (action === 'generate_draft') {
    const question = String(body.question || '').trim().slice(0, 300);
    if (question.length < 3) {
      return NextResponse.json({ ok: false, error: 'Question is required.' }, { status: 400 });
    }
    const ai = createGeminiClient();
    if (!ai) {
      return NextResponse.json(
        { ok: false, error: 'GEMINI_API_KEY is not configured for AI draft synthesis.' },
        { status: 503 }
      );
    }
    const [config, settings] = await Promise.all([
      fetchServerChatbotConfig('published'),
      fetchServerStoreSettings(),
    ]);
    const batch = await fetchServerBatchRecord(settings.activeBatchCode);
    const facts = buildStoreFactsSnapshot({ settings, batch, config });
    const draft = await synthesizeBrainDraftWithGemini({ ai, question, facts, config });
    if (!draft) {
      return NextResponse.json({ ok: false, error: 'Could not synthesize AI draft right now.' }, { status: 500 });
    }
    return NextResponse.json({ ok: true, draft }, { headers: { 'Cache-Control': 'no-store' } });
  }

  return NextResponse.json({ ok: false, error: 'Unsupported brain action.' }, { status: 400 });
}
