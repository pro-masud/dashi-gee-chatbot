import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as manageOrderPost } from '../app/api/orders/manage/route';
import { POST as prepareOrderPost } from '../app/api/orders/prepare/route';
import { POST as storefrontOrderPost } from '../app/api/orders/storefront/route';
import {
  getOrderStorageMemoryStateForTests,
  setCouponsMemoryForTests,
  setInventoryMemoryModeForTests,
  setOrderStorageMemoryModeForTests,
  setRateLimitMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { recommendJarVariant } from '../src/lib/chatbot/intentRouter';
import { generateLiveFallbackReply } from '../src/lib/chatbot/liveFallbackEngine';
import { computeOrderPricingInPoisha } from '../src/lib/chatbot/orderToken';
import { buildStoreFactsSnapshot } from '../src/lib/chatbot/storeFacts';
import { DEFAULT_CHATBOT_CONFIG } from '../src/lib/chatbot/types';
import { executeChatbotTool, type ToolRuntimeContext } from '../src/lib/gemini/tools';
import { resolveFreeZones, unsetDeliveryZones } from '../src/lib/orders/deliveryFees';
import { mergeOrderPages } from '../src/lib/orders/orderPages';
import { DEFAULT_ACTIVE_BATCH, type StoreSettingsDoc } from '../src/lib/storeTypes';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

const REAL_FETCH = globalThis.fetch;

/** Dhaka is priced; the nationwide charge is an empty 0, as on the live store. */
function settingsWith(
  marks: Record<string, boolean> = {},
  overrides: Partial<StoreSettingsDoc> = {}
): StoreSettingsDoc {
  const confirmed = { ...TEST_CONFIRMED_STORE_SETTINGS.ownerConfirmedFields };
  delete confirmed.outsideDhakaFee;
  return {
    ...TEST_CONFIRMED_STORE_SETTINGS,
    freeDeliveryThreshold: 0,
    outsideDhakaFee: 0,
    ...overrides,
    ownerConfirmedFields: { ...confirmed, ...marks },
  };
}
const UNSET = settingsWith();
const MARKED_FREE = settingsWith({ outsideDhakaFee: true });

const toolContext = (settings: StoreSettingsDoc): ToolRuntimeContext => ({
  sessionId: 'sess_fee_missing',
  replyLang: 'en',
  config: DEFAULT_CHATBOT_CONFIG,
  settings,
  batch: DEFAULT_ACTIVE_BATCH,
  faqs: [],
  kbDocs: [],
  isTestPlayground: false,
  collectedActions: [],
  orderState: 'collecting_details',
  handoverTriggered: false,
  detectedIntent: 'delivery',
  verifiedMonetaryAmounts: new Set<number>(),
});

const CHATTOGRAM_ORDER = {
  customerName: 'Outside Buyer',
  phone: '01711990044',
  district: 'Chattogram',
  area: 'Agrabad',
  address: 'Commercial Area Road 2 Agrabad',
  qty500g: 1,
  paymentMethod: 'cod',
};

let ipSuffix = 0;
const post = (url: string, body: unknown) =>
  new Request(`http://localhost:3000${url}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
      'x-forwarded-for': `198.51.100.${++ipSuffix}`,
    },
    body: JSON.stringify(body),
  });

describe('A delivery charge that is not set', () => {
  beforeEach(() => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ writeResults: [] }), { status: 200 })) as typeof fetch;
    process.env.ORDER_TOKEN_SECRET = 'test_fee_missing_secret_0123456789abcdef';
    process.env.TRACKING_TOKEN_SECRET = 'test_fee_missing_track_0123456789abcdef';
    setRateLimitMemoryModeForTests(true);
    setOrderStorageMemoryModeForTests(true);
    setInventoryMemoryModeForTests({ ...UNSET });
    setCouponsMemoryForTests(null);
  });

  afterEach(() => {
    globalThis.fetch = REAL_FETCH;
    setRateLimitMemoryModeForTests(false);
    setOrderStorageMemoryModeForTests(false);
    setInventoryMemoryModeForTests(null);
    setCouponsMemoryForTests(null);
  });

  it('fee_missing_rule [unit]: only a charge the customer would pay counts as missing', () => {
    const missing = (settings: StoreSettingsDoc, couponFree = false) =>
      computeOrderPricingInPoisha({
        settings,
        qty500g: 1,
        deliveryZone: 'nationwide',
        paymentMethod: 'cod',
        coupon: couponFree
          ? { code: 'FREEQA', discountPct: 0, minSubtotalBdt: 0, active: true, freeDelivery: true }
          : null,
      }).deliveryFeeMissing;

    assert.equal(missing(UNSET), true);
    assert.equal(missing(MARKED_FREE), false);
    assert.equal(missing(settingsWith({}, { outsideDhakaFee: 130 })), false);
    // A stored amount the owner explicitly un-confirmed is not billable either.
    assert.equal(missing(settingsWith({ outsideDhakaFee: false }, { outsideDhakaFee: 130 })), true);
    // Waived delivery needs no charge.
    assert.equal(missing(settingsWith({}, { freeDeliveryThreshold: 1000 })), false);
    assert.equal(missing(settingsWith({}, { freeDeliveryThreshold: 5000 })), true);
    assert.equal(missing(UNSET, true), false);
  });

  it('storefront_refuses [mock]: no order and no stock change for an unset zone', async () => {
    const res = await storefrontOrderPost(post('/api/orders/storefront', CHATTOGRAM_ORDER));
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string; error: string };
    assert.equal(body.code, 'delivery_fee_not_configured');
    assert.equal(getOrderStorageMemoryStateForTests()!.orders.size, 0);
  });

  it('storefront_set_zone [mock]: a priced zone still takes orders', async () => {
    const res = await storefrontOrderPost(
      post('/api/orders/storefront', {
        ...CHATTOGRAM_ORDER,
        district: 'Dhaka',
        area: 'Dhanmondi',
        address: 'Road 7 House 14 Dhanmondi',
      })
    );
    assert.equal(res.status, 201);
  });

  it('storefront_marked_free [mock]: a zone marked free is billed nothing for delivery', async () => {
    setInventoryMemoryModeForTests({ ...MARKED_FREE });
    const res = await storefrontOrderPost(post('/api/orders/storefront', CHATTOGRAM_ORDER));
    assert.equal(res.status, 201);
    const { order } = (await res.json()) as { order: { deliveryFeeBdt: number; totalBdt: number } };
    assert.deepEqual([order.deliveryFeeBdt, order.totalBdt], [0, MARKED_FREE.price500g]);
  });

  it('prepare_refuses [mock]: the order preview is refused too', async () => {
    const res = await prepareOrderPost(post('/api/orders/prepare', CHATTOGRAM_ORDER));
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { code: string }).code, 'delivery_fee_not_configured');
  });

  it('chat_tools_refuse [mock]: the assistant quotes no amount and prepares no order', async () => {
    const quote = (await executeChatbotTool(
      'quote_delivery',
      { district: 'Chattogram' },
      toolContext(UNSET)
    )) as { feeBdt: number | null; deliveryFeeNotSet?: boolean };
    assert.equal(quote.feeBdt, null);
    assert.equal(quote.deliveryFeeNotSet, true);

    const info = await executeChatbotTool('get_delivery_information', {}, toolContext(UNSET));
    assert.equal(info.outsideDhakaFeeBdt, null);
    assert.equal(info.insideDhakaFeeBdt, UNSET.insideDhakaFee);

    const cart = await executeChatbotTool(
      'calculate_cart_quote',
      { qty_500g: 1, district: 'Chattogram' },
      toolContext(UNSET)
    );
    assert.equal(cart.ok, false);
    assert.equal(cart.code, 'delivery_fee_not_configured');
    assert.equal('totalBdt' in cart, false);

    const summary = await executeChatbotTool(
      'prepare_order_summary',
      {
        weight: '500g',
        quantity: 1,
        customer_name: 'Outside Buyer',
        phone: '01711990044',
        district: 'Chattogram',
        area: 'Agrabad',
        address: 'Commercial Area Road 2 Agrabad',
        payment_method: 'cod',
      },
      toolContext(UNSET)
    );
    assert.equal(summary.ready, false);
    assert.equal(summary.reason, 'delivery_fee_not_configured');
  });

  const seedOrder = (orderNumber: string, deliveryZone: string, district: string) => {
    const mem = getOrderStorageMemoryStateForTests()!;
    const order = {
      orderNumber,
      phone: '01711000055',
      status: 'pending',
      weight: '500g',
      qty: 1,
      qty500g: 1,
      paymentMethod: 'cod',
      district,
      area: 'Old Area',
      deliveryZone,
      subtotalBdt: 1290,
      discountBdt: 0,
      deliveryFeeBdt: 120,
      totalBdt: 1410,
      couponCode: '',
    };
    mem.orders.set(orderNumber, { ...order } as never);
    mem.tracking.set(`${orderNumber}_01711000055`, { ...order } as never);
    return mem;
  };
  const moveToAgrabad = (orderNumber: string) =>
    manageOrderPost(
      post('/api/orders/manage', {
        action: 'edit_address',
        orderNumber,
        phone: '01711000055',
        district: 'Chattogram',
        area: 'Agrabad',
        address: 'Commercial Area Road 2 Agrabad',
      })
    );

  it('address_edit_refused [mock]: moving into an unset zone changes nothing', async () => {
    const mem = seedOrder('DG-67001', 'dhaka', 'Dhaka');
    const res = await moveToAgrabad('DG-67001');
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'delivery_fee_not_configured');
    const stored = mem.orders.get('DG-67001')!;
    assert.deepEqual([stored.district, stored.deliveryFeeBdt, stored.totalBdt], ['Dhaka', 120, 1410]);
  });

  it('address_edit_same_zone [mock]: an order keeps its charge when the zone does not change', async () => {
    const mem = seedOrder('DG-67002', 'nationwide', 'Cumilla');
    const res = await moveToAgrabad('DG-67002');
    assert.equal(res.status, 200);
    const stored = mem.orders.get('DG-67002')!;
    assert.deepEqual([stored.deliveryFeeBdt, stored.totalBdt], [120, 1410]);
  });

  it('chat_text [unit]: replies never call an unset zone free or ৳0', () => {
    const facts = buildStoreFactsSnapshot({
      settings: UNSET,
      batch: DEFAULT_ACTIVE_BATCH,
      config: DEFAULT_CHATBOT_CONFIG,
    });
    assert.equal(facts.delivery.outsideDhakaFeeBdt, null);

    const reply = (userMessage: string) =>
      generateLiveFallbackReply({
        userMessage,
        replyLang: 'en',
        settings: UNSET,
        batch: DEFAULT_ACTIVE_BATCH,
        config: DEFAULT_CHATBOT_CONFIG,
        matchedFaqs: [],
      }).replyText;

    const delivery = reply('What is the delivery charge?');
    assert.match(delivery, /Nationwide: not set yet/);
    assert.match(delivery, new RegExp(`Inside Dhaka: ৳${UNSET.insideDhakaFee}`));
    assert.doesNotMatch(delivery, /৳0\b/);
    assert.doesNotMatch(delivery, /Free delivery/i);

    const price = reply('price of 500g jar');
    assert.match(price, new RegExp(`৳${UNSET.price500g}`));
    assert.doesNotMatch(price, /Free delivery/i);

    assert.equal(recommendJarVariant({}, UNSET).qualifiesFreeDelivery, false);
  });

  it('admin_zone_marks [unit]: the admin sees unset zones and free marks are saved carefully', () => {
    assert.deepEqual(unsetDeliveryZones(UNSET), ['Nationwide']);
    assert.deepEqual(unsetDeliveryZones(MARKED_FREE), []);

    const saved = { outsideDhakaFee: 0 };
    // Newly ticked.
    assert.deepEqual(resolveFreeZones({ entered: MARKED_FREE, opened: UNSET, live: {}, saved }), {
      outsideDhakaFee: true,
    });
    // Untouched in this form: another admin's un-ticking stays.
    assert.deepEqual(
      resolveFreeZones({ entered: MARKED_FREE, opened: MARKED_FREE, live: {}, saved }),
      {}
    );
    // A charge that is saved drops the mark.
    assert.deepEqual(
      resolveFreeZones({
        entered: MARKED_FREE,
        opened: UNSET,
        live: {},
        saved: { outsideDhakaFee: 150 },
      }),
      {}
    );
  });

  it('order_pages [unit]: joining pages keeps order and drops repeats', () => {
    const rows = (...ids: string[]) => ids.map((orderNumber) => ({ orderNumber }));
    assert.deepEqual(
      mergeOrderPages(rows('DG-5', 'DG-4'), rows('DG-4', 'DG-3', 'DG-2')),
      rows('DG-5', 'DG-4', 'DG-3', 'DG-2')
    );
  });
});
