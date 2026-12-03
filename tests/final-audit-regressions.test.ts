import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as brainPost } from '../app/api/chatbot/brain/route';
import { POST as courierWebhookPost } from '../app/api/courier/webhook/route';
import { POST as orderPost } from '../app/api/order/route';
import { POST as prepareOrderPost } from '../app/api/orders/prepare/route';
import { POST as storefrontOrderPost } from '../app/api/orders/storefront/route';
import { POST as reviewsPost } from '../app/api/reviews/route';
import {
  applyValidatedCourierStatusToOrder,
  createServerOrderAtomically,
  getInventoryMemoryStateForTests,
  setAdminAuthOverrideForTests,
  setInventoryMemoryModeForTests,
  setOrderStorageMemoryModeForTests,
  setRateLimitMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { evaluateCouponEligibility, generateOrderNumber } from '../src/lib/chatbot/orderToken';
import { getTodayBstDateKey } from '../src/lib/chatbot/security';
import { sanitizeCms } from '../src/lib/cms/cms';
import { validateFinanceSettings } from '../src/lib/finance/profit';
import { sendDirectSms } from '../src/lib/integrations/messagingGateway';
import { clearChatbotBrainMemoryForTests } from '../src/lib/server/chatbotBrainRepository';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

describe('Final Exhaustive Audit Regressions', () => {
  const prevEnv = {
    BULK_KEY: process.env.BULKSMSBD_API_KEY,
    BULK_SENDER: process.env.BULKSMSBD_SENDER_ID,
    COURIER_SECRET: process.env.COURIER_WEBHOOK_SECRET,
  };

  beforeEach(() => {
    process.env.DESHI_GEE_TEST_MODE = '1';
    setInventoryMemoryModeForTests({ ...TEST_CONFIRMED_STORE_SETTINGS });
    setOrderStorageMemoryModeForTests(true);
    setRateLimitMemoryModeForTests(true);
    clearChatbotBrainMemoryForTests();
    setAdminAuthOverrideForTests(async (token) =>
      token === 'Bearer final-admin-token'
        ? { ok: true, email: 'owner@deshigee.com', uid: 'final-owner' }
        : { ok: false, email: '', uid: '' }
    );
  });

  afterEach(() => {
    setAdminAuthOverrideForTests(null);
    clearChatbotBrainMemoryForTests();
    setRateLimitMemoryModeForTests(false);
    setOrderStorageMemoryModeForTests(false);
    setInventoryMemoryModeForTests(null);
    process.env.BULKSMSBD_API_KEY = prevEnv.BULK_KEY;
    process.env.BULKSMSBD_SENDER_ID = prevEnv.BULK_SENDER;
    process.env.COURIER_WEBHOOK_SECRET = prevEnv.COURIER_SECRET;
  });

  it('rejects array payloads in sanitizeCms and validateFinanceSettings', () => {
    const cmsRes = sanitizeCms([]);
    assert.equal(cmsRes.ok, false);

    const finRes = validateFinanceSettings([]);
    assert.equal(finRes.ok, false);
  });

  it('rejects JSON null bodies with 400 on /api/order and /api/courier/webhook', async () => {
    const orderRes = await orderPost(
      new Request('http://localhost:3000/api/order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: 'null',
      })
    );
    assert.equal(orderRes.status, 400);

    process.env.COURIER_WEBHOOK_SECRET = 'test-courier-webhook-secret-123';
    const webhookRes = await courierWebhookPost(
      new Request('http://localhost:3000/api/courier/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-courier-secret': 'test-courier-webhook-secret-123',
        },
        body: 'null',
      })
    );
    assert.equal(webhookRes.status, 400);
  });

  it('evaluates coupon expiry against Asia/Dhaka date key', () => {
    const todayBst = getTodayBstDateKey();
    const resToday = evaluateCouponEligibility(
      {
        code: 'BSTTODAY',
        discountPct: 10,
        minSubtotalBdt: 0,
        active: true,
        expiresAt: `${todayBst}T00:00:00Z`,
        usedCount: 0,
      },
      1000,
      'cod'
    );
    assert.equal(resToday.valid, true);

    const resPast = evaluateCouponEligibility(
      {
        code: 'BSTPAST',
        discountPct: 10,
        minSubtotalBdt: 0,
        active: true,
        expiresAt: '2020-01-01',
        usedCount: 0,
      },
      1000,
      'cod'
    );
    assert.equal(resPast.valid, false);
    assert.equal(resPast.reason, 'expired');
  });

  it('treats BulkSMSBD JSON response_code 202 with empty error_message as sent', async () => {
    process.env.BULKSMSBD_API_KEY = 'bulk_test_key';
    process.env.BULKSMSBD_SENDER_ID = 'DeshiGee';
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ response_code: 202, error_message: '' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    try {
      const log = await sendDirectSms({
        toPhone: '01711112233',
        message: 'Order DG-10001 confirmed.',
        orderNumber: 'DG-10001',
      });
      assert.equal(log.status, 'sent');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('rejects disguised SVG payload in /api/reviews photo upload', async () => {
    const svgBase64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    const res = await reviewsPost(
      new Request('http://localhost:3000/api/reviews', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify({
          name: 'Test Customer',
          location: 'Dhaka',
          rating: 5,
          comment: 'Great pure ghee!',
          photoData: `data:image/png;base64,${svgBase64}`,
        }),
      })
    );
    assert.equal(res.status, 400);
  });

  it('returns 404 when dismiss_learn targets a non-existent brain item', async () => {
    const res = await brainPost(
      new Request('http://localhost:3000/api/chatbot/brain', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
          Authorization: 'Bearer final-admin-token',
        },
        body: JSON.stringify({
          action: 'dismiss_learn',
          id: 'non_existent_brain_item_999',
        }),
      })
    );
    assert.equal(res.status, 404);
  });

  it('restores stock when applyValidatedCourierStatusToOrder cancels a dispatched order', async () => {
    const orderNumber = generateOrderNumber();
    const created = await createServerOrderAtomically(
      {
        orderNumber,
        customerName: 'Courier Stock Test',
        phone: '01722223344',
        district: 'Dhaka',
        area: 'Mirpur',
        address: 'House 10, Road 2, Mirpur 10',
        note: '',
        deliveryZone: 'dhaka',
        weight: '500g',
        qty: 2,
        qty500g: 2,
        qty1kg: 1,
        itemsSummary: '500g × 2, 1kg × 1',
        unitPriceBdt: 1290,
        subtotalBdt: 2500,
        deliveryFeeBdt: 60,
        discountBdt: 0,
        couponCode: '',
        totalBdt: 2560,
        paymentMethod: 'cod',
        paymentStatus: 'cod_due',
        txnId: '',
        paymentProofData: '',
        status: 'pending',
        estimatedDelivery: '24-48 hours',
        webhookStatus: 'pending_server_dispatch',
      },
      {
        tokenId: 'tok_final_courier',
        sessionId: 'sess_final_courier',
        idemKey: 'idem_final_courier',
      }
    );
    assert.equal(created.ok, true);
    const afterCreate = getInventoryMemoryStateForTests();
    assert.equal(afterCreate?.stock500g, TEST_CONFIRMED_STORE_SETTINGS.stock500g - 2);
    assert.equal(afterCreate?.stock1kg, TEST_CONFIRMED_STORE_SETTINGS.stock1kg - 1);

    const updated = await applyValidatedCourierStatusToOrder({
      orderNumber,
      courierPartner: 'steadfast',
      consignmentId: 'SF-998877',
      rawStatus: 'returned',
      nextStatus: 'cancelled',
    });
    assert.equal(updated.ok, true);

    const afterCancel = getInventoryMemoryStateForTests();
    assert.equal(afterCancel?.stock500g, TEST_CONFIRMED_STORE_SETTINGS.stock500g);
    assert.equal(afterCancel?.stock1kg, TEST_CONFIRMED_STORE_SETTINGS.stock1kg);
  });

  it('rejects discontinued 250g orders on /api/orders/prepare and /api/orders/storefront', async () => {
    const basePayload = {
      customerName: 'Discontinued Test',
      phone: '01722223344',
      district: 'Dhaka',
      area: 'Mirpur',
      address: 'House 10, Road 2, Mirpur 10',
      deliveryZone: 'dhaka',
      paymentMethod: 'cod',
      qty250g: 1,
      qty500g: 0,
      qty1kg: 0,
    };

    const prepRes = await prepareOrderPost(
      new Request('http://localhost:3000/api/orders/prepare', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify(basePayload),
      })
    );
    assert.equal(prepRes.status, 400);

    const storeRes = await storefrontOrderPost(
      new Request('http://localhost:3000/api/orders/storefront', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify(basePayload),
      })
    );
    assert.equal(storeRes.status, 400);
  });
});
