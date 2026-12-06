import { DELIVERY_FEE_MISSING } from '../../../src/lib/orders/money';
import { disabledSlotsInOrder } from '../../../src/lib/packages/packages';
import { getEnabledSlotsBestEffort } from '../../../src/lib/server/packagesRepository';
import { reportOrderEvent } from '../../../src/lib/server/metaCapi';
import { markLeadConvertedByPhone } from '../../../src/lib/server/leadsRepository';
import { computeOrderCogs } from '../../../src/lib/finance/profit';
import { getFinanceSettingsBestEffort } from '../../../src/lib/server/financeRepository';
import {
  getEffectiveMaxJarsPerOrder,
  isStorefrontOrderingReady,
  type OrderRecord,
} from '../../../src/lib/storeTypes';
import { CHATBOT_BUILD_CONFIG } from '../../../src/lib/chatbot/build-config';
import {
  checkAndIncrementFirestoreRateLimit,
  checkOrderIdempotency,
  checkRecentOrderFingerprint,
  createServerOrderAtomically,
  fetchServerCouponByCode,
  fetchServerStoreSettings,
} from '../../../src/lib/chatbot/firestoreRest';
import { checkCompositeOrderRateLimit } from '../../../src/lib/chatbot/rateLimit';
import {
  assessAddressCompleteness,
  assessOrderRiskSignals,
  buildDuplicateFingerprintHash,
  computeOrderPricingInPoisha,
  generateOrderNumber,
  getDispatchWindowInfo,
  isValidBangladeshPhone,
  normalizeVariantQuantities,
  resolveConfiguredDistrictAndZone,
  tryCreateSignedOrderToken,
  verifySignedOrderToken,
} from '../../../src/lib/chatbot/orderToken';
import { sanitizeUserText } from '../../../src/lib/chatbot/security';
import { sanitizeChannelSource } from '../../../src/lib/chatbot/schema';
import { dispatchWebhookWithRetry, notificationLogs } from '../../../src/lib/serverState';
import { scheduleAfterResponse } from '../../../src/lib/server/afterResponse';
import { verifySameOriginAndCsrf } from '../../../src/lib/server/requestSecurity';

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return Response.json(
      { ok: false, code: csrf.reason, error: 'Invalid request origin header.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ ok: false, error: 'Invalid request body.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  if (Buffer.byteLength(rawBody, 'utf8') > CHATBOT_BUILD_CONFIG.MAX_BODY_BYTES) {
    return Response.json({ ok: false, error: 'Payload too large.' }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rawBody || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Response.json(
        { ok: false, code: 'invalid_json', error: 'Request body must be a JSON object.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: 'Malformed JSON body.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  const uiLang: 'en' | 'bn' = body.uiLang === 'bn' ? 'bn' : 'en';
  const bn = uiLang === 'bn';

  if (typeof body.website === 'string' && body.website.trim().length > 0) {
    return Response.json(
      {
        ok: false,
        code: 'bot_rejected',
        error: bn ? 'অনুরোধটি গ্রহণ করা যায়নি।' : 'Request could not be processed.',
      },
      { status: 400 }
    );
  }

  const confirmationToken = String(body.confirmationToken || '').trim();
  const sessionId = sanitizeUserText(String(body.sessionId || ''), 64);
  const sourceChannel = sanitizeChannelSource(body.sourceChannel, 'web');

  let orderRate: Awaited<ReturnType<typeof checkCompositeOrderRateLimit>>;
  try {
    orderRate = await checkCompositeOrderRateLimit({
      request,
      sessionId: sessionId || 'anon_order',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('ORDER_TOKEN_SECRET')) {
      return Response.json(
        {
          ok: false,
          code: 'order_secret_missing',
          error: bn
            ? 'দুঃখিত, অনলাইন অর্ডার কনফার্মেশন সিস্টেমটি সাময়িকভাবে কনফিগার করা নেই। অনুগ্রহ করে সরাসরি ফোন বা WhatsApp-এ অর্ডার করুন।'
            : 'Online order confirmation is temporarily unavailable due to server configuration. Please order directly via Phone or WhatsApp.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    throw err;
  }

  const jsonResp = (data: Record<string, unknown>, status = 200) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    };
    if (orderRate.setCookieHeader) {
      headers['Set-Cookie'] = orderRate.setCookieHeader;
    }
    return new Response(JSON.stringify(data), { status, headers });
  };

  if (!orderRate.allowed) {
    return jsonResp(
      {
        ok: false,
        code: 'rate_limit',
        retryAfterSec: orderRate.retryAfterSec,
        error: bn
          ? 'অনেক দ্রুত অর্ডার অনুরোধ পাঠানো হয়েছে। অনুগ্রহ করে ১ মিনিট পর চেষ্টা করুন।'
          : 'Too many order attempts right now. Please wait a minute and try again.',
      },
      429
    );
  }

  if (!confirmationToken || !sessionId) {
    return jsonResp(
      {
        ok: false,
        code: 'missing_token',
        error: bn
          ? 'অর্ডার কনফার্মেশন টোকেন পাওয়া যায়নি। অনুগ্রহ করে আবার সারাংশ তৈরি করুন।'
          : 'Confirmation token is missing. Please prepare a fresh order summary.',
      },
      400
    );
  }

  // 1. Verify HMAC signature, previewHash integrity, and 10-min expiry
  const verified = verifySignedOrderToken(confirmationToken);
  if (!verified.ok) {
    if (verified.reason === 'order_secret_missing') {
      console.error(JSON.stringify({ event: 'order_token_error', code: 'order_secret_missing' }));
      return jsonResp(
        {
          ok: false,
          code: 'order_secret_missing',
          error: bn
            ? 'দুঃখিত, অনলাইন অর্ডার কনফার্মেশন সিস্টেমটি সাময়িকভাবে কনফিগার করা নেই। অনুগ্রহ করে সরাসরি ফোন বা WhatsApp-এ অর্ডার করুন।'
            : 'Online order confirmation is temporarily unavailable due to server configuration. Please order directly via Phone or WhatsApp.',
        },
        503
      );
    }
    const isExpired = verified.reason === 'expired_token';
    return jsonResp(
      {
        ok: false,
        code: verified.reason,
        error: isExpired
          ? bn
            ? 'অর্ডার কনফার্মেশনের সময় (১০ মিনিট) শেষ হয়ে গেছে। অনুগ্রহ করে নতুন করে সারাংশ দেখে কনফার্ম করুন।'
            : 'This order confirmation link expired (10-minute limit). Please generate a fresh order summary.'
          : bn
            ? 'অর্ডার কনফার্মেশন টোকেনটি বৈধ নয়।'
            : 'Invalid or tampered order confirmation token.',
      },
      400
    );
  }

  const payload = verified.payload;

  // 2. Enforce session ownership
  if (payload.sessionId !== sessionId) {
    return jsonResp(
      {
        ok: false,
        code: 'session_mismatch',
        error: bn
          ? 'সেশন মিলছে না। অনুগ্রহ করে বর্তমান চ্যাটে নতুন সারাংশ নিন।'
          : 'Session ownership mismatch. Please generate a new order summary in this session.',
      },
      403
    );
  }

  const normVariants = normalizeVariantQuantities({
    weight: payload.weight,
    qty: payload.qty,
    qty500g: payload.qty500g,
    qty1kg: payload.qty1kg,
  });

  // 3. Revalidate order data integrity
  if (
    normVariants.totalQty < 1 ||
    normVariants.totalQty > CHATBOT_BUILD_CONFIG.MAX_QTY_PER_ORDER ||
    !isValidBangladeshPhone(payload.phone)
  ) {
    return jsonResp(
      {
        ok: false,
        code: 'invalid_order_data',
        error: bn
          ? 'অর্ডার তথ্য বা মোবাইল নম্বর সঠিক নয়।'
          : 'Invalid quantity or Bangladesh mobile number.',
      },
      400
    );
  }

  const zoneCheck = resolveConfiguredDistrictAndZone(
    payload.district,
    payload.deliveryZone,
    `${payload.area} ${payload.address}`
  );
  if (!zoneCheck.valid) {
    return jsonResp(
      {
        ok: false,
        code: 'unsupported_delivery_area',
        error: bn
          ? 'ডেলিভারি জেলাটি কনফিগারকৃত এলাকায় পাওয়া যায়নি।'
          : 'Selected delivery district is not configured.',
      },
      400
    );
  }

  if (
    (payload.paymentMethod === 'bkash' || payload.paymentMethod === 'nagad') &&
    payload.txnId.trim().length < 4
  ) {
    return jsonResp(
      {
        ok: false,
        code: 'missing_txn_id',
        error: bn
          ? 'bKash/Nagad পেমেন্টের জন্য বৈধ Transaction ID প্রয়োজন।'
          : 'A valid Transaction ID is required for bKash/Nagad orders.',
      },
      400
    );
  }

  // 4. Compute fingerprint + fetch live settings, coupon, idempotency, fingerprint & slots in ONE parallel batch.
  const fingerprintHash = buildDuplicateFingerprintHash({
    phone: payload.phone,
    district: zoneCheck.canonicalDistrict,
    address: payload.address,
    qty500g: normVariants.qty500g,
    qty1kg: normVariants.qty1kg,
  });

  const isTestMode =
    process.env.NODE_ENV === 'test' || process.env.DESHI_GEE_TEST_MODE === '1';

  const duplicateFingerprintPromise = isTestMode
    ? checkRecentOrderFingerprint(fingerprintHash)
    : Promise.race([
        checkRecentOrderFingerprint(fingerprintHash),
        new Promise<{ duplicateFound: boolean; recentOrderNumber?: string }>((resolve) =>
          setTimeout(() => resolve({ duplicateFound: false }), 700)
        ),
      ]);

  const [existingIdem, settings, coupon, duplicateCheck, enabledSlots, financeSettings] =
    await Promise.all([
      checkOrderIdempotency(payload.idempotencyKey, { ramOnly: !isTestMode }),
      fetchServerStoreSettings(),
      payload.couponCode ? fetchServerCouponByCode(payload.couponCode) : Promise.resolve(null),
      duplicateFingerprintPromise,
      getEnabledSlotsBestEffort(),
      getFinanceSettingsBestEffort(),
    ]);

  // Duplicate idempotency check (same session+phone+items+total+area within 10 min returns original order)
  if (existingIdem.found && existingIdem.orderNumber) {
    return jsonResp({
      ok: true,
      duplicatePrevented: true,
      orderNumber: existingIdem.orderNumber,
      trackingHref: `/track?order=${encodeURIComponent(existingIdem.orderNumber)}`,
      notificationStatus: 'already_processed',
      message: bn
        ? `ধন্যবাদ! আপনার অর্ডারটি ইতোমধ্যে গ্রহণ করা হয়েছে। অর্ডার নম্বর: ${existingIdem.orderNumber}।`
        : `Your order has already been received cleanly. Order ID: ${existingIdem.orderNumber}.`,
    });
  }

  if (!isStorefrontOrderingReady(settings)) {
    return jsonResp(
      {
        ok: false,
        code: 'ordering_not_available',
        error: bn
          ? 'স্টোরের মূল্য ও ডেলিভারি চার্জ এখনো নির্ধারিত হয়নি। অর্ডার গ্রহণ সাময়িকভাবে বন্ধ আছে।'
          : 'Ordering not available yet. Store prices and delivery fees have not been confirmed by the owner.',
      },
      503
    );
  }

  const maxJarsAllowed = getEffectiveMaxJarsPerOrder(settings);
  if (normVariants.totalQty > maxJarsAllowed) {
    return jsonResp(
      {
        ok: false,
        code: 'max_jars_exceeded',
        error: bn
          ? `এক অর্ডারে সর্বোচ্চ ${maxJarsAllowed}টি জার অর্ডার করা যাবে। বড় অর্ডারের জন্য আমাদের টিমের সাথে যোগাযোগ করুন।`
          : `Maximum ${maxJarsAllowed} jars per order. Please contact our team for bulk orders.`,
      },
      400
    );
  }

  const livePricing = computeOrderPricingInPoisha({
    settings,
    weight: normVariants.primaryWeight,
    qty: normVariants.totalQty,
    qty500g: normVariants.qty500g,
    qty1kg: normVariants.qty1kg,
    deliveryZone: zoneCheck.deliveryZone,
    paymentMethod: payload.paymentMethod,
    coupon,
    maxTotalQty: maxJarsAllowed,
  });

  if (livePricing.unpricedWeights.length > 0) {
    const weightsList = livePricing.unpricedWeights.join(', ');
    return jsonResp(
      {
        ok: false,
        code: 'price_not_configured',
        unpricedWeights: livePricing.unpricedWeights,
        error: bn
          ? `${weightsList} জারের মূল্য এখনো নির্ধারিত হয়নি। অনুগ্রহ করে অন্য সাইজ বেছে নিন।`
          : `The price for ${weightsList} is not set yet. Please choose another jar size.`,
      },
      409
    );
  }

  if (livePricing.deliveryFeeMissing) {
    return jsonResp(
      {
        ok: false,
        code: DELIVERY_FEE_MISSING.code,
        deliveryZone: zoneCheck.deliveryZone,
        error: bn ? DELIVERY_FEE_MISSING.bn : DELIVERY_FEE_MISSING.en,
      },
      409
    );
  }

  if (!livePricing.stockSufficient) {
    return jsonResp(
      {
        ok: false,
        outOfStock: true,
        insufficientWeights: livePricing.insufficientWeights,
        availableStock: livePricing.availableStock,
        error: bn
          ? `দুঃখিত, ${livePricing.insufficientWeights.join(', ')} সাইজের পর্যাপ্ত স্টক এখন নেই।`
          : `Sorry, insufficient stock for ${livePricing.insufficientWeights.join(', ')} right now.`,
      },
      409
    );
  }

  // If subtotal, unit price, delivery charge, discount, or total changed since preview, require fresh confirmation
  if (
    livePricing.subtotalBdt !== payload.subtotalBdt ||
    livePricing.deliveryFeeBdt !== payload.deliveryFeeBdt ||
    livePricing.discountBdt !== payload.discountBdt ||
    livePricing.totalBdt !== payload.totalBdt
  ) {
    const refreshed = tryCreateSignedOrderToken({
      sessionId: payload.sessionId,
      draft: {
        weight: livePricing.primaryWeight,
        qty: livePricing.totalQty,
        qty500g: livePricing.qty500g,
        qty1kg: livePricing.qty1kg,
        customerName: payload.customerName,
        phone: payload.phone,
        district: zoneCheck.canonicalDistrict,
        area: payload.area,
        address: payload.address,
        deliveryZone: zoneCheck.deliveryZone,
        paymentMethod: payload.paymentMethod,
        txnId: payload.txnId,
        couponCode: livePricing.couponEvaluation?.valid ? payload.couponCode : '',
        note: payload.note,
      },
      pricing: {
        qty500g: livePricing.qty500g,
        qty1kg: livePricing.qty1kg,
        itemsSummary: livePricing.itemsSummary,
        unitPriceBdt: livePricing.unitPriceBdt,
        subtotalBdt: livePricing.subtotalBdt,
        deliveryFeeBdt: livePricing.deliveryFeeBdt,
        discountBdt: livePricing.discountBdt,
        totalBdt: livePricing.totalBdt,
      },
    });

    if (!refreshed.ok) {
      return jsonResp(
        {
          ok: false,
          code: 'order_secret_missing',
          error: bn
            ? 'অর্ডার কনফার্মেশন সিস্টেম কনফিগার করা নেই। অনুগ্রহ করে সরাসরি সাপোর্টে যোগাযোগ করুন।'
            : 'Order confirmation signing is unavailable. Please contact support directly.',
        },
        503
      );
    }

    const dispatchInfo = getDispatchWindowInfo(settings);

    return jsonResp(
      {
        ok: false,
        priceChanged: true,
        error: bn
          ? `দাম, কুপন বা ডেলিভারি চার্জ হালনাগাদ হয়েছে। নতুন সর্বমোট ৳${livePricing.totalBdt}। অনুগ্রহ করে আপডেট করা সারাংশ দেখে পুনরায় কনফার্ম করুন।`
          : `Live pricing, coupon eligibility, or delivery fees updated (new total: ৳${livePricing.totalBdt}). Please review the updated summary and confirm again.`,
        updatedSummary: {
          productName: bn ? settings.productNameBn : settings.productNameEn,
          weight: livePricing.primaryWeight,
          qty: livePricing.totalQty,
          qty500g: livePricing.qty500g,
          qty1kg: livePricing.qty1kg,
          variantLines: livePricing.variantBreakdown,
          itemsSummary: livePricing.itemsSummary,
          unitPriceBdt: livePricing.unitPriceBdt,
          subtotalBdt: livePricing.subtotalBdt,
          deliveryFeeBdt: livePricing.deliveryFeeBdt,
          discountBdt: livePricing.discountBdt,
          totalBdt: livePricing.totalBdt,
          customerName: payload.customerName,
          phone: payload.phone,
          district: zoneCheck.canonicalDistrict,
          area: payload.area,
          deliveryArea: `${payload.area}, ${zoneCheck.canonicalDistrict}`,
          deliveryZone: zoneCheck.deliveryZone,
          address: payload.address,
          note: payload.note,
          txnId: payload.txnId,
          couponCode: livePricing.couponEvaluation?.valid ? payload.couponCode : '',
          paymentMethod: payload.paymentMethod,
          confirmationToken: refreshed.token,
          expiresAt: refreshed.payload.exp,
          confirmed: false,
          orderState: 'summary_shown',
          estimatedDelivery: livePricing.estimatedDelivery,
          dispatchCutoffNote: bn ? dispatchInfo.noticeBn : dispatchInfo.noticeEn,
        },
      },
      409
    );
  }

  // 6. Enforce per-phone hourly (3/hr) and daily (5/day) caps
  const [phoneHourly, phoneDaily] = await Promise.all([
    checkAndIncrementFirestoreRateLimit(
      `order_phone_hr_${payload.phone}`,
      CHATBOT_BUILD_CONFIG.ORDER_PHONE_PER_HOUR,
      60 * 60 * 1000
    ),
    checkAndIncrementFirestoreRateLimit(
      `order_phone_day_${payload.phone}`,
      CHATBOT_BUILD_CONFIG.ORDER_PHONE_PER_DAY,
      24 * 60 * 60 * 1000
    ),
  ]);

  if (!phoneHourly.allowed || !phoneDaily.allowed) {
    return jsonResp(
      {
        ok: false,
        code: 'phone_order_limit',
        error: bn
          ? 'এই মোবাইল নম্বর থেকে স্বল্প সময়ে অনেক অর্ডার করা হয়েছে। অতিরিক্ত সহায়তার জন্য সরাসরি ফোন বা WhatsApp-এ যোগাযোগ করুন।'
          : 'Maximum chatbot order limit reached for this phone number. Please contact our support team for assistance.',
      },
      429
    );
  }

  // 7. Build OrderRecord with Risk Signals + Atomic Stock Lock Commit
  const addressCheck = assessAddressCompleteness(
    payload.address,
    payload.area,
    zoneCheck.canonicalDistrict
  );
  const risk = assessOrderRiskSignals({
    phone: payload.phone,
    addressComplete: addressCheck.complete,
    duplicateRecentCount: duplicateCheck.duplicateFound ? 1 : 0,
    recentOrdersLastHour: phoneHourly.count - 1,
    paymentMethod: payload.paymentMethod,
    totalBdt: livePricing.totalBdt,
    codHighValueThresholdBdt: settings.codHighValueThresholdBdt,
    codRiskThresholdScore: settings.codRiskThresholdScore,
  });

  let orderNumber = generateOrderNumber();
  const paymentStatus =
    payload.paymentMethod === 'cod' ? 'cod_due' : 'pending_verification';
  const estimatedDelivery = livePricing.estimatedDelivery;
  const itemsSummary = livePricing.itemsSummary;

  const duplicateWarning = duplicateCheck.duplicateFound
    ? bn
      ? `গত ২ ঘণ্টার মধ্যে একই ঠিকানায় অনুরূপ অর্ডার (${duplicateCheck.recentOrderNumber}) পাওয়া গেছে।`
      : `Similar order (${duplicateCheck.recentOrderNumber}) placed within the last 2 hours.`
    : '';

  const webhookTargets = [
    { channel: 'owner_webhook', url: process.env.OWNER_WEBHOOK_URL },
    { channel: 'google_sheets', url: process.env.GOOGLE_SHEETS_WEBHOOK_URL },
    { channel: 'whatsapp_api', url: process.env.WHATSAPP_WEBHOOK_URL },
    { channel: 'email_api', url: process.env.EMAIL_WEBHOOK_URL },
  ].filter((t) => Boolean(t.url));

  const disabledSlots = disabledSlotsInOrder(
    { qty500g: livePricing.qty500g, qty1kg: livePricing.qty1kg },
    enabledSlots
  );
  if (disabledSlots.length > 0) {
    return jsonResp(
      {
        ok: false,
        code: 'package_unavailable',
        error: bn
          ? `${disabledSlots.join(', ')} জারটি এখন পাওয়া যাচ্ছে না। অনুগ্রহ করে অন্য সাইজ বেছে নিন।`
          : `The ${disabledSlots.join(', ')} jar is not available right now. Please choose another size.`,
      },
      409
    );
  }

  const cogsBdt = computeOrderCogs(
    { qty500g: livePricing.qty500g, qty1kg: livePricing.qty1kg },
    financeSettings
  );

  const orderDoc: Omit<OrderRecord, 'createdAt' | 'updatedAt'> = {
    orderNumber,
    customerName: payload.customerName,
    phone: payload.phone,
    district: zoneCheck.canonicalDistrict,
    area: payload.area,
    address: payload.address,
    note: (payload.note || 'Confirmed via Desi Ghee AI Assistant').slice(0, 240),
    deliveryZone: zoneCheck.deliveryZone,
    weight: livePricing.primaryWeight,
    qty: livePricing.totalQty,
    qty500g: livePricing.qty500g,
    qty1kg: livePricing.qty1kg,
    itemsSummary,
    unitPriceBdt: livePricing.unitPriceBdt,
    subtotalBdt: livePricing.subtotalBdt,
    deliveryFeeBdt: livePricing.deliveryFeeBdt,
    discountBdt: livePricing.discountBdt,
    totalBdt: livePricing.totalBdt,
    couponCode: livePricing.couponEvaluation?.valid ? payload.couponCode : '',
    paymentMethod: payload.paymentMethod,
    paymentStatus,
    txnId: payload.txnId,
    paymentProofData: '',
    status: 'pending',
    estimatedDelivery,
    webhookStatus:
      webhookTargets.length > 0 ? 'pending_server_dispatch' : 'not_configured',
    riskScore: risk.riskScore,
    riskSignals: risk.riskSignals,
    reviewStatus: risk.reviewStatus,
    ...(duplicateWarning ? { duplicateWarning } : {}),
    codVerificationStatus:
      payload.paymentMethod === 'cod' && settings.codConfirmEnabled
        ? 'not_configured'
        : 'not_required',
    sourceChannel,
    ...(cogsBdt !== undefined ? { cogsBdt } : {}),
    attributedSessionId: sessionId.slice(0, 64),
  };

  let writeRes = await createServerOrderAtomically(
    orderDoc,
    {
      tokenId: payload.tokenId,
      sessionId: payload.sessionId,
      idemKey: payload.idempotencyKey,
    },
    {
      fingerprintHash,
      prefetchedSettings: settings,
      prefetchedCoupon: livePricing.couponEvaluation?.valid ? coupon : null,
    }
  );

  for (let collisionTry = 0; collisionTry < 2 && writeRes.orderNumberCollision; collisionTry++) {
    orderNumber = generateOrderNumber();
    orderDoc.orderNumber = orderNumber;
    writeRes = await createServerOrderAtomically(
      orderDoc,
      {
        tokenId: payload.tokenId,
        sessionId: payload.sessionId,
        idemKey: payload.idempotencyKey,
      },
      {
        fingerprintHash,
        prefetchedSettings: settings,
        prefetchedCoupon: livePricing.couponEvaluation?.valid ? coupon : null,
      }
    );
  }

  if (!writeRes.ok) {
    if (writeRes.serviceUnavailable) {
      return jsonResp(
        {
          ok: false,
          code: 'admin_sdk_unavailable',
          error: bn
            ? 'অর্ডার সিস্টেম সাময়িকভাবে অনুপলব্ধ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।'
            : 'Ordering is temporarily unavailable. Please try again shortly.',
        },
        503
      );
    }

    if (writeRes.couponExhausted) {
      return jsonResp(
        {
          ok: false,
          code: 'coupon_usage_limit_reached',
          error: bn
            ? 'এই কুপন কোডের ব্যবহারের সীমা শেষ হয়ে গেছে। কুপন ছাড়াই পুনরায় সারাংশ তৈরি করুন।'
            : 'This coupon code has reached its usage limit. Please refresh your order summary.',
        },
        409
      );
    }

    if (writeRes.outOfStock) {
      return jsonResp(
        {
          ok: false,
          outOfStock: true,
          code: 'out_of_stock',
          error: bn
            ? 'দুঃখিত, এই মুহূর্তে পর্যাপ্ত স্টক শেষ হয়ে গেছে।'
            : 'Sorry, the last available jars were just claimed by another order.',
        },
        409
      );
    }

    if (writeRes.conflict) {
      const retryIdem = writeRes.existingOrderNumber
        ? { found: true, orderNumber: writeRes.existingOrderNumber }
        : await checkOrderIdempotency(payload.idempotencyKey);
      if (retryIdem.found && retryIdem.orderNumber) {
        return jsonResp({
          ok: true,
          duplicatePrevented: true,
          orderNumber: retryIdem.orderNumber,
          trackingHref: `/track?order=${encodeURIComponent(retryIdem.orderNumber)}`,
          notificationStatus: 'already_processed',
          message: bn
            ? `ধন্যবাদ! আপনার অর্ডারটি ইতোমধ্যে গ্রহণ করা হয়েছে। অর্ডার নম্বর: ${retryIdem.orderNumber}।`
            : `Order already recorded cleanly. Order ID: ${retryIdem.orderNumber}.`,
        });
      }
      return jsonResp(
        {
          ok: false,
          code: 'token_already_used',
          error: bn
            ? 'এই কনফার্মেশন টোকেনটি একবার ব্যবহার করা হয়েছে। নতুন অর্ডারের জন্য আবার সারাংশ তৈরি করুন।'
            : 'This confirmation token has already been used.',
        },
        409
      );
    }

    return jsonResp(
      {
        ok: false,
        code: 'database_error',
        error: bn
          ? 'দুঃখিত, এই মুহূর্তে অর্ডার সংরক্ষণ করা যায়নি। অনুগ্রহ করে সরাসরি ফোন বা WhatsApp-এ যোগাযোগ করুন।'
          : 'Could not save order right now. Please contact our support team via Phone or WhatsApp.',
      },
      500
    );
  }

  // 8. Run non-critical post-order work (lead conversion, Meta CAPI, owner webhooks)
  // after sending the order confirmation so the customer gets an instant response.
  const notificationStatus: 'queued' | 'not_configured' =
    webhookTargets.length > 0 ? 'queued' : 'not_configured';

  await scheduleAfterResponse(async () => {
    const tasks: Promise<unknown>[] = [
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
    ];

    if (webhookTargets.length === 0) {
      notificationLogs.unshift({
        orderNumber,
        channel: 'webhook_dispatcher',
        status: 'skipped_unconfigured',
        detail: 'No owner notification webhook URLs configured in environment; order saved in Firestore.',
        timestamp: new Date().toISOString(),
      });
      if (notificationLogs.length > 50) notificationLogs.pop();
    } else {
      const notifyPayload = {
        orderId: orderNumber,
        orderNumber,
        product: settings.productNameEn,
        weight: livePricing.primaryWeight,
        quantity: livePricing.totalQty,
        itemsSummary,
        totalBdt: livePricing.totalBdt,
        customerName: payload.customerName,
        customerPhone: payload.phone,
        district: zoneCheck.canonicalDistrict,
        deliveryArea: payload.area,
        address: payload.address,
        note: orderDoc.note,
        paymentMethod: payload.paymentMethod,
        paymentStatus,
        reviewStatus: risk.reviewStatus,
        orderTime: new Date().toISOString(),
        source: 'chatbot',
      };

      tasks.push(
        Promise.all(
          webhookTargets.map((t) =>
            dispatchWebhookWithRetry(
              t.url as string,
              t.channel,
              notifyPayload,
              CHATBOT_BUILD_CONFIG.NOTIFICATION_RETRIES
            )
          )
        ).then((results) => {
          for (const r of results) {
            notificationLogs.unshift(r);
            if (notificationLogs.length > 50) notificationLogs.pop();
          }
        })
      );
    }

    await Promise.allSettled(tasks);
  });

  return jsonResp({
    ok: true,
    duplicatePrevented: false,
    orderNumber,
    itemsSummary,
    totalBdt: livePricing.totalBdt,
    paymentMethod: payload.paymentMethod,
    paymentStatus,
    estimatedDelivery,
    reviewStatus: risk.reviewStatus,
    riskSignals: risk.riskSignals,
    ...(duplicateWarning ? { duplicateWarning } : {}),
    notificationStatus,
    trackingToken: writeRes.trackingToken || undefined,
    trackingHref: writeRes.trackingToken
      ? `/track?token=${encodeURIComponent(writeRes.trackingToken)}`
      : `/track?order=${encodeURIComponent(orderNumber)}`,
    message:
      risk.reviewStatus === 'manual_review'
        ? bn
          ? `ধন্যবাদ! আপনার অর্ডার নম্বর ${orderNumber} গৃহীত হয়েছে। দ্রুত ভেরিফিকেশনের পর আমাদের টিম ডিসপ্যাচ নিশ্চিত করবে।`
          : `Thank you! Order ${orderNumber} has been received and queued for quick team verification before dispatch.`
        : bn
          ? `ধন্যবাদ! আপনার অর্ডারটি সফলভাবে গ্রহণ করা হয়েছে। আমাদের টিম অর্ডারটি যাচাই করে আপনাকে ফোনে যোগাযোগ করবে। আপনার অর্ডার নম্বর: ${orderNumber}।`
          : `Thank you! Your order has been received successfully. Our team will verify and call you shortly. Your Order ID: ${orderNumber}.`,
  });
}
