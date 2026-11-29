import {
  AdminSdkUnavailableError,
  getAdminDb,
  isAdminSdkCredentialOrIamError,
} from '../firebaseAdmin';
import type { OrderRecord } from '../storeTypes';

function tsToIso(v: unknown): string | undefined {
  return v && typeof (v as { toDate?: () => Date }).toDate === 'function'
    ? (v as { toDate: () => Date }).toDate().toISOString()
    : undefined;
}

/** Total number of orders, or null when it cannot be counted. */
export async function countOrders(): Promise<number | null> {
  try {
    const snap = await getAdminDb().collection('orders').count().get();
    return snap.data().count;
  } catch {
    return null;
  }
}

/** The payment screenshot of one order, which the list leaves out. Empty when none was attached. */
export async function readPaymentProof(orderNumber: string): Promise<string> {
  try {
    const snap = await getAdminDb().collection('orders').doc(orderNumber).get();
    return String(snap.data()?.paymentProofData || '');
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) throw new AdminSdkUnavailableError();
    throw err;
  }
}

/** The most orders one read returns. */
export const ORDER_PAGE_MAX = 1000;

/**
 * Orders for the admin list, newest first, read with the Admin SDK so role checks happen on the
 * server. `after` is the order number of the last row already shown. Heavy fields (payment proof
 * images) are dropped; timestamps become ISO strings.
 */
export async function listOrdersForAdmin(limit = 500, after = ''): Promise<OrderRecord[]> {
  try {
    const orders = getAdminDb().collection('orders');
    let query = orders.orderBy('createdAt', 'desc');
    if (after) {
      const cursor = await orders.doc(after).get();
      if (!cursor.exists) return [];
      query = query.startAfter(cursor);
    }
    const snap = await query.limit(Math.min(Math.max(limit, 1), ORDER_PAGE_MAX)).get();
    return snap.docs.map((doc) => {
      const d = doc.data();
      return {
        ...d,
        orderNumber: String(d.orderNumber || doc.id),
        paymentProofData: '',
        createdAt: tsToIso(d.createdAt),
        updatedAt: tsToIso(d.updatedAt),
      } as unknown as OrderRecord;
    });
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) throw new AdminSdkUnavailableError();
    throw err;
  }
}

/** Orders read page by page up to `maxOrders`; `truncated` says older ones were left out. */
export async function listAllOrdersForAdmin(
  maxOrders = 10_000,
  pageSize = ORDER_PAGE_MAX
): Promise<{ orders: OrderRecord[]; truncated: boolean }> {
  const orders: OrderRecord[] = [];
  let after = '';
  while (orders.length < maxOrders) {
    const wanted = Math.min(pageSize, ORDER_PAGE_MAX, maxOrders - orders.length);
    const page = await listOrdersForAdmin(wanted, after);
    orders.push(...page);
    if (page.length < wanted) return { orders, truncated: false };
    after = page[page.length - 1].orderNumber;
  }
  return { orders, truncated: true };
}

export async function readCustomerNotes(): Promise<Record<string, { note: string; updatedAtIso: string; updatedBy: string }>> {
  try {
    const snap = await getAdminDb().collection('customer_notes').limit(2000).get();
    const out: Record<string, { note: string; updatedAtIso: string; updatedBy: string }> = {};
    for (const d of snap.docs) {
      const x = d.data();
      out[d.id] = { note: String(x.note || ''), updatedAtIso: String(x.updatedAtIso || ''), updatedBy: String(x.updatedBy || '') };
    }
    return out;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) throw new AdminSdkUnavailableError();
    throw err;
  }
}

export async function saveCustomerNote(phone: string, note: string, actor: { email: string; uid: string }): Promise<void> {
  try {
    const db = getAdminDb();
    const nowIso = new Date().toISOString();
    const ref = db.collection('customer_notes').doc(phone);
    await db.runTransaction(async (tx) => {
      const before = await tx.get(ref);
      tx.set(ref, { note, updatedAtIso: nowIso, updatedBy: actor.email });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'customer.note',
        resource: `customer_notes/${phone}`,
        actorEmail: actor.email,
        actorUid: actor.uid,
        before: before.exists ? { note: before.data()?.note ?? '' } : null,
        after: { note },
        atIso: nowIso,
      });
    });
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) throw new AdminSdkUnavailableError();
    throw err;
  }
}

/** Record who entered a manual order and where it came from (the order itself is created by the shared engine). */
export async function tagManualOrder(
  orderNumber: string,
  source: string,
  actor: { email: string; uid: string }
): Promise<void> {
  try {
    const db = getAdminDb();
    const nowIso = new Date().toISOString();
    await db.collection('orders').doc(orderNumber).update({
      orderSource: source,
      createdByEmail: actor.email,
      manualEntry: true,
    });
    await db.collection('activity_logs').add({
      action: 'order.manual_create',
      resource: `orders/${orderNumber}`,
      actorEmail: actor.email,
      actorUid: actor.uid,
      before: null,
      after: { source },
      atIso: nowIso,
    });
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) throw new AdminSdkUnavailableError();
    throw err;
  }
}

export interface OrderSignal {
  orderCount: number;
  latestOrderNumber: string;
  latestCustomerName: string;
  latestCreatedAtIso: string;
}

/** Tiny summary used for new-order alerts: one count aggregate + the latest order. No phone/address. */
export async function getOrderSignal(): Promise<OrderSignal> {
  try {
    const db = getAdminDb();
    const [count, latest] = await Promise.all([
      db.collection('orders').count().get(),
      db.collection('orders').orderBy('createdAt', 'desc').limit(1).get(),
    ]);
    const d = latest.docs[0]?.data();
    return {
      orderCount: count.data().count,
      latestOrderNumber: String(d?.orderNumber || ''),
      latestCustomerName: String(d?.customerName || ''),
      latestCreatedAtIso: tsToIso(d?.createdAt) || '',
    };
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) throw new AdminSdkUnavailableError();
    throw err;
  }
}
