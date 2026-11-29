import { roleHasPermission } from '../../../../src/lib/auth/permissions';
import { handleAdminError, jsonError, jsonOk, requireAdmin } from '../../../../src/lib/server/adminApi';
import { countOrders, listOrdersForAdmin, readPaymentProof } from '../../../../src/lib/server/ordersAdminRepository';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/orders?limit=500 — recent orders for the admin list (owner and staff with orders.view).
 * GET /api/admin/orders?proofFor=DG-12345 — one order's payment screenshot (needs finance.manage).
 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request, { permission: 'orders.view' });
  if ('response' in auth) return auth.response;
  const params = new URL(request.url).searchParams;
  const proofFor = String(params.get('proofFor') || '').trim().toUpperCase();
  const limit = Number(params.get('limit') || 500);
  try {
    if (proofFor) {
      if (!roleHasPermission(auth.actor.role, 'finance.manage')) {
        return jsonError('Your role cannot view payment screenshots.', 403, 'forbidden');
      }
      if (!/^DG-[0-9]{4,8}$/.test(proofFor)) return jsonError('Invalid order number.', 400);
      return jsonOk({ paymentProofData: await readPaymentProof(proofFor) });
    }
    const [orders, totalCount] = await Promise.all([
      listOrdersForAdmin(Number.isFinite(limit) ? limit : 500),
      countOrders(),
    ]);
    return jsonOk({ orders, totalCount });
  } catch (err) {
    return handleAdminError(err);
  }
}
