import { validateFinanceSettings } from '../../../../../src/lib/finance/profit';
import { handleAdminError, jsonError, jsonOk, requireAdmin } from '../../../../../src/lib/server/adminApi';
import { saveFinanceSettings } from '../../../../../src/lib/server/financeRepository';
import { readJsonObjectBody } from '../../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

/**
 * PUT /api/admin/finance/settings — save cost-of-goods per jar size.
 * New orders snapshot these costs; existing orders are never rewritten.
 */
export async function PUT(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'finance.manage' });
  if ('response' in auth) return auth.response;

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);
  const parsed = validateFinanceSettings(parsedBody.body);
  if (!parsed.ok) return jsonError(parsed.error, 400);

  try {
    const settings = await saveFinanceSettings(parsed.value, auth.actor);
    return jsonOk({ settings });
  } catch (err) {
    return handleAdminError(err);
  }
}
