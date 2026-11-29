// What a customer may see of their own order. An allowlist, so cost price, risk scoring and any
// field staff add later stay on the server by default.

import type { OrderRecord } from '../storeTypes';

const CUSTOMER_ORDER_FIELDS = [
  'orderNumber',
  'customerName',
  'phone',
  'district',
  'area',
  'address',
  'note',
  'deliveryZone',
  'weight',
  'qty',
  'qty250g',
  'qty500g',
  'qty1kg',
  'itemsSummary',
  'unitPriceBdt',
  'subtotalBdt',
  'deliveryFeeBdt',
  'discountBdt',
  'totalBdt',
  'couponCode',
  'paymentMethod',
  'paymentStatus',
  'txnId',
  'status',
  'estimatedDelivery',
  'duplicateWarning',
] as const satisfies readonly (keyof OrderRecord)[];

export type CustomerOrder = Pick<OrderRecord, (typeof CUSTOMER_ORDER_FIELDS)[number]>;

export function toCustomerOrder(order: Partial<OrderRecord>): CustomerOrder {
  const out: Record<string, unknown> = {};
  for (const field of CUSTOMER_ORDER_FIELDS) {
    if (order[field] !== undefined) out[field] = order[field];
  }
  return out as CustomerOrder;
}
