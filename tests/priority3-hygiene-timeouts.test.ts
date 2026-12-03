import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as parseDocPost } from '../app/api/chatbot/parse-doc/route';
import {
  createServerOrderAtomically,
  getOrderStorageMemoryStateForTests,
  setAdminAuthOverrideForTests,
  setInventoryMemoryModeForTests,
  setOrderStorageMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { generateOrderNumber } from '../src/lib/chatbot/orderToken';
import { sendDiscordEventNotification } from '../src/lib/integrations/discordWebhook';
import { sanitizeGatewayDetail } from '../src/lib/integrations/messagingGateway';
import { sendTelegramEventNotification } from '../src/lib/integrations/telegramBot';
import { sendWhatsAppTemplateMessage } from '../src/lib/integrations/whatsappCloud';
import { approveLearningBrainItem, clearChatbotBrainMemoryForTests, listLearningBrainItems } from '../src/lib/server/chatbotBrainRepository';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

describe('Priority 3 Backend Hygiene, Timeouts, Bounds & Parsing Regressions', () => {
  const prevEnv = {
    TG_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TG_CHAT: process.env.TELEGRAM_CHAT_ID,
    DC_URL: process.env.DISCORD_WEBHOOK_URL,
    WA_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    WA_PHONE_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  };

  beforeEach(() => {
    process.env.DESHI_GEE_TEST_MODE = '1';
    setInventoryMemoryModeForTests({ ...TEST_CONFIRMED_STORE_SETTINGS });
    setOrderStorageMemoryModeForTests(true);
    clearChatbotBrainMemoryForTests();
    setAdminAuthOverrideForTests(async (token) =>
      token === 'Bearer p3-admin-token'
        ? { ok: true, email: 'owner@deshigee.com', uid: 'p3-owner' }
        : { ok: false, email: '', uid: '' }
    );
  });

  afterEach(() => {
    setAdminAuthOverrideForTests(null);
    clearChatbotBrainMemoryForTests();
    setOrderStorageMemoryModeForTests(false);
    setInventoryMemoryModeForTests(null);
    process.env.TELEGRAM_BOT_TOKEN = prevEnv.TG_TOKEN;
    process.env.TELEGRAM_CHAT_ID = prevEnv.TG_CHAT;
    process.env.DISCORD_WEBHOOK_URL = prevEnv.DC_URL;
    process.env.WHATSAPP_ACCESS_TOKEN = prevEnv.WA_TOKEN;
    process.env.WHATSAPP_PHONE_NUMBER_ID = prevEnv.WA_PHONE_ID;
  });

  it('passes AbortSignal timeouts to outbound notification fetches and redacts secrets in gateway details', async () => {
    process.env.TELEGRAM_BOT_TOKEN = '123456:ABC-DEF_TEST_TOKEN';
    process.env.TELEGRAM_CHAT_ID = '-1001234567890';
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/111/secret_token_xyz';
    process.env.WHATSAPP_ACCESS_TOKEN = 'wa_test_access_token_xyz';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '9988776655';

    const seenSignals: Array<boolean> = [];
    const mockOkFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignals.push(Boolean(init?.signal && init.signal instanceof AbortSignal));
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 42 }, messages: [{ id: 'wamid.1' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const evt = {
      type: 'ORDER_CREATED' as const,
      orderNumber: 'DG-300001',
      customerName: 'P3 User',
      totalBdt: 1290,
    };

    const tgRes = await sendTelegramEventNotification(evt, { fetchImpl: mockOkFetch });
    assert.equal(tgRes.ok, true);

    const dcRes = await sendDiscordEventNotification(evt, { fetchImpl: mockOkFetch });
    assert.equal(dcRes.ok, true);

    const waRes = await sendWhatsAppTemplateMessage({
      toPhone: '01711223344',
      templateName: 'order_confirmed',
      languageCode: 'en',
      bodyParameters: ['P3 User', 'DG-300001'],
      fetchImpl: mockOkFetch,
    });
    assert.equal(waRes.ok, true);

    assert.equal(seenSignals.length, 3);
    assert.equal(seenSignals.every(Boolean), true, 'Expected AbortSignal timeout on every outbound fetch');

    const redacted = sanitizeGatewayDetail(
      'Failed connecting to https://portal.example/api?api_key=secret_123&token=abc'
    );
    assert.equal(redacted.includes('secret_123'), false);
    assert.equal(redacted.includes('portal.example'), false);
  });

  it('generates 6-digit order numbers and signals orderNumberCollision distinct from idempotency', async () => {
    const num = generateOrderNumber();
    assert.match(num, /^DG-[0-9]{6}$/);

    const mem = getOrderStorageMemoryStateForTests();
    assert.ok(mem, 'Expected in-memory order store in test mode');
    mem.orders.set(num, {
      orderNumber: num,
      customerName: 'Existing',
      phone: '01711223344',
      district: 'Dhaka',
      area: 'Mirpur',
      address: 'Road 1, Dhaka',
      note: '',
      deliveryZone: 'dhaka',
      weight: '500g',
      qty: 1,
      qty500g: 1,
      qty1kg: 0,
      itemsSummary: '500g × 1',
      unitPriceBdt: 1290,
      subtotalBdt: 1290,
      deliveryFeeBdt: 80,
      discountBdt: 0,
      totalBdt: 1370,
      couponCode: '',
      paymentMethod: 'cod',
      paymentStatus: 'cod_due',
      txnId: '',
      paymentProofData: '',
      status: 'pending',
      estimatedDelivery: '24-48 hours',
      webhookStatus: 'pending_server_dispatch',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const collisionRes = await createServerOrderAtomically(
      {
        orderNumber: num,
        customerName: 'New Customer',
        phone: '01811223344',
        district: 'Dhaka',
        area: 'Banani',
        address: 'House 2, Road 3',
        note: '',
        deliveryZone: 'dhaka',
        weight: '500g',
        qty: 1,
        qty500g: 1,
        qty1kg: 0,
        itemsSummary: '500g × 1',
        unitPriceBdt: 1290,
        subtotalBdt: 1290,
        deliveryFeeBdt: 80,
        discountBdt: 0,
        couponCode: '',
        totalBdt: 1370,
        paymentMethod: 'cod',
        paymentStatus: 'cod_due',
        txnId: '',
        paymentProofData: '',
        status: 'pending',
        estimatedDelivery: '24-48 hours',
        webhookStatus: 'pending_server_dispatch',
      },
      {
        tokenId: 'tok_p3_unique',
        sessionId: 'sess_p3_unique',
        idemKey: 'idem_p3_unique',
      }
    );

    assert.equal(collisionRes.ok, false);
    assert.equal(collisionRes.orderNumberCollision, true);
  });

  it('hardens parse-doc CSV escaped quotes, DOCX OOXML package validation, and cross-origin CSRF', async () => {
    // 1. Cross-origin request must be blocked with 403
    const formOrigin = new FormData();
    formOrigin.append('file', new File(['hello world text'], 'notes.txt', { type: 'text/plain' }));
    const originRes = await parseDocPost(
      new Request('http://localhost:3000/api/chatbot/parse-doc', {
        method: 'POST',
        headers: {
          'x-requested-with': 'DeshiGeeStorefront',
          Origin: 'https://evil.example',
          Authorization: 'Bearer p3-admin-token',
        },
        body: formOrigin,
      })
    );
    assert.equal(originRes.status, 403);

    // 2. Generic ZIP archive renamed to .docx (missing word/document.xml or [Content_Types].xml) -> 400
    const fakeZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x66, 0x6f, 0x6f]);
    const formBadDocx = new FormData();
    formBadDocx.append('file', new File([fakeZipBytes], 'not-a-doc.docx', { type: 'application/zip' }));
    const badDocxRes = await parseDocPost(
      new Request('http://localhost:3000/api/chatbot/parse-doc', {
        method: 'POST',
        headers: {
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: 'Bearer p3-admin-token',
        },
        body: formBadDocx,
      })
    );
    assert.equal(badDocxRes.status, 400);

    // 3. CSV escaped quotes and empty trailing cells
    const csv = 'Product,Note,Extra\n"""Deshi, Pure""","Hand-churned",   \n';
    const formCsv = new FormData();
    formCsv.append('file', new File([csv], 'menu.csv', { type: 'text/csv' }));
    const csvRes = await parseDocPost(
      new Request('http://localhost:3000/api/chatbot/parse-doc', {
        method: 'POST',
        headers: {
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: 'Bearer p3-admin-token',
        },
        body: formCsv,
      })
    );
    assert.equal(csvRes.status, 200);
    const csvData = (await csvRes.json()) as { content: string };
    assert.ok(csvData.content.includes('"Deshi, Pure"'), `Expected unescaped quotes, got: ${csvData.content}`);
    assert.equal(csvData.content.includes('Extra:'), false, 'Expected whitespace-only column to be excluded');
  });

  it('bounds learningQueueMap size to <= 400 cached items', async () => {
    for (let i = 0; i < 425; i++) {
      await approveLearningBrainItem({
        id: `brain_p3_${i}`,
        question: `Question number ${i}`,
        answerEn: `Verified answer ${i}`,
        answerBn: '',
        keywords: ['ghee'],
        lang: 'en',
      });
    }
    const cached = await listLearningBrainItems(500);
    assert.equal(cached.length <= 400, true, `Expected <= 400 cached items, got ${cached.length}`);
  });
});
