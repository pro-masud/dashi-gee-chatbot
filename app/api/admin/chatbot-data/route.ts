import { FieldValue } from '../../../../src/lib/db/pgDocDb';
import { clearChatbotReadCaches } from '../../../../src/lib/chatbot/firestoreRest';
import { buildOverlappingChunks } from '../../../../src/lib/chatbot/hybridRag';
import {
  sanitizeApprovedClaimsMetaForPublish,
  sanitizeApprovedClaimsStringForPublish,
} from '../../../../src/lib/chatbot/storeFacts';
import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatbotConfigDoc,
  type ChatbotFaqDoc,
  type ChatbotKbDocRecord,
} from '../../../../src/lib/chatbot/types';
import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import {
  handleAdminError,
  jsonError,
  jsonOk,
  requireAdmin,
} from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

const VALID_ID_RE = /^[a-zA-Z0-9_-]{2,128}$/;

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if ('response' in auth) return auth.response;

  const url = new URL(request.url);
  const resource = String(url.searchParams.get('resource') || '').trim();
  const max = Math.min(Math.max(Number(url.searchParams.get('limit') || 300) || 300, 1), 1000);

  try {
    const data = await runAdminDbTask(async (db) => {
      switch (resource) {
        case 'draft': {
          const draft = await db.collection('chatbot_config').doc('draft').get();
          if (draft.exists) {
            return { config: { ...DEFAULT_CHATBOT_CONFIG, ...(draft.data() || {}) } };
          }
          const pub = await db.collection('chatbot_config').doc('published').get();
          if (pub.exists) {
            return { config: { ...DEFAULT_CHATBOT_CONFIG, ...(pub.data() || {}) } };
          }
          return { config: DEFAULT_CHATBOT_CONFIG };
        }
        case 'versions': {
          const snap = await db
            .collection('chatbot_config_versions')
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get();
          return { items: snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })) };
        }
        case 'faqs': {
          const snap = await db.collection('chatbot_faqs').orderBy('updatedAt', 'desc').limit(300).get();
          return { items: snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })) };
        }
        case 'kb_docs': {
          const snap = await db
            .collection('chatbot_kb_docs')
            .orderBy('updatedAt', 'desc')
            .limit(200)
            .get();
          return { items: snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })) };
        }
        case 'logs': {
          const snap = await db.collection('chatbot_logs').orderBy('createdAt', 'desc').limit(max).get();
          return { items: snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })) };
        }
        case 'support_requests': {
          const snap = await db
            .collection('chatbot_support_requests')
            .orderBy('createdAt', 'desc')
            .limit(max)
            .get();
          return { items: snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })) };
        }
        case 'feedback': {
          const snap = await db
            .collection('chatbot_feedback')
            .orderBy('createdAt', 'desc')
            .limit(max)
            .get();
          return { items: snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })) };
        }
        default:
          return null;
      }
    }, 5000);

    if (!data) return jsonError('Unsupported chatbot resource.', 400);
    return jsonOk(data);
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'cms.manage' });
  if ('response' in auth) return auth.response;

  const parsed = await readJsonObjectBody(request, { maxBytes: 512_000 });
  if (!parsed.ok) return jsonError(parsed.error, parsed.status, parsed.code);

  const action = String(parsed.body.action || '').trim();

  try {
    if (action === 'save_draft') {
      const payload = parsed.body.payload as Record<string, unknown> | undefined;
      if (!payload || typeof payload !== 'object') return jsonError('Invalid config payload.', 400);
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_config').doc('draft').set({
          ...payload,
          lastSyncStatus: 'Draft saved (unpublished)',
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      return jsonOk({});
    }

    if (action === 'publish') {
      const cfg = parsed.body.config as ChatbotConfigDoc | undefined;
      const payload = parsed.body.payload as Record<string, unknown> | undefined;
      const summary = String(parsed.body.summary || '').slice(0, 200);
      if (!cfg || !payload) return jsonError('Invalid publish payload.', 400);
      const nextVersion = Math.max(1, (Number(cfg.version) || 0) + 1);
      const publishedPayload = {
        ...payload,
        version: nextVersion,
        lastSyncStatus: `Published v${nextVersion}`,
        approvedClaims: sanitizeApprovedClaimsStringForPublish(cfg.approvedClaims),
        approvedClaimsMeta: sanitizeApprovedClaimsMetaForPublish(cfg.approvedClaimsMeta),
      };

      await runAdminDbTask(async (db) => {
        const batch = db.batch();
        batch.set(db.collection('chatbot_config').doc('draft'), {
          ...payload,
          version: nextVersion,
          lastSyncStatus: `Published v${nextVersion}`,
          updatedAt: FieldValue.serverTimestamp(),
        });
        batch.set(db.collection('chatbot_config').doc('published'), {
          ...publishedPayload,
          updatedAt: FieldValue.serverTimestamp(),
        });
        const versionId = `v${nextVersion}_${Date.now()}`;
        batch.set(db.collection('chatbot_config_versions').doc(versionId), {
          version: nextVersion,
          publishedBy: auth.actor.email.slice(0, 160),
          summary: summary || `Published v${nextVersion}`,
          snapshot: publishedPayload,
          createdAt: FieldValue.serverTimestamp(),
        });
        await batch.commit();
      });
      clearChatbotReadCaches();
      return jsonOk({ version: nextVersion });
    }

    if (action === 'save_faq') {
      const faq = parsed.body.faq as ChatbotFaqDoc | undefined;
      if (!faq) return jsonError('Invalid FAQ payload.', 400);
      const id =
        faq.id && VALID_ID_RE.test(faq.id)
          ? faq.id
          : `faq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_faqs').doc(id).set({
          question: String(faq.question || '').trim().slice(0, 300),
          answer: String(faq.answer || '').trim().slice(0, 2000),
          lang: ['bn', 'en', 'both'].includes(faq.lang) ? faq.lang : 'both',
          category: (String(faq.category || '').trim() || 'General').slice(0, 60),
          active: Boolean(faq.active),
          published: Boolean(faq.published),
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      clearChatbotReadCaches();
      return jsonOk({ id });
    }

    if (action === 'save_kb_doc') {
      const docItem = parsed.body.doc as ChatbotKbDocRecord | undefined;
      if (!docItem) return jsonError('Invalid KB document payload.', 400);
      const id =
        docItem.id && VALID_ID_RE.test(docItem.id)
          ? docItem.id
          : `kb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const cleanContent = String(docItem.content || '').trim().slice(0, 60000);
      const chunks = buildOverlappingChunks(cleanContent);
      const chunkCount = Math.max(1, Math.min(200, chunks.length || docItem.chunkCount || 1));
      const status: 'draft' | 'published' = docItem.status === 'published' ? 'published' : 'draft';
      const language = ['bn', 'en', 'both'].includes(String(docItem.language || 'both'))
        ? (docItem.language as 'bn' | 'en' | 'both')
        : 'both';
      const accessScope: 'public' | 'internal' =
        docItem.accessScope === 'internal' ? 'internal' : 'public';

      await runAdminDbTask(async (db) => {
        const newChunkIds = new Set(chunks.slice(0, 80).map((c) => `${id}_c${c.chunkIndex}`));
        const existingChunks = await db
          .collection('knowledge_chunks')
          .where('docId', '==', id)
          .get();

        const batch = db.batch();
        for (const chunk of existingChunks.docs) {
          if (!newChunkIds.has(chunk.id)) {
            batch.delete(chunk.ref);
          }
        }
        batch.set(db.collection('chatbot_kb_docs').doc(id), {
          title: String(docItem.title || '').trim().slice(0, 160),
          category: (String(docItem.category || '').trim() || 'General').slice(0, 60),
          sourceType: docItem.sourceType || 'manual',
          fileName: String(docItem.fileName || 'manual-entry.txt').slice(0, 160),
          content: cleanContent,
          chunkCount,
          status,
          syncStatus: String(docItem.syncStatus || 'Synced & Ready').slice(0, 120),
          version: Math.max(1, Math.min(1000, Math.round(Number(docItem.version) || 1))),
          owner: String(docItem.owner || auth.actor.email || 'Admin').slice(0, 120),
          language,
          effectiveDate: String(docItem.effectiveDate || '').slice(0, 32),
          reviewDate: String(docItem.reviewDate || '').slice(0, 32),
          contentHash: String(docItem.contentHash || '').slice(0, 64),
          accessScope,
          updatedAt: FieldValue.serverTimestamp(),
        });

        for (const c of chunks.slice(0, 80)) {
          const chunkId = `${id}_c${c.chunkIndex}`;
          batch.set(db.collection('knowledge_chunks').doc(chunkId), {
            docId: id,
            title: String(docItem.title || '').trim().slice(0, 160),
            category: (String(docItem.category || '').trim() || 'General').slice(0, 60),
            chunkIndex: c.chunkIndex,
            sectionHeading: c.sectionHeading.slice(0, 80),
            text: c.text.slice(0, 4000),
            tokenEstimate: Math.max(1, Math.min(8000, c.tokenEstimate)),
            contentHash: c.contentHash.slice(0, 64),
            language,
            status,
            accessScope,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        await batch.commit();
      }, 10_000);
      clearChatbotReadCaches();
      return jsonOk({ id });
    }

    return jsonError('Unsupported chatbot action.', 400);
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'cms.manage' });
  if ('response' in auth) return auth.response;

  const parsed = await readJsonObjectBody(request);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status, parsed.code);

  const action = String(parsed.body.action || '').trim();
  const id = String(parsed.body.id || '').trim();
  if (!VALID_ID_RE.test(id)) return jsonError('Invalid item ID.', 400);

  try {
    if (action === 'resolve_log') {
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_logs').doc(id).update({ resolved: Boolean(parsed.body.resolved) });
      });
      return jsonOk({});
    }
    if (action === 'update_support_status') {
      const status = String(parsed.body.status || '');
      if (!['open', 'contacted', 'resolved'].includes(status)) return jsonError('Invalid status.', 400);
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_support_requests').doc(id).update({
          status,
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      return jsonOk({});
    }
    if (action === 'resolve_feedback') {
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_feedback').doc(id).update({ resolved: Boolean(parsed.body.resolved) });
      });
      return jsonOk({});
    }
    if (action === 'update_log_feedback') {
      const feedback = String(parsed.body.feedback || '');
      const feedbackReason = String(parsed.body.feedbackReason || '');
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_logs').doc(id).update({ feedback, feedbackReason });
      });
      return jsonOk({});
    }
    return jsonError('Unsupported patch action.', 400);
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'cms.manage' });
  if ('response' in auth) return auth.response;

  const url = new URL(request.url);
  const resource = String(url.searchParams.get('resource') || '').trim();
  const id = String(url.searchParams.get('id') || '').trim();
  if (!VALID_ID_RE.test(id)) return jsonError('Invalid item ID.', 400);

  try {
    if (resource === 'faq') {
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_faqs').doc(id).delete();
      });
      clearChatbotReadCaches();
      return jsonOk({});
    }
    if (resource === 'kb_doc') {
      await runAdminDbTask(async (db) => {
        const chunks = await db.collection('knowledge_chunks').where('docId', '==', id).get();
        const batch = db.batch();
        chunks.docs.forEach((d) => batch.delete(d.ref));
        batch.delete(db.collection('chatbot_kb_docs').doc(id));
        await batch.commit();
      });
      clearChatbotReadCaches();
      return jsonOk({});
    }
    if (resource === 'log') {
      await runAdminDbTask(async (db) => {
        await db.collection('chatbot_logs').doc(id).delete();
      });
      return jsonOk({});
    }
    return jsonError('Unsupported delete resource.', 400);
  } catch (err) {
    return handleAdminError(err);
  }
}
