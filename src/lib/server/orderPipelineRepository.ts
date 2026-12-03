import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { clearServerStoreSettingsCache } from '../chatbot/firestoreRest';
import { runAdminDbTask } from '../firebaseAdmin';
import {
  COLLECTION_LABELS,
  ORDER_STATUS_LABELS,
  SETTLEMENT_LABELS,
  cancellationRestoresStock,
  customerFacingStatus,
  defaultTracksForStatus,
  validatePipelineUpdate,
  type PipelineUpdateInput,
} from '../orders/pipeline';
import type { CollectionStatus, OrderStatus, PaymentStatus, SettlementStatus } from '../storeTypes';

export type PipelineUpdateResult =
  | {
      ok: true;
      order: {
        orderNumber: string;
        status: OrderStatus;
        collectionStatus?: CollectionStatus;
        collectedAmountBdt?: number;
        settlementStatus?: SettlementStatus;
        paymentStatus?: PaymentStatus;
        deliveredAtIso?: string;
        returnedAtIso?: string;
        statusUpdatedAtIso: string;
      };
      stockRestored: boolean;
      eventInfo: {
        statusChanged: boolean;
        phone: string;
        customerName: string;
        totalBdt: number;
        jarCount: number;
      };
    }
  | { ok: false; status: 400 | 404 | 409; error: string };

/**
 * Atomically update an order's fulfilment / COD-collection / settlement tracks.
 * One transaction: order + public tracking doc + status history + audit log (+ stock restore on cancel).
 * Browsers never write these fields directly; this runs with the Admin SDK only.
 */
export async function updateOrderPipeline(
  orderNumber: string,
  input: PipelineUpdateInput & { note?: string },
  actor: { email: string; uid: string }
): Promise<PipelineUpdateResult> {
  return runAdminDbTask(async (db) => {
    const orderRef = db.collection('orders').doc(orderNumber);

    return db.runTransaction(async (tx): Promise<PipelineUpdateResult> => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) return { ok: false, status: 404, error: 'Order not found.' };
      const order = snap.data() as Record<string, unknown>;

      const currentStatus = String(order.status || 'pending') as OrderStatus;
      const totalBdt = Number(order.totalBdt) || 0;
      const currentCollection = order.collectionStatus as CollectionStatus | undefined;
      const currentSettlement = order.settlementStatus as SettlementStatus | undefined;

      const check = validatePipelineUpdate(
        { status: currentStatus, totalBdt, collectionStatus: currentCollection, settlementStatus: currentSettlement },
        input
      );
      if (!check.ok) return { ok: false, status: 409, error: check.error };
      if (input.paymentStatus && String(order.paymentMethod || 'cod') === 'cod') {
        return { ok: false, status: 409, error: 'A cash on delivery order has no advance payment to verify.' };
      }
      const currentPayment = order.paymentStatus as PaymentStatus | undefined;

      const nextStatus = input.status ?? currentStatus;
      const statusChanged = nextStatus !== currentStatus;
      const nowIso = new Date().toISOString();

      const defaults = statusChanged
        ? defaultTracksForStatus(nextStatus, { collectionStatus: currentCollection, settlementStatus: currentSettlement })
        : {};
      const nextCollection = input.collectionStatus ?? defaults.collectionStatus ?? currentCollection;
      const nextSettlement = input.settlementStatus ?? defaults.settlementStatus ?? currentSettlement;

      let collectedAmount: number | undefined = Number(order.collectedAmountBdt) || undefined;
      if (input.collectionStatus === 'collected') collectedAmount = totalBdt;
      else if (input.collectionStatus === 'partial') collectedAmount = Number(input.collectedAmountBdt);
      else if (input.collectionStatus === 'awaiting' || input.collectionStatus === 'failed') collectedAmount = 0;

      const phone = String(order.phone || '');
      const trackingRef = db.collection('order_tracking').doc(`${orderNumber}_${phone}`);
      const restoreStock = statusChanged && nextStatus === 'cancelled' && cancellationRestoresStock(currentStatus);
      const storeRef = db.collection('store_settings').doc('main');
      const [trackingSnap, storeSnap] = await Promise.all([
        tx.get(trackingRef),
        restoreStock ? tx.get(storeRef) : Promise.resolve(null),
      ]);

      // Verifying a payment alone moves nothing in fulfilment, so it keeps the status timestamp.
      const paymentOnly = Boolean(
        input.paymentStatus && !input.status && !input.collectionStatus && !input.settlementStatus
      );
      const orderUpdate: Record<string, unknown> = {
        status: nextStatus,
        ...(paymentOnly ? {} : { statusUpdatedAtIso: nowIso }),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (nextCollection) orderUpdate.collectionStatus = nextCollection;
      if (collectedAmount !== undefined) orderUpdate.collectedAmountBdt = collectedAmount;
      if (nextSettlement) orderUpdate.settlementStatus = nextSettlement;
      if (input.paymentStatus) orderUpdate.paymentStatus = input.paymentStatus;
      if (statusChanged && nextStatus === 'delivered') orderUpdate.deliveredAtIso = nowIso;
      if (statusChanged && nextStatus === 'returned') orderUpdate.returnedAtIso = nowIso;
      tx.update(orderRef, orderUpdate);

      if (trackingSnap.exists) {
        tx.update(trackingRef, {
          status: customerFacingStatus(nextStatus),
          ...(input.paymentStatus ? { paymentStatus: input.paymentStatus } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      if (restoreStock && storeSnap?.exists) {
        let q500 = Number(order.qty500g) || 0;
        let q1k = Number(order.qty1kg) || 0;
        if (q500 === 0 && q1k === 0) {
          const legacyQty = Math.max(0, Number(order.qty) || 0);
          if (order.weight === '500g') q500 = legacyQty;
          else if (order.weight === '1kg') q1k = legacyQty;
        }
        const stockPatch: Record<string, unknown> = {
          ...(q500 > 0 ? { stock500g: FieldValue.increment(q500) } : {}),
          ...(q1k > 0 ? { stock1kg: FieldValue.increment(q1k) } : {}),
        };
        if (Object.keys(stockPatch).length > 0) {
          tx.update(storeRef, stockPatch);
        }
      }

      const parts: string[] = [];
      if (statusChanged) parts.push(`Status ${ORDER_STATUS_LABELS[currentStatus]} → ${ORDER_STATUS_LABELS[nextStatus]}`);
      if (nextCollection && nextCollection !== currentCollection) parts.push(`COD: ${COLLECTION_LABELS[nextCollection]}`);
      if (nextSettlement && nextSettlement !== currentSettlement) parts.push(`Settlement: ${SETTLEMENT_LABELS[nextSettlement]}`);
      if (input.paymentStatus && input.paymentStatus !== currentPayment) {
        parts.push(`Payment: ${input.paymentStatus.replace('_', ' ')}`);
      }
      if (restoreStock) parts.push('stock restored');
      const summary = `${parts.join('; ') || 'No change'}${input.note ? ` — ${input.note.slice(0, 200)}` : ''}`;

      tx.set(db.collection('order_audit_logs').doc(), {
        orderNumber,
        action: 'status_updated',
        actorType: 'admin',
        summary,
        previousStatus: currentStatus,
        nextStatus,
        metadata: {
          actor: actor.email,
          collectionStatus: nextCollection ?? null,
          settlementStatus: nextSettlement ?? null,
          collectedAmountBdt: collectedAmount ?? null,
          paymentStatus: input.paymentStatus ?? currentPayment ?? null,
        },
        createdAt: Timestamp.now(),
      });
      tx.set(db.collection('order_status_history').doc(), {
        orderNumber,
        from: currentStatus,
        to: nextStatus,
        collectionStatus: nextCollection ?? null,
        settlementStatus: nextSettlement ?? null,
        actorEmail: actor.email,
        note: input.note ? input.note.slice(0, 200) : '',
        atIso: nowIso,
      });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'order.pipeline_update',
        resource: `orders/${orderNumber}`,
        actorEmail: actor.email,
        actorUid: actor.uid,
        before: { status: currentStatus, collectionStatus: currentCollection ?? null, settlementStatus: currentSettlement ?? null, paymentStatus: currentPayment ?? null },
        after: { status: nextStatus, collectionStatus: nextCollection ?? null, settlementStatus: nextSettlement ?? null, paymentStatus: input.paymentStatus ?? currentPayment ?? null },
        atIso: nowIso,
      });

      return {
        ok: true,
        stockRestored: restoreStock,
        eventInfo: {
          statusChanged,
          phone,
          customerName: String(order.customerName || ''),
          totalBdt,
          jarCount: Number(order.qty) || 0,
        },
        order: {
          orderNumber,
          status: nextStatus,
          collectionStatus: nextCollection,
          collectedAmountBdt: collectedAmount,
          settlementStatus: nextSettlement,
          ...(input.paymentStatus ? { paymentStatus: input.paymentStatus } : {}),
          deliveredAtIso: statusChanged && nextStatus === 'delivered' ? nowIso : (order.deliveredAtIso as string | undefined),
          returnedAtIso: statusChanged && nextStatus === 'returned' ? nowIso : (order.returnedAtIso as string | undefined),
          statusUpdatedAtIso: paymentOnly ? String(order.statusUpdatedAtIso || '') : nowIso,
        },
      };
    });
  }).then((res) => {
    if (res.ok && res.stockRestored) {
      clearServerStoreSettingsCache();
    }
    return res;
  });
}
