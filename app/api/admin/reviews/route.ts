import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import {
  handleAdminError,
  jsonError,
  jsonOk,
  requireAdmin,
} from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';
import { clearStorefrontBootstrapCache } from '../../../../src/lib/server/storefrontBootstrap';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if ('response' in auth) return auth.response;
  try {
    const reviews = await runAdminDbTask(async (db) => {
      const snap = await db.collection('reviews').orderBy('createdAt', 'desc').limit(300).get();
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
    });
    return jsonOk({ reviews });
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'cms.manage' });
  if ('response' in auth) return auth.response;

  const parsed = await readJsonObjectBody(request);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status, parsed.code);

  const reviewId = String(parsed.body.reviewId || '').trim();
  const status = String(parsed.body.status || '').trim();
  const verifiedPurchase = Boolean(parsed.body.verifiedPurchase);

  if (!/^[a-zA-Z0-9_-]{2,128}$/.test(reviewId)) {
    return jsonError('Invalid review ID.', 400);
  }
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return jsonError('Invalid review status.', 400);
  }

  try {
    await runAdminDbTask(async (db) => {
      await db.collection('reviews').doc(reviewId).update({
        status,
        verifiedPurchase,
      });
    });
    clearStorefrontBootstrapCache();
    return jsonOk({ reviewId, status, verifiedPurchase });
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'cms.manage' });
  if ('response' in auth) return auth.response;

  const url = new URL(request.url);
  const reviewId = String(url.searchParams.get('id') || '').trim();
  if (!/^[a-zA-Z0-9_-]{2,128}$/.test(reviewId)) {
    return jsonError('Invalid review ID.', 400);
  }

  try {
    await runAdminDbTask(async (db) => {
      await db.collection('reviews').doc(reviewId).delete();
    });
    clearStorefrontBootstrapCache();
    return jsonOk({ deletedId: reviewId });
  } catch (err) {
    return handleAdminError(err);
  }
}
