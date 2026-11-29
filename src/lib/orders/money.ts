// The order money rules, shared by the order engine and the checkout forms so the total a
// customer sees is the total that gets billed. Browser-safe; amounts are computed in poisha.

import type { PaymentMethod } from '../storeTypes';

/** Terms of a coupon that is already known to be eligible for this order. */
export interface DiscountTerms {
  discountPct: number;
  /** Caps the coupon's own share, in BDT (0 or missing = no cap). */
  maxDiscountBdt?: number;
  /** false = the coupon replaces the advance payment discount. */
  stackableWithAdvance?: boolean;
  freeDelivery?: boolean;
}

export function computeOrderMoney(params: {
  subtotalBdt: number;
  /** Delivery charge for the zone before any waiver. */
  zoneFeeBdt: number;
  freeDeliveryThresholdBdt: number;
  advanceDiscountPct: number;
  paymentMethod: PaymentMethod;
  coupon: DiscountTerms | null;
}): {
  deliveryFeeBdt: number;
  discountBdt: number;
  totalBdt: number;
  freeDeliveryApplied: boolean;
} {
  const { subtotalBdt, paymentMethod, coupon } = params;
  const subtotalPoisha = subtotalBdt * 100;

  const threshold = Math.round(Number(params.freeDeliveryThresholdBdt) || 0);
  const freeDeliveryApplied = threshold > 0 && subtotalBdt >= threshold;
  const deliveryFeeBdt = freeDeliveryApplied || coupon?.freeDelivery ? 0 : params.zoneFeeBdt;

  const couponPct = coupon ? coupon.discountPct || 0 : 0;
  const allowAdvanceStack = coupon ? coupon.stackableWithAdvance !== false : true;
  const advancePct =
    paymentMethod !== 'cod' && params.advanceDiscountPct > 0 && allowAdvanceStack
      ? Math.min(25, Math.max(0, Math.round(params.advanceDiscountPct)))
      : 0;

  const couponCapBdt = coupon ? Number(coupon.maxDiscountBdt) || 0 : 0;
  let discountPoisha: number;
  if (couponCapBdt > 0 && couponPct > 0) {
    // Cap only the coupon's share, then add the advance share, never above 50% overall.
    const couponPoisha = Math.min(Math.round((subtotalPoisha * couponPct) / 100), couponCapBdt * 100);
    const advancePoisha = Math.round((subtotalPoisha * advancePct) / 100);
    discountPoisha = Math.min(couponPoisha + advancePoisha, Math.round(subtotalPoisha / 2));
  } else {
    const totalPct = Math.min(50, couponPct + advancePct);
    discountPoisha = Math.round((subtotalPoisha * totalPct) / 100);
  }
  const totalPoisha = Math.max(100, subtotalPoisha - discountPoisha + deliveryFeeBdt * 100);

  return {
    deliveryFeeBdt,
    discountBdt: Math.round(discountPoisha / 100),
    totalBdt: Math.round(totalPoisha / 100),
    freeDeliveryApplied,
  };
}
