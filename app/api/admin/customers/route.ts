import { computeCustomers } from '../../../../src/lib/customers/customers';
import { normalizeBangladeshPhone } from '../../../../src/lib/leads/leads';
import { roleHasPermission } from '../../../../src/lib/auth/permissions';
import { handleAdminError, jsonError, jsonOk, requireAdmin } from '../../../../src/lib/server/adminApi';
import { listAllOrdersForAdmin, readCustomerNotes, saveCustomerNote } from '../../../../src/lib/server/ordersAdminRepository';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

const CUSTOMER_ORDER_LIMIT = 10_000;

/** GET /api/admin/customers — customers derived from orders (money columns only with finance.view). */
export async function GET(request: Request) {
  const auth = await requireAdmin(request, { permission: 'orders.view' });
  if ('response' in auth) return auth.response;
  try {
    const [{ orders, truncated }, notes] = await Promise.all([
      listAllOrdersForAdmin(CUSTOMER_ORDER_LIMIT),
      readCustomerNotes(),
    ]);
    const customers = computeCustomers(orders, { includeMoney: roleHasPermission(auth.actor.role, 'finance.view') });
    // Customers are derived from the latest orders only; say so when older ones were left out.
    return jsonOk({ customers, notes, truncated });
  } catch (err) {
    return handleAdminError(err);
  }
}

/** PATCH /api/admin/customers — body: { phone, note } saves an internal note (audit-logged). */
export async function PATCH(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'orders.update' });
  if ('response' in auth) return auth.response;
  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);
  const body = parsedBody.body;
  const phone = normalizeBangladeshPhone(String(body.phone || ''));
  if (!/^01[3-9]\d{8}$/.test(phone)) return jsonError('Invalid phone number.', 400);
  const note = String(body.note ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 600);
  try {
    await saveCustomerNote(phone, note, auth.actor);
    return jsonOk({ phone, note });
  } catch (err) {
    return handleAdminError(err);
  }
}
