import { roleHasPermission } from '../../../../../src/lib/auth/permissions';
import {
  ADVANCE_PAYMENT_STATUSES,
  COLLECTION_STATUSES,
  SETTLEMENT_STATUSES,
  SELECTABLE_STATUSES,
  type PipelineUpdateInput,
} from '../../../../../src/lib/orders/pipeline';
import { handleAdminError, jsonError, jsonOk, requireAdmin } from '../../../../../src/lib/server/adminApi';
import { reportOrderEvent } from '../../../../../src/lib/server/metaCapi';
import { scheduleAfterResponse } from '../../../../../src/lib/server/afterResponse';
import { updateOrderPipeline } from '../../../../../src/lib/server/orderPipelineRepository';
import { readJsonObjectBody } from '../../../../../src/lib/server/requestSecurity';
import type {
  CollectionStatus,
  OrderStatus,
  PaymentStatus,
  SettlementStatus,
} from '../../../../../src/lib/storeTypes';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/orders/update
 * Body: { orderNumber, status?, collectionStatus?, collectedAmountBdt?, settlementStatus?, paymentStatus?, note? }
 * Validates the transition server-side, then updates order + tracking + history + audit in one transaction.
 */
export async function POST(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'orders.update' });
  if ('response' in auth) return auth.response;

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);
  const body = parsedBody.body;

  const orderNumber = String(body.orderNumber || '').trim().toUpperCase();
  if (!/^DG-[0-9]{4,8}$/.test(orderNumber)) return jsonError('Invalid order number.', 400);

  const input: PipelineUpdateInput & { note?: string } = {};
  if (body.status !== undefined) {
    if (!SELECTABLE_STATUSES.includes(body.status as OrderStatus)) return jsonError('Unknown order status.', 400);
    input.status = body.status as OrderStatus;
  }
  if (body.collectionStatus !== undefined) {
    if (!COLLECTION_STATUSES.includes(body.collectionStatus as CollectionStatus)) {
      return jsonError('Unknown collection status.', 400);
    }
    input.collectionStatus = body.collectionStatus as CollectionStatus;
  }
  if (body.collectedAmountBdt !== undefined) {
    const n = Number(body.collectedAmountBdt);
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return jsonError('Invalid collected amount.', 400);
    input.collectedAmountBdt = n;
  }
  if (body.settlementStatus !== undefined) {
    if (!SETTLEMENT_STATUSES.includes(body.settlementStatus as SettlementStatus)) {
      return jsonError('Unknown settlement status.', 400);
    }
    input.settlementStatus = body.settlementStatus as SettlementStatus;
  }
  if (body.paymentStatus !== undefined) {
    if (!ADVANCE_PAYMENT_STATUSES.includes(body.paymentStatus as PaymentStatus)) {
      return jsonError('Unknown payment status.', 400);
    }
    input.paymentStatus = body.paymentStatus as PaymentStatus;
  }
  if (typeof body.note === 'string') input.note = body.note.trim().slice(0, 200);
  if (input.paymentStatus && !roleHasPermission(auth.actor.role, 'finance.manage')) {
    return jsonError('Your role cannot verify payments.', 403, 'forbidden');
  }

  if ((input.collectionStatus || input.settlementStatus || input.collectedAmountBdt !== undefined) && !roleHasPermission(auth.actor.role, 'cod.manage')) {
    return jsonError('Your role cannot change COD collection or settlement.', 403, 'forbidden');
  }

  if (!input.status && !input.collectionStatus && !input.settlementStatus && !input.paymentStatus) {
    return jsonError('Nothing to update.', 400);
  }

  try {
    const result = await updateOrderPipeline(orderNumber, input, auth.actor);
    if (!result.ok) return jsonError(result.error, result.status);
    // Tell Meta separately when an order is confirmed or delivered (COD is not cash until collected).
    const ev = result.eventInfo;
    if (ev.statusChanged && (result.order.status === 'confirmed' || result.order.status === 'delivered')) {
      const eventName = result.order.status === 'confirmed' ? 'OrderConfirmed' : 'OrderDelivered';
      await scheduleAfterResponse(() =>
        reportOrderEvent(
          eventName,
          { orderNumber, phone: ev.phone, customerName: ev.customerName, totalBdt: ev.totalBdt, jarCount: ev.jarCount },
          null
        )
      );
    }
    return jsonOk({ order: result.order, stockRestored: result.stockRestored });
  } catch (err) {
    return handleAdminError(err);
  }
}
