import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientResolveZoneFromDistrictAndArea } from '../src/data/deshiGeeData';
import { resolvePreferredFlagshipWeight } from '../src/data/freshStorefrontContent';
import { computeOrderPricingInPoisha, resolveConfiguredDistrictAndZone } from '../src/lib/chatbot/orderToken';
import { validateCouponInput } from '../src/lib/coupons/coupons';
import { mergeSettingsForSave, resolveStockWrite } from '../src/lib/inventory/staleSave';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

test('delivery_zone_parity [unit]: the checkout form and the order API resolve the same zone', () => {
  const cases: [district: string, area: string, address: string, zone: string][] = [
    ['Dhaka', '', 'House 5, Savar', 'suburban'],
    ['Dhaka', 'Rupganj', 'Main Road', 'suburban'],
    ['Dhaka', '', 'House 2, Siddhirganj', 'suburban'],
    ['Dhaka', 'Mirpur', 'House 5, Road 2', 'dhaka'],
    ['Chapainawabganj', '', 'Main Road, Chapainawabganj', 'nationwide'],
    ['Sylhet', '', 'Savar Tower, Zindabazar', 'nationwide'],
    ['Gazipur', '', 'Board Bazar', 'suburban'],
    ['Bhola', '', 'Sadar Road', 'remote'],
  ];
  for (const [district, area, address, zone] of cases) {
    const client = clientResolveZoneFromDistrictAndArea(district, area, address);
    // The form sends its own zone as a hint, exactly like this.
    const server = resolveConfiguredDistrictAndZone(district, client, `${area || district} ${address}`);
    assert.equal(client, zone, `client: ${district} / ${area} / ${address}`);
    assert.equal(server.deliveryZone, zone, `server: ${district} / ${area} / ${address}`);
  }
});

test('coupon_active_default [unit]: an active draft stays active and can be switched off', () => {
  const draft = { code: 'SAVE10', discountPct: 10 };
  const on = validateCouponInput({ ...draft, active: true });
  const off = validateCouponInput({ ...draft, active: false });
  assert.equal(on.ok && on.value.active, true);
  assert.equal(off.ok && off.value.active, false);
});

test('stale_stock_save [unit]: sold stock is never written back by an old form', () => {
  assert.deepEqual(resolveStockWrite(50, 50, 30), { ok: true, stock: 30 });
  assert.deepEqual(resolveStockWrite(50, 80, 50), { ok: true, stock: 80 });
  assert.deepEqual(resolveStockWrite(50, 80, 30), { ok: false, live: 30 });

  const opened = { stock1kg: 50, insideDhakaFee: 80, supportEmail: '' };
  const live = { stock1kg: 30, insideDhakaFee: 80, supportEmail: 'new@shop.test' };
  const feeOnly = mergeSettingsForSave(
    Object.keys(opened),
    { ...opened, insideDhakaFee: 90 },
    opened,
    live
  );
  assert.deepEqual(feeOnly, {
    ok: true,
    values: { stock1kg: 30, insideDhakaFee: 90, supportEmail: 'new@shop.test' },
  });

  const conflict = mergeSettingsForSave(Object.keys(opened), { ...opened, stock1kg: 80 }, opened, live);
  assert.deepEqual(conflict, { ok: false, conflicts: [{ key: 'stock1kg', opened: 50, live: 30 }] });
});

test('unpriced_jar [unit]: an unpriced size is flagged for refusal and never preselected', () => {
  const settings = { ...TEST_CONFIRMED_STORE_SETTINGS, price1kg: 0, price250g: 0 };
  assert.equal(resolvePreferredFlagshipWeight(settings, null), '500g');
  assert.equal(resolvePreferredFlagshipWeight({ ...settings, stock500g: 0 }, null), '500g');

  const price = (qty500g: number, qty1kg: number) =>
    computeOrderPricingInPoisha({
      settings,
      qty500g,
      qty1kg,
      deliveryZone: 'dhaka',
      paymentMethod: 'cod',
      coupon: null,
    }).unpricedWeights;
  assert.deepEqual(price(1, 0), []);
  assert.deepEqual(price(1, 1), ['1kg']);
});
