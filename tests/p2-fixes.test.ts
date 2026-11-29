import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_64_BANGLADESH_DISTRICTS, districtLabel } from '../src/data/deshiGeeData';
import { computeFreshCheckoutTotals } from '../src/data/freshStorefrontContent';
import { resolveConfiguredDistrictAndZone } from '../src/lib/chatbot/orderToken';
import { evaluateOrderDelayStatus } from '../src/lib/chatbot/supportEngine';
import { emptyCms, resolveHeroText } from '../src/lib/cms/cms';
import { summarizeOrdersForDay } from '../src/lib/dashboard/stats';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

test('district_names_bn [unit]: every district has a Bangla name the server maps back to it', () => {
  for (const district of ALL_64_BANGLADESH_DISTRICTS) {
    const label = districtLabel(district, 'bn');
    assert.match(label, /^[ঀ-৿]+$/, district);
    assert.equal(resolveConfiguredDistrictAndZone(label).canonicalDistrict, district, `${label} -> ${district}`);
    assert.equal(districtLabel(district, 'en'), district);
  }
});

test('cms_hero_text [unit]: published hero text replaces the built-in text field by field', () => {
  const builtIn = { title: 'T', accent: 'A', subtitle: 'S', cta: 'C', promises: ['p1', 'p2'] };
  assert.deepEqual(resolveHeroText(null, 'bn', builtIn), builtIn);
  assert.deepEqual(resolveHeroText(emptyCms(), 'en', builtIn), builtIn);

  const cms = emptyCms();
  cms.hero.titleEn = 'New title';
  cms.hero.ctaBn = 'নতুন বাটন';
  cms.highlights = [
    { id: '1', textEn: 'Fast delivery', textBn: 'দ্রুত ডেলিভারি', visible: true },
    { id: '2', textEn: 'Hidden', textBn: 'লুকানো', visible: false },
  ];
  assert.deepEqual(resolveHeroText(cms, 'en', builtIn), { ...builtIn, title: 'New title', promises: ['Fast delivery'] });
  assert.deepEqual(resolveHeroText(cms, 'bn', builtIn), { ...builtIn, cta: 'নতুন বাটন', promises: ['দ্রুত ডেলিভারি'] });
});

test('daily_summary_day [unit]: only orders placed on that Dhaka day are counted', () => {
  const orders = [
    // 17:59 UTC on the 28th is 23:59 in Dhaka on the 28th; 18:00 UTC is already the 29th there.
    { createdAt: '2026-11-28T17:59:00Z', status: 'pending', totalBdt: 1000 },
    { createdAt: '2026-11-28T18:00:00Z', status: 'pending', totalBdt: 1280 },
    { createdAt: '2026-11-29T10:00:00Z', status: 'delivered', totalBdt: 730 },
    { createdAt: '2026-11-29T11:00:00Z', status: 'cancelled', totalBdt: 5000 },
    { status: 'pending', totalBdt: 999 },
  ];
  assert.deepEqual(summarizeOrdersForDay(orders, '2026-11-29'), { total: 3, pending: 1, totalSales: 2010 });
});

test('delay_note_bn [unit]: the Bangla delivery note names the status in Bangla', () => {
  for (const params of [
    { status: 'shipped', estimatedDelivery: '২-৩ দিন' },
    { status: 'processing', estimatedDelivery: '২-৩ দিন', createdAt: new Date().toISOString() },
  ]) {
    const note = evaluateOrderDelayStatus(params).statusNoteBn;
    assert.equal(/[A-Za-z]/.test(note), false, note);
  }
});

test('order_quantity_total [unit]: totals follow quantities above 20', () => {
  const totals = computeFreshCheckoutTotals({
    settings: TEST_CONFIRMED_STORE_SETTINGS,
    weight: '250g',
    qty: 25,
    zone: 'dhaka',
  });
  assert.equal(totals.subtotalBdt, 25 * TEST_CONFIRMED_STORE_SETTINGS.price250g);
});
