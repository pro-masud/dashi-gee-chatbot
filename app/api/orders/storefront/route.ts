import { createHash } from 'crypto';
import { NextResponse } from 'next/server';
import { DELIVERY_FEE_MISSING } from '../../../../src/lib/orders/money';
import {
  getEffectiveMaxJarsPerOrder,
  isStorefrontOrderingReady,
  type OrderRecord,
  type PaymentMethod,
  type WeightKey,
} from '../../../../src/lib/storeTypes';
import {
  checkAndIncrementFirestoreRateLimit,
  checkOrderIdempotency,
  checkRecentOrderFingerprint,
  createServerOrderAtomically,
  fetchServerCouponByCode,
  fetchServerOrderForAdmin,
  fetchServerStoreSettings,
} from '../../../../src/lib/chatbot/firestoreRest';
import { normalizeWeight } from '../../../../src/lib/chatbot/domain-guard';
import {
  assessAddressCompleteness,
  assessOrderRiskSignals,
  buildDuplicateFingerprintHash,
  buildOrderIdempotencyKey,
  computeOrderPricingInPoisha,
  generateOrderNumber,
  getDispatchWindowInfo,
  isValidBangladeshPhone,
  normalizeBangladeshPhone,
  resolveConfiguredDistrictAndZone,
} from '../../../../src/lib/chatbot/orderToken';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import { toCustomerOrder } from '../../../../src/lib/orders/customerOrder';
import { disabledSlotsInOrder } from '../../../../src/lib/packages/packages';
import { getEnabledSlotsBestEffort } from '../../../../src/lib/server/packagesRepository';
import { reportOrderEvent } from '../../../../src/lib/server/metaCapi';
import { markLeadConvertedByPhone } from '../../../../src/lib/server/leadsRepository';
import { computeOrderCogs } from '../../../../src/lib/finance/profit';
import { getFinanceSettingsBestEffort } from '../../../../src/lib/server/financeRepository';
import {
  dispatchOrderNotificationsServerSide,
  hasConfiguredOrderNotificationChannels,
} from '../../../../src/lib/integrations/orderNotify';
import { scheduleAfterResponse } from '../../../../src/lib/server/afterResponse';
import {
  isValidInternalManualOrderToken,
  validateRasterImageDataUrl,
  verifySameOriginAndCsrf,
} from '../../../../src/lib/server/requestSecurity';

const MAX_STOREFRONT_BODY_BYTES = 260 * 1024;

import { isTestProcessRuntime } from '../../../../src/lib/server/runtimeGuards';

export const dynamic = 'force-dynamic';

const RECENT_ORDER_RETRY_TTL_MS = 15 * 60_000;
const recentStorefrontOrdersByRetryKey = new Map<
  string,
  { order: ReturnType<typeof toCustomerOrder>; trackingHref: string; expiresAt: number }
>();

function cacheStorefrontRetryOrder(
  retryKey: string,
  phone: string,
  order: ReturnType<typeof toCustomerOrder>,
  trackingHref: string
): void {
  if (!retryKey || isTestProcessRuntime()) return;
  const cacheKey = `${retryKey}:${phone}`;
  if (recentStorefrontOrdersByRetryKey.size >= 500) {
    const oldest = recentStorefrontOrdersByRetryKey.keys().next().value;
    if (oldest) recentStorefrontOrdersByRetryKey.delete(oldest);
  }
  recentStorefrontOrdersByRetryKey.set(cacheKey, {
    order,
    trackingHref,
    expiresAt: Date.now() + RECENT_ORDER_RETRY_TTL_MS,
  });
}

function localizedError(
  uiLang: 'en' | 'bn',
  messageEn: string,
  messageBn: string,
  status: number,
  extra?: Record<string, unknown>
) {
  return NextResponse.json(
    {
      ok: false,
      error: uiLang === 'bn' ? messageBn : messageEn,
      messageEn,
      messageBn,
      ...(extra || {}),
    },
    { status, headers: { 'Cache-Control': 'no-store' } }
  );
}

/** The success response for an order that an earlier identical request already saved. */
async function savedOrderResponse(idemKey: string, phone: string, knownOrderNumber?: string) {
  let targetOrderNumber = knownOrderNumber;
  if (!targetOrderNumber) {
    const existing = await checkOrderIdempotency(idemKey);
    if (!existing.found || !existing.orderNumber) return null;
    targetOrderNumber = existing.orderNumber;
  }
  const order = await fetchServerOrderForAdmin(targetOrderNumber, '');
  if (!order || order.phone !== phone) return null;
  const customerOrder = toCustomerOrder(order);
  const trackingHref = `/track?order=${encodeURIComponent(order.orderNumber)}`;
  cacheStorefrontRetryOrder(idemKey, phone, customerOrder, trackingHref);
  return NextResponse.json(
    {
      ok: true,
      duplicatePrevented: true,
      order: customerOrder,
      trackingHref,
      notificationStatus: 'already_processed',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * S0-05 / Item 6: Server-side storefront checkout endpoint.
 * Validates cart & canonical pricing server-side, writes the order atomically,
 * returns localized EN/BN messages, and dispatches owner notifications directly
 * on the server without reopening /api/orders/notify to unauthenticated browsers.
 */
export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return localizedError(
      'en',
      'Invalid request origin header.',
      'অবৈধ রিকোয়েস্ট হেডার।',
      403
    );
  }

  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > MAX_STOREFRONT_BODY_BYTES) {
    return localizedError(
      'en',
      'Order payload exceeds maximum allowed size.',
      'অর্ডারের তথ্য অনুমোদিত সীমার চেয়ে বড়।',
      413
    );
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return localizedError('en', 'Invalid request body.', 'অবৈধ রিকোয়েস্ট বডি।', 400);
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_STOREFRONT_BODY_BYTES) {
    return localizedError(
      'en',
      'Order payload exceeds maximum allowed size.',
      'অর্ডারের তথ্য অনুমোদিত সীমার চেয়ে বড়।',
      413
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rawText || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return localizedError('en', 'Invalid JSON order payload.', 'অবৈধ অর্ডার ফরম্যাট।', 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return localizedError('en', 'Malformed JSON body.', 'অবৈধ JSON তথ্য।', 400);
  }

  const uiLang: 'en' | 'bn' = body.uiLang === 'bn' ? 'bn' : 'en';
  const customerName = String(body.customerName || '').trim().slice(0, 100);
  const phone = normalizeBangladeshPhone(String(body.phone || ''));
  const districtInput = String(body.district || '').trim();
  const area = String(body.area || '').trim().slice(0, 100);
  const address = String(body.address || '').trim().slice(0, 300);
  const note = String(body.note || '').trim().slice(0, 240);
  const zoneHint = String(body.deliveryZone || '').trim();
  const paymentMethod = String(body.paymentMethod || '') as PaymentMethod;
  const txnId = String(body.txnId || '').trim().slice(0, 64);
  const proofCheck = validateRasterImageDataUrl(body.paymentProofData, 180_000);
  if (!proofCheck.ok) {
    return localizedError(
      uiLang,
      proofCheck.error,
      'পেমেন্ট স্ক্রিনশট কেবল PNG, JPEG বা WebP ছবি (সর্বোচ্চ ১৮০ কেবি) হতে হবে।',
      400
    );
  }
  const paymentProofData = proofCheck.dataUrl;
  const couponCode = String(body.couponCode || '').trim().toUpperCase();

  const fallbackWeight = normalizeWeight(String(body.weight || '')) as WeightKey | null;
  const fallbackQty = Number(body.qty || 0);
  const hasSplitQtys =
    body.qty500g !== undefined ||
    body.qty1kg !== undefined;

  const qty500g = hasSplitQtys
    ? Number(body.qty500g || 0)
    : fallbackWeight === '500g'
      ? fallbackQty
      : 0;
  const qty1kg = hasSplitQtys
    ? Number(body.qty1kg || 0)
    : fallbackWeight === '1kg'
      ? fallbackQty
      : 0;
  const totalQty = qty500g + qty1kg;

  if (customerName.length < 2 || customerName.length > 100) {
    return localizedError(
      uiLang,
      'Valid full name is required.',
      'সঠিক পূর্ণ নাম লিখুন।',
      400
    );
  }
  if (!isValidBangladeshPhone(phone)) {
    return localizedError(
      uiLang,
      'Invalid Bangladesh mobile number (01XXXXXXXXX).',
      'সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)।',
      400
    );
  }

  const zoneResolved = resolveConfiguredDistrictAndZone(
    districtInput,
    zoneHint,
    `${area} ${address}`
  );
  if (!zoneResolved.valid) {
    if (zoneResolved.needsClarification && zoneResolved.suggestedDistrict) {
      return localizedError(
        uiLang,
        `Did you mean ${zoneResolved.suggestedDistrict}? Please confirm your district.`,
        `আপনি কি ${zoneResolved.suggestedDistrict} জেলা বোঝাচ্ছেন? অনুগ্রহ করে জেলা নিশ্চিত করুন।`,
        400,
        {
          code: 'district_typo_confirmation_required',
          needsClarification: true,
          suggestedDistrict: zoneResolved.suggestedDistrict,
        }
      );
    }
    return localizedError(
      uiLang,
      'Please select a valid Bangladesh district.',
      'অনুগ্রহ করে সঠিক বাংলাদেশি জেলা নির্বাচন করুন।',
      400
    );
  }
  if (area.length < 2) {
    return localizedError(
      uiLang,
      'Please enter your delivery area or thana.',
      'অনুগ্রহ করে আপনার এলাকা বা থানার নাম লিখুন।',
      400
    );
  }

  const addressCheck = assessAddressCompleteness(address, area, zoneResolved.canonicalDistrict);
  if (!addressCheck.complete) {
    return localizedError(
      uiLang,
      addressCheck.suggestionEn || 'Please enter a complete delivery address.',
      addressCheck.suggestionBn || 'অনুগ্রহ করে সম্পূর্ণ ডেলিভারি ঠিকানা লিখুন।',
      400,
      { code: addressCheck.reason || 'incomplete_address' }
    );
  }

  if (
    !Number.isInteger(qty500g) ||
    qty500g < 0 ||
    !Number.isInteger(qty1kg) ||
    qty1kg < 0 ||
    totalQty < 1 ||
    totalQty > 50
  ) {
    return localizedError(
      uiLang,
      'Total jar quantity must be between 1 and 50 jars.',
      'মোট জারের সংখ্যা ১ থেকে ৫০টির মধ্যে হতে হবে।',
      400
    );
  }
  if (!['cod', 'bkash', 'nagad'].includes(paymentMethod)) {
    return localizedError(
      uiLang,
      'Invalid payment method.',
      'সঠিক পেমেন্ট মাধ্যম নির্বাচন করুন।',
      400
    );
  }
  if ((paymentMethod === 'bkash' || paymentMethod === 'nagad') && txnId.length < 4) {
    return localizedError(
      uiLang,
      'Valid mobile payment Transaction ID is required.',
      'সঠিক বিকাশ/নগদ ট্রানজেকশন আইডি (TxnID) লিখুন।',
      400
    );
  }

  // The checkout form sends the same requestId when it retries an unchanged order.
  // Bind requestId with cart quantities, district, address, and payment method so modified checkouts never collide.
  const requestId = String(body.requestId || '');
  const retryKey = /^[A-Za-z0-9-]{16,64}$/.test(requestId)
    ? createHash('sha256')
        .update(
          `storefront-retry-v2|${phone}|${requestId}|${qty500g}|${qty1kg}|${zoneResolved.canonicalDistrict}|${address}|${paymentMethod}`
        )
        .digest('hex')
        .slice(0, 40)
    : '';

  const ipHash = hashIdentifier(`storefront_order_ip:${extractClientIp(request)}`);
  const phoneHash = hashIdentifier(`storefront_order_phone:${phone}`);
  const fingerprintHash = buildDuplicateFingerprintHash({
    phone,
    district: zoneResolved.canonicalDistrict,
    address,
    qty500g,
    qty1kg,
  });

  // Fast 0ms in-memory retry check; remote idempotency is enforced atomically in the order transaction
  // so fresh orders avoid a speculative uncached idempotency lookup before writing.
  if (retryKey && !isTestProcessRuntime()) {
    const cacheHit = recentStorefrontOrdersByRetryKey.get(`${retryKey}:${phone}`);
    if (cacheHit) {
      if (cacheHit.expiresAt > Date.now()) {
        return NextResponse.json(
          {
            ok: true,
            duplicatePrevented: true,
            order: cacheHit.order,
            trackingHref: cacheHit.trackingHref,
            notificationStatus: 'already_processed',
          },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      recentStorefrontOrdersByRetryKey.delete(`${retryKey}:${phone}`);
    }
  }

  // Fetch all required read-only data in one parallel batch (settings/slots/finance are cached on warm servers).
  const [settings, coupon, duplicateCheck, enabledSlots, financeSettings] = await Promise.all([
    fetchServerStoreSettings(),
    couponCode ? fetchServerCouponByCode(couponCode) : Promise.resolve(null),
    checkRecentOrderFingerprint(fingerprintHash),
    getEnabledSlotsBestEffort(),
    getFinanceSettingsBestEffort(),
  ]);

  // Persistent IP + phone rate limits (staff manual order bypasses shared-IP limit)
  const isInternalManualOrder = isValidInternalManualOrderToken(request);
  const [ipLimit, phoneLimit] = await Promise.all([
    isInternalManualOrder
      ? Promise.resolve({ allowed: true, retryAfterSec: 0 })
      : checkAndIncrementFirestoreRateLimit(`sf_ord_ip_${ipHash}`, 8, 300_000),
    checkAndIncrementFirestoreRateLimit(`sf_ord_ph_${phoneHash}`, 6, 300_000),
  ]);
  if (!ipLimit.allowed || !phoneLimit.allowed) {
    if (retryKey) {
      const alreadySaved = await savedOrderResponse(retryKey, phone);
      if (alreadySaved) return alreadySaved;
    }
    return localizedError(
      uiLang,
      'Too many order attempts. Please wait a few minutes.',
      'অনেকবার অর্ডার করার চেষ্টা করা হয়েছে। কয়েক মিনিট পর আবার চেষ্টা করুন।',
      429,
      { code: 'rate_limited' }
    );
  }

  if (!isStorefrontOrderingReady(settings)) {
    return localizedError(
      uiLang,
      'Ordering not available yet. Store prices and delivery fees have not been confirmed.',
      'স্টোরের মূল্য ও ডেলিভারি চার্জ এখনো নির্ধারিত হয়নি। অর্ডার গ্রহণ সাময়িকভাবে বন্ধ আছে।',
      503,
      { code: 'ordering_not_available' }
    );
  }

  const maxJarsAllowed = getEffectiveMaxJarsPerOrder(settings);
  if (totalQty > maxJarsAllowed) {
    return localizedError(
      uiLang,
      `Maximum ${maxJarsAllowed} jars per order. Please contact our team for bulk orders.`,
      `এক অর্ডারে সর্বোচ্চ ${maxJarsAllowed}টি জার অর্ডার করা যাবে।`,
      400,
      { code: 'max_jars_exceeded', maxJarsAllowed }
    );
  }

  const pricing = computeOrderPricingInPoisha({
    settings,
    qty500g,
    qty1kg,
    deliveryZone: zoneResolved.deliveryZone,
    paymentMethod,
    coupon,
    maxTotalQty: maxJarsAllowed,
  });

  if (pricing.unpricedWeights.length > 0) {
    const weightsList = pricing.unpricedWeights.join(', ');
    return localizedError(
      uiLang,
      `The price for ${weightsList} is not set yet. Please choose another jar size.`,
      `${weightsList} জারের মূল্য এখনো নির্ধারিত হয়নি। অনুগ্রহ করে অন্য সাইজ বেছে নিন।`,
      409,
      { code: 'price_not_configured', unpricedWeights: pricing.unpricedWeights }
    );
  }

  if (pricing.deliveryFeeMissing) {
    return localizedError(uiLang, DELIVERY_FEE_MISSING.en, DELIVERY_FEE_MISSING.bn, 409, {
      code: DELIVERY_FEE_MISSING.code,
      deliveryZone: zoneResolved.deliveryZone,
    });
  }

  if (!pricing.stockSufficient) {
    if (retryKey) {
      const alreadySaved = await savedOrderResponse(retryKey, phone);
      if (alreadySaved) return alreadySaved;
    }
    const weightsList = pricing.insufficientWeights.join(', ');
    return localizedError(
      uiLang,
      `Insufficient stock for ${weightsList}. Please adjust jar quantity.`,
      `${weightsList} জারের পর্যাপ্ত স্টক নেই। অনুগ্রহ করে পরিমাণ কমান।`,
      409,
      {
        outOfStock: true,
        insufficientWeights: pricing.insufficientWeights,
      }
    );
  }

  if (couponCode && pricing.couponEvaluation && !pricing.couponEvaluation.valid) {
    if (retryKey) {
      const alreadySaved = await savedOrderResponse(retryKey, phone);
      if (alreadySaved) return alreadySaved;
    }
    return localizedError(
      uiLang,
      pricing.couponEvaluation.messageEn,
      pricing.couponEvaluation.messageBn,
      400,
      { couponReason: pricing.couponEvaluation.reason }
    );
  }

  const risk = assessOrderRiskSignals({
    phone,
    addressComplete: addressCheck.complete,
    duplicateRecentCount: duplicateCheck.duplicateFound ? 1 : 0,
    recentOrdersLastHour: Math.max(0, phoneLimit.count - 1),
    paymentMethod,
    totalBdt: pricing.totalBdt,
    codHighValueThresholdBdt: settings.codHighValueThresholdBdt,
    codRiskThresholdScore: settings.codRiskThresholdScore,
  });

  const disabledSlots = disabledSlotsInOrder(
    { qty500g: pricing.qty500g, qty1kg: pricing.qty1kg },
    enabledSlots
  );
  if (disabledSlots.length > 0) {
    return localizedError(
      uiLang,
      `The ${disabledSlots.join(', ')} jar is not available right now. Please choose another size.`,
      `${disabledSlots.join(', ')} জারটি এখন পাওয়া যাচ্ছে না। অনুগ্রহ করে অন্য সাইজ বেছে নিন।`,
      409
    );
  }

  const cogsBdt = computeOrderCogs(
    { qty500g: pricing.qty500g, qty1kg: pricing.qty1kg },
    financeSettings
  );

  const dispatchWindow = getDispatchWindowInfo(settings);
  let orderNumber = generateOrderNumber();
  const paymentStatus = paymentMethod === 'cod' ? 'cod_due' : 'pending_verification';
  const duplicateWarning = duplicateCheck.duplicateFound
    ? `Similar recent order (${duplicateCheck.recentOrderNumber}) detected within 2 hours. Team will double-check before shipping.`
    : '';

  const orderDoc: Omit<OrderRecord, 'createdAt' | 'updatedAt'> = {
    orderNumber,
    customerName,
    phone,
    district: zoneResolved.canonicalDistrict,
    area,
    address,
    note,
    deliveryZone: zoneResolved.deliveryZone,
    weight: pricing.primaryWeight,
    qty: pricing.totalQty,
    qty500g: pricing.qty500g,
    qty1kg: pricing.qty1kg,
    itemsSummary: pricing.itemsSummary,
    unitPriceBdt: pricing.unitPriceBdt,
    subtotalBdt: pricing.subtotalBdt,
    deliveryFeeBdt: pricing.deliveryFeeBdt,
    discountBdt: pricing.discountBdt,
    totalBdt: pricing.totalBdt,
    couponCode: pricing.couponEvaluation?.valid ? couponCode : '',
    paymentMethod,
    paymentStatus,
    txnId: paymentMethod === 'cod' ? '' : txnId,
    paymentProofData: paymentMethod === 'cod' ? '' : paymentProofData,
    status: 'pending',
    estimatedDelivery: pricing.estimatedDelivery,
    webhookStatus: 'pending_server_dispatch',
    riskScore: risk.riskScore,
    riskSignals: risk.riskSignals,
    reviewStatus: risk.reviewStatus,
    ...(duplicateWarning ? { duplicateWarning } : {}),
    codVerificationStatus:
      paymentMethod === 'cod' && settings.codConfirmEnabled ? 'not_configured' : 'not_required',
    sourceChannel: 'web',
    ...(cogsBdt !== undefined ? { cogsBdt } : {}),
  };

  const minuteKey = buildOrderIdempotencyKey({
    sessionId: `storefront_${phoneHash}_${Math.floor(Date.now() / 60_000)}`,
    phone,
    weight: pricing.primaryWeight,
    qty: pricing.totalQty,
    qty500g: pricing.qty500g,
    qty1kg: pricing.qty1kg,
    totalBdt: pricing.totalBdt,
    deliveryArea: `${zoneResolved.deliveryZone}:${zoneResolved.canonicalDistrict}:${area}`,
  });
  // Two separate guards: the token refuses an identical order in the same minute (second tab,
  // lost retry id), and the idempotency key lets a retry find the order it already saved.
  const tokenId = `sf_${minuteKey}`;
  const idemKey = retryKey || minuteKey;

  let writeRes = await createServerOrderAtomically(
    orderDoc,
    {
      tokenId,
      sessionId: `storefront_${phoneHash}`,
      idemKey,
    },
    {
      fingerprintHash,
      prefetchedSettings: settings,
      prefetchedCoupon: pricing.couponEvaluation?.valid ? coupon : null,
    }
  );

  for (let collisionTry = 0; collisionTry < 2 && writeRes.orderNumberCollision; collisionTry++) {
    orderNumber = generateOrderNumber();
    orderDoc.orderNumber = orderNumber;
    writeRes = await createServerOrderAtomically(
      orderDoc,
      {
        tokenId,
        sessionId: `storefront_${phoneHash}`,
        idemKey,
      },
      {
        fingerprintHash,
        prefetchedSettings: settings,
        prefetchedCoupon: pricing.couponEvaluation?.valid ? coupon : null,
      }
    );
  }

  if (!writeRes.ok) {
    if (writeRes.serviceUnavailable) {
      return localizedError(
        uiLang,
        'Ordering is temporarily unavailable. Please try again shortly.',
        'অর্ডার সিস্টেম সাময়িকভাবে অনুপলব্ধ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।',
        503,
        { code: 'admin_sdk_unavailable' }
      );
    }
    // A twin request may have saved this order and taken the last jar or coupon use.
    if (writeRes.conflict || writeRes.outOfStock || writeRes.couponExhausted) {
      const alreadySaved = await savedOrderResponse(idemKey, phone, writeRes.existingOrderNumber);
      if (alreadySaved) return alreadySaved;
    }
    if (writeRes.couponExhausted) {
      return localizedError(
        uiLang,
        'This coupon code has reached its usage limit.',
        'এই কুপন কোডের ব্যবহারের সীমা শেষ হয়ে গেছে।',
        409,
        { code: 'coupon_usage_limit_reached' }
      );
    }
    if (writeRes.outOfStock) {
      return localizedError(
        uiLang,
        'Insufficient stock to complete this order.',
        'এই অর্ডার সম্পন্ন করার জন্য পর্যাপ্ত স্টক নেই।',
        409,
        { outOfStock: true }
      );
    }
    if (writeRes.conflict) {
      return localizedError(
        uiLang,
        'This order could not be saved. If you just placed the same order, check order tracking before trying again.',
        'অর্ডারটি সংরক্ষণ করা যায়নি। একই অর্ডার একটু আগে দিয়ে থাকলে আবার চেষ্টার আগে অর্ডার ট্র্যাক করে দেখুন।',
        409,
        { code: 'order_conflict' }
      );
    }
    return localizedError(
      uiLang,
      'Could not save order right now. Please try again.',
      'এই মুহূর্তে অর্ডার সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      500
    );
  }

  const hasNotifyChannels = hasConfiguredOrderNotificationChannels(orderDoc.phone);

  const remainingPrimaryStock =
    orderDoc.weight === '1kg'
      ? Math.max(0, settings.stock1kg - qty1kg)
      : Math.max(0, settings.stock500g - qty500g);

  // Run non-critical post-order work (lead conversion, Meta CAPI, owner webhooks/SMS/email)
  // after the HTTP 201 confirmation is sent so the customer never waits on third-party calls.
  await scheduleAfterResponse(async () => {
    await Promise.allSettled([
      markLeadConvertedByPhone(orderDoc.phone, orderDoc.orderNumber),
      reportOrderEvent(
        'Purchase',
        {
          orderNumber: orderDoc.orderNumber,
          phone: orderDoc.phone,
          customerName: orderDoc.customerName,
          totalBdt: orderDoc.totalBdt,
          jarCount: orderDoc.qty,
        },
        request
      ),
      dispatchOrderNotificationsServerSide({
        orderNumber: orderDoc.orderNumber,
        customerName: orderDoc.customerName,
        phone: orderDoc.phone,
        district: orderDoc.district,
        area: orderDoc.area,
        address: orderDoc.address,
        weight: orderDoc.weight,
        qty: orderDoc.qty,
        variantWeight: orderDoc.weight,
        remainingStock: remainingPrimaryStock,
        itemsSummary: orderDoc.itemsSummary,
        totalBdt: orderDoc.totalBdt,
        paymentMethod: orderDoc.paymentMethod,
        paymentStatus: orderDoc.paymentStatus,
        txnId: orderDoc.txnId,
      }),
    ]);
  });

  const customerOrder = toCustomerOrder(orderDoc);
  const trackingHref = writeRes.trackingToken
    ? `/track?token=${encodeURIComponent(writeRes.trackingToken)}`
    : `/track?order=${encodeURIComponent(orderDoc.orderNumber)}`;
  if (retryKey) {
    cacheStorefrontRetryOrder(
      retryKey,
      phone,
      customerOrder,
      `/track?order=${encodeURIComponent(orderDoc.orderNumber)}`
    );
  }

  return NextResponse.json(
    {
      ok: true,
      order: customerOrder,
      dispatchCutoffNote: dispatchWindow.noticeEn,
      dispatchCutoffNoteBn: dispatchWindow.noticeBn,
      trackingToken: writeRes.trackingToken || undefined,
      trackingHref,
      notified: false,
      notificationStatus: hasNotifyChannels ? 'queued' : 'logged_no_webhook_url',
    },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}
