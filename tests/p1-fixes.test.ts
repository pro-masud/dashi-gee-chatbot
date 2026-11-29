import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as manageOrderPost } from '../app/api/orders/manage/route';
import { POST as storefrontOrderPost } from '../app/api/orders/storefront/route';
import { computeFreshCheckoutTotals, validateFreshCheckoutInput } from '../src/data/freshStorefrontContent';
import {
  getInventoryMemoryStateForTests,
  getOrderStorageMemoryStateForTests,
  setAdminAuthOverrideForTests,
  setInventoryMemoryModeForTests,
  setOrderStorageMemoryModeForTests,
  setRateLimitMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { computeOrderPricingInPoisha } from '../src/lib/chatbot/orderToken';
import { checkoutRequestId, clearCheckoutAttempt } from '../src/lib/orders/checkoutAttempt';
import { customersToCsv } from '../src/lib/customers/customers';
import { TrackingLookupError, trackOrderLookup } from '../src/lib/firebase';
import { mergeLeadCapture, leadsToCsv } from '../src/lib/leads/leads';
import type { CouponRecord, OrderStatus, PaymentMethod } from '../src/lib/storeTypes';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

const REAL_FETCH = globalThis.fetch;

describe('P1 fixes', () => {
  beforeEach(() => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ writeResults: [] }), { status: 200 })) as typeof fetch;
    process.env.ORDER_TOKEN_SECRET = 'test_p1_fixes_order_secret_0123456789abcdef';
    process.env.TRACKING_TOKEN_SECRET = 'test_p1_fixes_track_secret_0123456789abcdef';
    setRateLimitMemoryModeForTests(true);
    setOrderStorageMemoryModeForTests(true);
    setInventoryMemoryModeForTests({ ...TEST_CONFIRMED_STORE_SETTINGS });
    setAdminAuthOverrideForTests(async () => ({ ok: true, email: 'admin@shop.test', uid: 'admin-1' }));
  });

  afterEach(() => {
    globalThis.fetch = REAL_FETCH;
    setRateLimitMemoryModeForTests(false);
    setOrderStorageMemoryModeForTests(false);
    setInventoryMemoryModeForTests(null);
    setAdminAuthOverrideForTests(null);
  });

  it('phone_input [unit]: the form accepts what the server accepts', () => {
    for (const phone of ['01712345678', '০১৭১২৩৪৫৬৭৮', '+8801712345678', '+৮৮০ ১৭১২-৩৪৫৬৭৮']) {
      const result = validateFreshCheckoutInput({
        customerName: 'Karim Uddin',
        phone,
        district: 'Dhaka',
        address: 'House 12, Road 4, Dhanmondi',
        lang: 'bn',
      });
      assert.equal(result.ok, true, phone);
    }
  });

  it('order_totals_parity [unit]: the form total equals the billed total', () => {
    const settings = { ...TEST_CONFIRMED_STORE_SETTINGS, price500g: 1050, advanceDiscountPct: 5 };
    const base: CouponRecord = { code: 'C', discountPct: 15, minSubtotalBdt: 0, active: true };
    const cases: [coupon: CouponRecord | null, payment: PaymentMethod, qty: number][] = [
      [null, 'cod', 1],
      [null, 'bkash', 1],
      [base, 'cod', 1],
      [base, 'bkash', 1],
      [{ ...base, stackableWithAdvance: false }, 'bkash', 2],
      [{ ...base, discountPct: 0, freeDelivery: true }, 'cod', 1],
      [{ ...base, maxDiscountBdt: 100 }, 'nagad', 3],
      [{ ...base, minSubtotalBdt: 5000 }, 'cod', 1],
    ];
    for (const [coupon, paymentMethod, qty] of cases) {
      const form = computeFreshCheckoutTotals({ settings, weight: '500g', qty, zone: 'dhaka', paymentMethod, coupon });
      const billed = computeOrderPricingInPoisha({
        settings,
        qty500g: qty,
        deliveryZone: 'dhaka',
        paymentMethod,
        coupon,
      });
      const label = JSON.stringify([coupon, paymentMethod, qty]);
      assert.equal(form.totalBdt, billed.totalBdt, label);
      assert.equal(form.deliveryFeeBdt, billed.deliveryFeeBdt, label);
    }
  });

  it('order_retry [mock]: repeating a request returns the saved order and sells the jar once', async () => {
    const send = (requestId = 'a1b2c3d4e5f60718293a4b5c6d7e8f90') =>
      storefrontOrderPost(
        new Request('http://localhost:3000/api/orders/storefront', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
            'x-forwarded-for': '203.0.113.90',
          },
          body: JSON.stringify({
            customerName: 'Retry Buyer',
            phone: '01711990011',
            district: 'Dhaka',
            area: 'Dhanmondi',
            address: 'Road 7 House 14 Dhanmondi',
            qty500g: 1,
            paymentMethod: 'cod',
            requestId,
          }),
        })
      );
    // Freeze the clock so the two requests cannot straddle a minute boundary.
    const frozen = Date.now();
    const realNow = Date.now;
    Date.now = () => frozen;
    const first = await send();
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    const second = await send();
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.duplicatePrevented, true);
    assert.equal(secondBody.order.orderNumber, firstBody.order.orderNumber);
    for (const hidden of ['cogsBdt', 'riskScore', 'riskSignals', 'trackingTokenHash']) {
      assert.equal(hidden in secondBody.order, false, hidden);
    }
    // The same order from a second tab (new id, same minute) is refused, not saved twice.
    const twin = await send('ffffffffffffffffffffffffffffffff');
    Date.now = realNow;
    assert.equal(twin.status, 409);
    assert.equal((await twin.json()).code, 'order_conflict');
    assert.equal(getOrderStorageMemoryStateForTests()!.orders.size, 1);
    assert.equal(getInventoryMemoryStateForTests()!.stock500g, TEST_CONFIRMED_STORE_SETTINGS.stock500g - 1);
  });

  it('checkout_attempt [unit]: the id survives a language switch and expires', () => {
    const order = { phone: '01711000001', qty500g: 1, uiLang: 'bn' };
    const id = checkoutRequestId(order, 1_000);
    assert.equal(checkoutRequestId({ ...order, uiLang: 'en' }, 2_000), id);
    assert.notEqual(checkoutRequestId({ ...order, qty500g: 2 }, 3_000), id);
    const second = checkoutRequestId(order, 4_000);
    assert.notEqual(checkoutRequestId(order, 4_000 + 31 * 60 * 1000), second);
    clearCheckoutAttempt();
    assert.notEqual(checkoutRequestId(order, 5_000), second);
  });

  it('review_reject_cancelled [mock]: rejecting a cancelled order clears it from the review queue', async () => {
    const mem = seed('DG-55004', 'cancelled', 'cancelled');
    mem.orders.get('DG-55004')!.reviewStatus = 'manual_review';
    const stockBefore = getInventoryMemoryStateForTests()!.stock500g;
    const res = await manage({ action: 'admin_review_reject', orderNumber: 'DG-55004' });
    assert.equal(res.status, 200);
    assert.equal(mem.orders.get('DG-55004')!.reviewStatus, 'rejected');
    assert.equal(getInventoryMemoryStateForTests()!.stock500g, stockBefore);

    seed('DG-55005', 'returned', 'cancelled');
    const returned = await manage({ action: 'admin_review_reject', orderNumber: 'DG-55005' });
    assert.equal(returned.status, 400);
    assert.equal(mem.orders.get('DG-55005')!.status, 'returned');
  });

  it('tracking_errors [mock]: only a 404 means the order was not found', async () => {
    const respondWith = (status: number) => {
      globalThis.fetch = (async () => new Response('{}', { status })) as typeof fetch;
    };
    respondWith(404);
    assert.equal(await trackOrderLookup('DG-12345', '01711000000'), null);
    for (const [status, reason] of [[429, 'rate_limited'], [503, 'unavailable']] as const) {
      respondWith(status);
      await assert.rejects(
        trackOrderLookup('DG-12345', '01711000000'),
        (err) => err instanceof TrackingLookupError && err.reason === reason
      );
    }
    globalThis.fetch = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    await assert.rejects(
      trackOrderLookup('DG-12345', '01711000000'),
      (err) => err instanceof TrackingLookupError && err.reason === 'network'
    );
  });

  it('csv_formulas [unit]: exported text cannot run as a spreadsheet formula', () => {
    const lead = mergeLeadCapture(
      null,
      {
        phone: '01711000001',
        name: '=HYPERLINK("http://x.test")',
        district: 'Dhaka',
        qty250g: 0,
        qty500g: 1,
        qty1kg: 0,
        utmSource: '@source',
        utmCampaign: '+campaign',
      } as never,
      '2026-11-20T10:00:00Z'
    );
    const leads = leadsToCsv([lead]);
    assert.ok(leads.includes(`"'=HYPERLINK`));
    assert.ok(leads.includes(`"'@source"`) && leads.includes(`"'+campaign"`));
    const customers = customersToCsv([
      { phone: '01711000001', name: '-2+3', tags: [], lastOrderAtIso: '', deliveredRevenue: -5 } as never,
    ]);
    assert.ok(customers.includes(`"'-2+3"`));
    assert.ok(customers.includes(`"-5"`));
  });

  const seed = (orderNumber: string, status: OrderStatus, publicStatus: OrderStatus) => {
    const mem = getOrderStorageMemoryStateForTests()!;
    const order = { orderNumber, phone: '01711000009', status, weight: '500g', qty: 1, qty500g: 1, paymentMethod: 'cod' };
    mem.orders.set(orderNumber, { ...order } as never);
    mem.tracking.set(`${orderNumber}_01711000009`, { ...order, status: publicStatus } as never);
    return mem;
  };
  const manage = (body: Record<string, unknown>) =>
    manageOrderPost(
      new Request('http://localhost/api/orders/manage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: 'Bearer test',
        },
        body: JSON.stringify(body),
      })
    );

  it('courier_save [mock]: saving courier details leaves the fulfilment status alone', async () => {
    for (const [status, publicStatus, markShipped] of [
      ['packaging', 'processing', false],
      ['delivery_failed', 'shipped', true],
      ['returned', 'cancelled', true],
    ] as const) {
      const mem = seed('DG-55001', status, publicStatus);
      const res = await manage({
        action: 'admin_update_courier',
        orderNumber: 'DG-55001',
        courierPartner: 'steadfast',
        consignmentId: 'SF-1',
        markShipped,
      });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).nextStatus, status);
      assert.equal(mem.orders.get('DG-55001')!.status, status);
      assert.equal(mem.tracking.get('DG-55001_01711000009')!.status, publicStatus);
    }
  });

  it('review_actions [mock]: a delivered order cannot be cancelled and approval keeps the status', async () => {
    const mem = seed('DG-55002', 'delivered', 'delivered');
    const rejected = await manage({ action: 'admin_review_reject', orderNumber: 'DG-55002' });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, 'invalid_status_transition');
    assert.equal(mem.orders.get('DG-55002')!.status, 'delivered');

    seed('DG-55003', 'packaging', 'processing');
    const approved = await manage({ action: 'admin_review_approve', orderNumber: 'DG-55003' });
    assert.equal(approved.status, 200);
    assert.equal(mem.orders.get('DG-55003')!.status, 'packaging');
    assert.equal(mem.orders.get('DG-55003')!.reviewStatus, 'approved');
  });
});
