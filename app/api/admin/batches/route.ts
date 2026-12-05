import { FieldValue } from '../../../../src/lib/db/pgDocDb';
import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import {
  handleAdminError,
  jsonError,
  jsonOk,
  requireAdmin,
} from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';
import type { BatchRecord } from '../../../../src/lib/storeTypes';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if ('response' in auth) return auth.response;
  try {
    const batches = await runAdminDbTask(async (db) => {
      const snap = await db.collection('batches').limit(200).get();
      return snap.docs.map((d) => ({ batchCode: d.id, ...(d.data() || {}) }));
    });
    return jsonOk({ batches });
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'catalog.manage' });
  if ('response' in auth) return auth.response;

  const parsed = await readJsonObjectBody(request);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status, parsed.code);

  const batch = (parsed.body.batch || parsed.body) as Partial<BatchRecord>;
  const id = String(batch.batchCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,128}$/.test(id)) {
    return jsonError('Batch code must be 2-128 letters, numbers, dashes or underscores.', 400);
  }

  try {
    await runAdminDbTask(async (db) => {
      await db
        .collection('batches')
        .doc(id)
        .set({
          ...batch,
          batchCode: id,
          updatedAt: FieldValue.serverTimestamp(),
        });
    });
    return jsonOk({ batchCode: id });
  } catch (err) {
    return handleAdminError(err);
  }
}
