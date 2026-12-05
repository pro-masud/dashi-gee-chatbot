import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import {
  handleAdminError,
  jsonOk,
  requireAdmin,
} from '../../../../src/lib/server/adminApi';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = await requireAdmin(request, { permission: 'marketing.manage' });
  if ('response' in auth) return auth.response;

  const url = new URL(request.url);
  const max = Math.min(Math.max(Number(url.searchParams.get('limit') || 500) || 500, 1), 2000);

  try {
    const subscribers = await runAdminDbTask(async (db) => {
      const snap = await db.collection('subscribers').orderBy('createdAt', 'desc').limit(max).get();
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
    });
    return jsonOk({ subscribers });
  } catch (err) {
    return handleAdminError(err);
  }
}
