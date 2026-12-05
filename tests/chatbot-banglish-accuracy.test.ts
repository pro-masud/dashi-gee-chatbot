import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as chatPost } from '../app/api/chat/route';
import {
  setChatLogObserverForTests,
  setFirestoreHealthOverrideForTests,
  setInventoryMemoryModeForTests,
  setKnowledgeChunkTestStore,
  setOrderStorageMemoryModeForTests,
  setRateLimitMemoryModeForTests,
  setSessionDraftMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { generateLiveFallbackReply } from '../src/lib/chatbot/liveFallbackEngine';
import { detectLanguageAndSignals } from '../src/lib/chatbot/security';
import { extractOrderSlotsFromText } from '../src/lib/chatbot/sessionStore';
import { buildStoreFactsSnapshot, getSeededVerifiedMonetaryAmounts } from '../src/lib/chatbot/storeFacts';
import { validateChatbotResponse } from '../src/lib/chatbot/responseValidator';
import { clearGeminiHealthCacheForTests, setGeminiClientFactoryForTests } from '../src/lib/gemini/client';
import {
  TEST_CONFIRMED_BATCH as DEFAULT_ACTIVE_BATCH,
  TEST_CONFIRMED_CHATBOT_CONFIG as DEFAULT_CHATBOT_CONFIG,
  TEST_CONFIRMED_STORE_SETTINGS as DEFAULT_STORE_SETTINGS,
} from './helpers/testStoreFixture';

const ORIGINAL_GEMINI_KEY = process.env.GEMINI_API_KEY;
const REAL_FETCH = globalThis.fetch;

const LIVE_STYLE_SETTINGS: typeof DEFAULT_STORE_SETTINGS = {
  ...DEFAULT_STORE_SETTINGS,
  price500g: 700,
  price1kg: 1200,
  stock500g: 300,
  stock1kg: 300,
  insideDhakaFee: 70,
  outsideDhakaFee: 120,
  dhakaSuburbanFee: 0,
  remoteDistrictFee: 0,
  freeDeliveryThreshold: 0,
  advanceDiscountPct: 0,
  supportPhone: '01600089878',
  whatsappNumber: '01600089878',
  supportEmail: 'desighebd@gmail.com',
  businessAddress: 'desighebd@gmail.com',
  bkashNumber: '',
  nagadNumber: '',
};

async function parseNdjson(res: Response) {
  const raw = await res.text();
  let text = '';
  let meta: Record<string, unknown> | null = null;
  for (const line of raw.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const ev = JSON.parse(line) as Record<string, unknown>;
    if (ev.type === 'delta' && typeof ev.text === 'string') text += ev.text;
    if (ev.type === 'meta') meta = ev;
  }
  return { text: text || String(meta?.text || ''), meta };
}

function buildChatRequest(body: Record<string, unknown>) {
  return new Request('http://localhost:3000/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
      'x-forwarded-for': '10.9.8.7',
    },
    body: JSON.stringify(body),
  });
}

describe('Chatbot Banglish, Fallback & Multi-Turn Order Accuracy', () => {
  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    process.env.ORDER_TOKEN_SECRET = 'banglish_test_order_secret_minimum_32_characters_long';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('firestore.googleapis.com')) {
        return new Response(JSON.stringify({ error: { code: 404, message: 'offline_test_stub' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return REAL_FETCH(input);
    }) as typeof fetch;
    clearGeminiHealthCacheForTests();
    setGeminiClientFactoryForTests(null);
    setFirestoreHealthOverrideForTests(async () => ({
      reachable: true,
      latencyMs: 3,
      detail: 'mock',
    }));
    setRateLimitMemoryModeForTests(true);
    setSessionDraftMemoryModeForTests(true);
    setOrderStorageMemoryModeForTests(true);
    setInventoryMemoryModeForTests(LIVE_STYLE_SETTINGS);
    setKnowledgeChunkTestStore([]);
    setChatLogObserverForTests(() => {});
  });

  afterEach(() => {
    globalThis.fetch = REAL_FETCH;
    if (ORIGINAL_GEMINI_KEY !== undefined) process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
    else delete process.env.GEMINI_API_KEY;
    clearGeminiHealthCacheForTests();
    setGeminiClientFactoryForTests(null);
    setChatLogObserverForTests(null);
    setFirestoreHealthOverrideForTests(null);
    setRateLimitMemoryModeForTests(false);
    setSessionDraftMemoryModeForTests(false);
    setOrderStorageMemoryModeForTests(false);
    setInventoryMemoryModeForTests(null);
    setKnowledgeChunkTestStore(null);
  });

  it('keeps Banglish and neutral order slot replies in Bangla when uiLang is bn', () => {
    const cases = [
      'ami 1kg ghee nibo',
      'amar nam Rahim, 01711223344, Mirpur 10 Dhaka',
      '01711223344',
      'House 12 Road 4 Mirpur 10 Dhaka',
      'COD',
      'dhonnobad',
    ];
    for (const msg of cases) {
      const lang = detectLanguageAndSignals(msg, 'auto', 'bn');
      assert.equal(lang.replyLang, 'bn', `Expected replyLang='bn' for "${msg}", got "${lang.replyLang}"`);
    }

    const eng = detectLanguageAndSignals('What is the price of 1kg ghee?', 'auto', 'bn');
    assert.equal(eng.replyLang, 'en');
  });

  it('extracts Banglish names, quantities, and mixed jar weights cleanly', () => {
    const slots = extractOrderSlotsFromText('amar nam Rahim, 01711223344, Mirpur 10 Dhaka', null);
    assert.equal(slots.customerName, 'Rahim');
    assert.equal(slots.phone, '01711223344');
    assert.equal(slots.district, 'Dhaka');

    const multi = extractOrderSlotsFromText('2ta 500g ar 1ta 1kg nibo', null);
    assert.equal(multi.qty500g, 2);
    assert.equal(multi.qty1kg, 1);

    const onePointFive = extractOrderSlotsFromText('1.5kg ghee nibo', null);
    assert.equal(onePointFive.qty1kg, 1);
    assert.equal(onePointFive.qty500g, 1);
  });

  it('gives accurate greeting, payment, multi-jar price, offers, crystallization, hours, and contact replies', () => {
    const facts = buildStoreFactsSnapshot({
      settings: LIVE_STYLE_SETTINGS,
      batch: DEFAULT_ACTIVE_BATCH,
      config: DEFAULT_CHATBOT_CONFIG,
    });

    const run = (userMessage: string, replyLang: 'bn' | 'en' = 'bn') => {
      const res = generateLiveFallbackReply({
        userMessage,
        replyLang,
        settings: LIVE_STYLE_SETTINGS,
        batch: DEFAULT_ACTIVE_BATCH,
        config: DEFAULT_CHATBOT_CONFIG,
        matchedFaqs: [],
        facts,
      });
      const verified = new Set<number>(getSeededVerifiedMonetaryAmounts(facts));
      for (const amt of res.extraVerifiedAmounts || []) verified.add(Math.round(amt));
      const guard = validateChatbotResponse({
        replyText: res.replyText,
        replyLang,
        settings: LIVE_STYLE_SETTINGS,
        config: DEFAULT_CHATBOT_CONFIG,
        verifiedMonetaryAmounts: Array.from(verified),
        hasPreparedOrderSummary: false,
        isMixedQuestion: false,
      });
      assert.equal(guard.passed, true, `Response guard failed for "${userMessage}": ${guard.reason}\nReply: ${res.replyText}`);
      return res;
    };

    // Greeting: hi != salam, salam == salam
    const hi = run('hi');
    assert.doesNotMatch(hi.replyText, /ওয়ালাইকুম আসসালাম/);
    const salam = run('assalamu alaikum');
    assert.match(salam.replyText, /ওয়ালাইকুম আসসালাম/);

    // Payment: never says 0% discount
    const payment = run('payment kivabe korbo?');
    assert.doesNotMatch(payment.replyText, /0%|০%/);
    assert.match(payment.replyText, /ক্যাশ অন ডেলিভারি/);

    // Multi-jar price calculation
    const twoKg = run('2kg dam koto?');
    assert.match(twoKg.replyText, /৳2400/);
    const mixed = run('2ta 500g ar 1ta 1kg dam koto?');
    assert.match(mixed.replyText, /৳2600/);

    // Previously unanswered Banglish questions
    const thanks = run('dhonnobad');
    assert.equal(thanks.noVerifiedInfo, undefined);
    assert.match(thanks.replyText, /ধন্যবাদ|স্বাগতম/);

    const offer = run('offer ache?');
    assert.equal(offer.noVerifiedInfo, undefined);
    assert.match(offer.replyText, /৳1200/);

    const jome = run('ghee jome jay keno?');
    assert.equal(jome.noVerifiedInfo, undefined);
    assert.match(jome.replyText, /দানাদার|স্বাভাবিক/);

    const kids = run('baccha der khawano jabe?');
    assert.equal(kids.noVerifiedInfo, undefined);
    assert.match(kids.replyText, /চিকিৎসকের পরামর্শ|শিশু বিশেষজ্ঞ/);

    const hours = run('koyta porjonto khola?');
    assert.equal(hours.noVerifiedInfo, undefined);
    assert.match(hours.replyText, /২৪ ঘণ্টা|9:00 AM/);

    const howToOrder = run('kivabe order korbo?');
    assert.equal(howToOrder.noVerifiedInfo, undefined);
    assert.match(howToOrder.replyText, /অর্ডার/);

    const outsideDelivery = run('dhakar baire delivery charge koto?');
    assert.match(outsideDelivery.replyText, /৳120/);

    const contact = run('contact number den');
    assert.match(contact.replyText, /01600089878/);
    assert.match(contact.replyText, /ইমেইল.*desighebd@gmail\.com/);
    assert.doesNotMatch(contact.replyText, /ঠিকানা.*desighebd@gmail\.com/);
  });

  it('completes a full multi-turn Banglish order flow in fallback mode and generates an interactive Order Summary Card', async () => {
    const sessionId = 'banglish_order_flow_01';

    // Turn 1: Banglish buy intent
    const r1 = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'bn',
          sessionId,
          messages: [{ role: 'user', text: 'ami 1kg ghee nibo' }],
        })
      )
    );
    assert.match(r1.text, /[\u0980-\u09FF]/, `Expected Bangla reply on turn 1, got: ${r1.text}`);
    assert.doesNotMatch(r1.text, /দুঃখিত, এই তথ্যটা/);
    assert.match(r1.text, /1kg|নাম|ফোন/);

    // Turn 2: Name & phone
    const r2 = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'bn',
          sessionId,
          messages: [
            { role: 'user', text: 'ami 1kg ghee nibo' },
            { role: 'model', text: r1.text },
            { role: 'user', text: 'amar nam Rahim, 01711223344' },
          ],
        })
      )
    );
    assert.match(r2.text, /[\u0980-\u09FF]/, `Expected Bangla reply on turn 2, got: ${r2.text}`);
    assert.doesNotMatch(r2.text, /Which jar size/);
    assert.match(r2.text, /ঠিকানা|জেলা/);

    // Turn 3: Address
    const r3 = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'bn',
          sessionId,
          messages: [
            { role: 'user', text: 'ami 1kg ghee nibo' },
            { role: 'model', text: r1.text },
            { role: 'user', text: 'amar nam Rahim, 01711223344' },
            { role: 'model', text: r2.text },
            { role: 'user', text: 'House 12 Road 4 Mirpur 10 Dhaka' },
          ],
        })
      )
    );
    assert.match(r3.text, /[\u0980-\u09FF]/, `Expected Bangla reply on turn 3, got: ${r3.text}`);
    assert.match(r3.text, /পেমেন্ট|COD|ক্যাশ অন ডেলিভারি/);

    // Turn 4: Payment method -> must produce real orderSummary card with signed confirmationToken
    const r4 = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'bn',
          sessionId,
          messages: [
            { role: 'user', text: 'ami 1kg ghee nibo' },
            { role: 'model', text: r1.text },
            { role: 'user', text: 'amar nam Rahim, 01711223344' },
            { role: 'model', text: r2.text },
            { role: 'user', text: 'House 12 Road 4 Mirpur 10 Dhaka' },
            { role: 'model', text: r3.text },
            { role: 'user', text: 'COD' },
          ],
        })
      )
    );
    assert.match(r4.text, /[\u0980-\u09FF]/, `Expected Bangla reply on turn 4, got: ${r4.text}`);
    const summary = r4.meta?.orderSummary as Record<string, unknown> | undefined;
    assert.ok(summary, `Expected interactive orderSummary card on final turn, got reply: ${r4.text}`);
    assert.equal(summary.customerName, 'Rahim');
    assert.equal(summary.phone, '01711223344');
    assert.equal(summary.weight, '1kg');
    assert.equal(summary.qty, 1);
    assert.equal(summary.subtotalBdt, 1200);
    assert.equal(summary.deliveryFeeBdt, 70);
    assert.equal(summary.totalBdt, 1270);
    assert.ok(typeof summary.confirmationToken === 'string' && summary.confirmationToken.length > 20);
  });

  it('does not falsely open an order draft when customer asks kivabe order korbo?', async () => {
    const r = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'bn',
          sessionId: 'how_to_order_check_01',
          messages: [{ role: 'user', text: 'kivabe order korbo?' }],
        })
      )
    );
    assert.match(r.text, /[\u0980-\u09FF]/, `Expected Bangla reply, got: ${r.text}`);
    assert.doesNotMatch(r.text, /দুঃখিত, এই তথ্যটা/);
    assert.match(r.text, /অর্ডার/);
    assert.equal(Boolean(r.meta?.orderSummary), false);
  });

  it('introduces itself as Surmi when asked its name in Banglish or English', async () => {
    const bnRes = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'bn',
          sessionId: 'surmi_name_bn_01',
          messages: [{ role: 'user', text: 'tomar nam ki?' }],
        })
      )
    );
    assert.match(bnRes.text, /সুরমী|Surmi/i);
    assert.doesNotMatch(bnRes.text, /দুঃখিত, আমি শুধু/);

    const enRes = await parseNdjson(
      await chatPost(
        buildChatRequest({
          mode: 'published',
          uiLang: 'en',
          sessionId: 'surmi_name_en_01',
          messages: [{ role: 'user', text: 'What is your name?' }],
        })
      )
    );
    assert.match(enRes.text, /Surmi/);
    assert.doesNotMatch(enRes.text, /Sorry, I can only help/);
  });
});
