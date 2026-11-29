import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as manageOrderPost } from '../app/api/orders/manage/route';
import { POST as storefrontOrderPost } from '../app/api/orders/storefront/route';
import {
  getOrderStorageMemoryStateForTests,
  quoteOrderAddressChange,
  setCouponsMemoryForTests,
  setInventoryMemoryModeForTests,
  setOrderStorageMemoryModeForTests,
  setRateLimitMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { DEFAULT_CHATBOT_CONFIG } from '../src/lib/chatbot/types';
import { executeChatbotTool, type ToolRuntimeContext } from '../src/lib/gemini/tools';
import { toCustomerOrder } from '../src/lib/orders/customerOrder';
import { resolveDeliveryFee } from '../src/lib/orders/money';
import { DEFAULT_ACTIVE_BATCH } from '../src/lib/storeTypes';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

const REAL_FETCH = globalThis.fetch;
// The store's fees with the free-delivery threshold switched off (0), as on the live store.
const NO_THRESHOLD = { ...TEST_CONFIRMED_STORE_SETTINGS, freeDeliveryThreshold: 0 };
const INTERNAL_FIELDS = [
  'cogsBdt',
  'riskScore',
  'riskSignals',
  'reviewStatus',
  'trackingTokenHash',
  'paymentProofData',
  'codVerificationStatus',
  'sourceChannel',
  'webhookStatus',
];

describe('Order privacy and delivery charge on address change', () => {
  beforeEach(() => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ writeResults: [] }), { status: 200 })) as typeof fetch;
    process.env.ORDER_TOKEN_SECRET = 'test_privacy_delivery_secret_0123456789abcdef';
    process.env.TRACKING_TOKEN_SECRET = 'test_privacy_delivery_track_0123456789abcdef';
    setRateLimitMemoryModeForTests(true);
    setOrderStorageMemoryModeForTests(true);
    setInventoryMemoryModeForTests({ ...NO_THRESHOLD });
    setCouponsMemoryForTests(null);
  });

  afterEach(() => {
    globalThis.fetch = REAL_FETCH;
    setRateLimitMemoryModeForTests(false);
    setOrderStorageMemoryModeForTests(false);
    setInventoryMemoryModeForTests(null);
    setCouponsMemoryForTests(null);
  });

  it('customer_order_fields [unit]: only customer fields survive', () => {
    const shown = toCustomerOrder({
      orderNumber: 'DG-1',
      totalBdt: 1280,
      cogsBdt: 700,
      riskScore: 40,
      riskSignals: ['x'],
      createdByEmail: 'staff@shop.test',
      collectedAmountBdt: 1280,
    });
    assert.deepEqual(shown, { orderNumber: 'DG-1', totalBdt: 1280 });
  });

  it('order_response_privacy [mock]: a placed order returns no internal fields', async () => {
    const res = await storefrontOrderPost(
      new Request('http://localhost:3000/api/orders/storefront', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          'x-forwarded-for': '203.0.113.120',
        },
        body: JSON.stringify({
          customerName: 'Privacy Buyer',
          phone: '01711990022',
          district: 'Dhaka',
          area: 'Dhanmondi',
          address: 'Road 7 House 14 Dhanmondi',
          qty500g: 1,
          paymentMethod: 'cod',
        }),
      })
    );
    assert.equal(res.status, 201);
    const { order } = (await res.json()) as { order: Record<string, unknown> };
    for (const field of INTERNAL_FIELDS) assert.equal(field in order, false, field);
    assert.match(String(order.orderNumber), /^DG-\d+$/);
    assert.equal(order.totalBdt, NO_THRESHOLD.price500g + NO_THRESHOLD.insideDhakaFee);
    assert.equal(order.customerName, 'Privacy Buyer');
    // The stored order still has the internal data for the admin.
    const stored = getOrderStorageMemoryStateForTests()!.orders.get(String(order.orderNumber))!;
    assert.equal(typeof stored.riskScore, 'number');
  });

  it('delivery_fee_rule [unit]: a threshold of 0 never makes delivery free', () => {
    const fee = (threshold: number, couponFreeDelivery = false) =>
      resolveDeliveryFee({
        subtotalBdt: 1290,
        zoneFeeBdt: 130,
        freeDeliveryThresholdBdt: threshold,
        couponFreeDelivery,
      }).deliveryFeeBdt;
    assert.equal(fee(0), 130);
    assert.equal(fee(2500), 130);
    assert.equal(fee(1000), 0);
    assert.equal(fee(0, true), 0);
  });

  const seedOrder = (orderNumber: string, couponCode = '') => {
    const mem = getOrderStorageMemoryStateForTests()!;
    const order = {
      orderNumber,
      phone: '01711000033',
      status: 'pending',
      weight: '500g',
      qty: 1,
      qty500g: 1,
      paymentMethod: 'cod',
      district: 'Dhaka',
      area: 'Banani',
      subtotalBdt: 1290,
      discountBdt: 0,
      deliveryFeeBdt: couponCode ? 0 : 80,
      totalBdt: couponCode ? 1290 : 1370,
      couponCode,
    };
    mem.orders.set(orderNumber, { ...order } as never);
    mem.tracking.set(`${orderNumber}_01711000033`, { ...order } as never);
    return mem;
  };
  const moveToChattogram = (orderNumber: string) =>
    manageOrderPost(
      new Request('http://localhost:3000/api/orders/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-requested-with': 'DeshiGeeStorefront' },
        body: JSON.stringify({
          action: 'edit_address',
          orderNumber,
          phone: '01711000033',
          district: 'Chattogram',
          area: 'Agrabad',
          address: 'Commercial Area Road 2 Agrabad',
        }),
      })
    );

  it('address_edit_fee [mock]: moving an order charges the new zone fee when no threshold is set', async () => {
    const mem = seedOrder('DG-66001');
    const res = await moveToChattogram('DG-66001');
    assert.equal(res.status, 200);
    assert.equal(mem.orders.get('DG-66001')!.deliveryFeeBdt, NO_THRESHOLD.outsideDhakaFee);
    assert.equal(mem.orders.get('DG-66001')!.totalBdt, 1290 + NO_THRESHOLD.outsideDhakaFee);
  });

  it('address_edit_threshold [mock]: an order above a real threshold stays free', async () => {
    setInventoryMemoryModeForTests({ ...NO_THRESHOLD, freeDeliveryThreshold: 1000 });
    const mem = seedOrder('DG-66002');
    await moveToChattogram('DG-66002');
    assert.equal(mem.orders.get('DG-66002')!.deliveryFeeBdt, 0);
  });

  it('address_edit_coupon [mock]: a free-delivery coupon keeps delivery free after the move', async () => {
    setCouponsMemoryForTests([
      { code: 'FREEQA', discountPct: 0, minSubtotalBdt: 0, active: true, freeDelivery: true },
    ]);
    const mem = seedOrder('DG-66003', 'FREEQA');
    await moveToChattogram('DG-66003');
    assert.equal(mem.orders.get('DG-66003')!.deliveryFeeBdt, 0);
    assert.equal(mem.orders.get('DG-66003')!.totalBdt, 1290);

    // The chatbot's preview of the same change must quote the same numbers.
    const quote = await quoteOrderAddressChange({
      settings: NO_THRESHOLD,
      deliveryZone: 'nationwide',
      subtotalBdt: 1290,
      discountBdt: 0,
      couponCode: 'FREEQA',
    });
    assert.deepEqual([quote.deliveryFeeBdt, quote.totalBdt], [0, 1290]);
  });

  it('chat_delivery_quote [mock]: the assistant does not call delivery free when no threshold is set', async () => {
    const ctx: ToolRuntimeContext = {
      sessionId: 'sess_delivery_quote',
      replyLang: 'en',
      config: DEFAULT_CHATBOT_CONFIG,
      settings: NO_THRESHOLD,
      batch: DEFAULT_ACTIVE_BATCH,
      faqs: [],
      kbDocs: [],
      isTestPlayground: false,
      collectedActions: [],
      orderState: 'collecting_details',
      handoverTriggered: false,
      detectedIntent: 'delivery',
      verifiedMonetaryAmounts: new Set<number>(),
    };
    const res = (await executeChatbotTool('get_delivery_information', { district: 'Chattogram' }, ctx)) as {
      queriedDistrict?: { feeBdt: number; freeDeliveryApplied: boolean };
    };
    assert.equal(res.queriedDistrict?.freeDeliveryApplied, false);
    assert.equal(res.queriedDistrict?.feeBdt, NO_THRESHOLD.outsideDhakaFee);
  });
});
