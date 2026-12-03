import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as channelsWebhookPost } from '../app/api/channels/webhook/route';
import { POST as chatPost } from '../app/api/chat/route';
import { POST as courierWebhookPost } from '../app/api/courier/webhook/route';
import { GET as orderManageGet, POST as orderManagePost } from '../app/api/orders/manage/route';
import { POST as reviewPost } from '../app/api/orders/review/route';
import { POST as storefrontPost } from '../app/api/orders/storefront/route';
import { POST as paymentInitiatePost } from '../app/api/payments/initiate/route';
import { buildChannelSessionId } from '../src/lib/chatbot/channelEngine';
import {
  clearChatbotReadCaches,
  getOrderStorageMemoryStateForTests,
  setChatLogObserverForTests,
  setFirestoreHealthOverrideForTests,
  setInventoryMemoryModeForTests,
  setOrderStorageMemoryModeForTests,
  setRateLimitMemoryModeForTests,
  setRetentionMemoryModeForTests,
  upsertRefillReminder,
} from '../src/lib/chatbot/firestoreRest';
import { generateSecureSessionId } from '../src/lib/chatbot/sessionAuth';
import {
  normalizeCourierWebhookPayload,
  verifyCourierWebhookAuth,
} from '../src/lib/integrations/courierApi';
import { computeSslCommerzIpnSignature } from '../src/lib/integrations/paymentGateway';
import { validateRasterImageDataUrl } from '../src/lib/server/requestSecurity';
import { TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

const REAL_FETCH = globalThis.fetch;

function installOfflineFetchStub() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('firestore.googleapis.com')) {
      return new Response(JSON.stringify({ error: { code: 404 } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return REAL_FETCH(input);
  }) as typeof fetch;
}

describe('Priority 1 Security & Integrity Hardening', () => {
  beforeEach(() => {
    process.env.DESHI_GEE_TEST_MODE = '1';
    delete process.env.GEMINI_API_KEY;
    installOfflineFetchStub();
    setInventoryMemoryModeForTests({ ...TEST_CONFIRMED_STORE_SETTINGS });
    setOrderStorageMemoryModeForTests(true);
    setRateLimitMemoryModeForTests(true);
    setRetentionMemoryModeForTests(true);
    setFirestoreHealthOverrideForTests(null);
    clearChatbotReadCaches();
  });

  afterEach(() => {
    globalThis.fetch = REAL_FETCH;
    setChatLogObserverForTests(null);
    setInventoryMemoryModeForTests(null);
    setOrderStorageMemoryModeForTests(false);
    setRateLimitMemoryModeForTests(false);
    setRetentionMemoryModeForTests(false);
    setFirestoreHealthOverrideForTests(null);
    clearChatbotReadCaches();
  });

  it('channels/webhook rejects invalid signature before JSON.parse and blocks text-phone unsubscribe hijack', async () => {
    const prevSecret = process.env.WHATSAPP_APP_SECRET;
    try {
      process.env.WHATSAPP_APP_SECRET = 'p1_wa_secret_test_32chars_minimum!!';
      setChatLogObserverForTests(() => {});

      // Even malformed JSON without a valid HMAC signature must fail closed at 403 before JSON.parse
      const unauthMalformed = await channelsWebhookPost(
        new Request('http://localhost:3001/api/channels/webhook', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-hub-signature-256': 'sha256=' + '0'.repeat(64),
          },
          body: '{broken-json',
        })
      );
      assert.equal(unauthMalformed.status, 403);

      // Sender 8801711000222 types victim phone 01799887766 in text -> MUST only verify senderId, NOT 01799887766
      const payload = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ profile: { name: 'Attacker' } }],
                  messages: [
                    {
                      from: '8801711000222',
                      id: 'wamid.p1.hijack.1',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'stop 01799887766' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const sig = `sha256=${createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(payload).digest('hex')}`;
      const res = await channelsWebhookPost(
        new Request('http://localhost:3001/api/channels/webhook', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-hub-signature-256': sig,
          },
          body: payload,
        })
      );
      assert.equal(res.status, 200);
      const json = (await res.json()) as { results: Array<{ verifiedPhone?: string }> };
      assert.equal(json.results[0].verifiedPhone, '01711000222');
    } finally {
      if (prevSecret === undefined) delete process.env.WHATSAPP_APP_SECRET;
      else process.env.WHATSAPP_APP_SECRET = prevSecret;
    }
  });

  it('channelEngine fails closed without secret in production', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevChan = process.env.CHANNEL_SESSION_SECRET;
    const prevOrd = process.env.ORDER_TOKEN_SECRET;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      delete process.env.CHANNEL_SESSION_SECRET;
      delete process.env.ORDER_TOKEN_SECRET;
      assert.throws(() => buildChannelSessionId('whatsapp', '8801700000001'), /CHANNEL_SECURITY/);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      if (prevChan !== undefined) process.env.CHANNEL_SESSION_SECRET = prevChan;
      if (prevOrd !== undefined) process.env.ORDER_TOKEN_SECRET = prevOrd;
    }
  });

  it('/api/chat blocks unauthenticated hijack of dg_<hex> sessions and strips public isTestPlayground flag', async () => {
    const victimSession = generateSecureSessionId();
    const hijackRes = await chatPost(
      new Request('http://localhost:3001/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify({
          mode: 'published',
          uiLang: 'en',
          sessionId: victimSession,
          messages: [{ role: 'user', text: '500g price?' }],
        }),
      })
    );
    assert.equal(hijackRes.status, 403);

    let capturedIsTestPlayground: unknown;
    setChatLogObserverForTests((log) => {
      capturedIsTestPlayground = log.isTestPlayground;
    });
    const publicSpoof = await chatPost(
      new Request('http://localhost:3001/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          'x-forwarded-for': '103.50.11.4',
        },
        body: JSON.stringify({
          mode: 'published',
          uiLang: 'en',
          sessionId: 'sess_pub_flag_check',
          isTestPlayground: true,
          messages: [{ role: 'user', text: '500g price?' }],
        }),
      })
    );
    assert.equal(publicSpoof.status, 200);
    await publicSpoof.text();
    assert.equal(capturedIsTestPlayground, false);
  });

  it('/api/orders/manage rejects null JSON (400), returns 401 on unauth GET, and rate limits brute-force', async () => {
    const unauthGet = await orderManageGet(
      new Request('http://localhost:3001/api/orders/manage?action=audit_logs&orderNumber=DG-10001')
    );
    assert.equal(unauthGet.status, 401);

    const nullBody = await orderManagePost(
      new Request('http://localhost:3001/api/orders/manage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: 'null',
      })
    );
    assert.equal(nullBody.status, 400);

    let limited = false;
    for (let i = 0; i < 15; i++) {
      const r = await orderManagePost(
        new Request('http://localhost:3001/api/orders/manage', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
            'x-forwarded-for': '203.0.113.199',
          },
          body: JSON.stringify({
            action: 'check',
            orderNumber: 'DG-99999',
            phone: '01711000111',
          }),
        })
      );
      if (r.status === 429) {
        limited = true;
        break;
      }
    }
    assert.equal(limited, true);
  });

  it('refill reminder blocks re-activating opted_out reminder without explicit consentGranted: true', async () => {
    const mem = getOrderStorageMemoryStateForTests()!;
    mem.tracking.set('DG-41001_01711410001', {
      orderNumber: 'DG-41001',
      weight: '500g',
      qty: 1,
      itemsSummary: '500g × 1',
      totalBdt: 1370,
      status: 'delivered',
      paymentMethod: 'cod',
      paymentStatus: 'cod_due',
      district: 'Dhaka',
      estimatedDelivery: 'Delivered',
      updatedAt: Date.now(),
    });

    const first = await upsertRefillReminder({
      orderNumber: 'DG-41001',
      phone: '01711410001',
      intervalDays: 30,
      status: 'active',
      consentGranted: true,
    });
    assert.equal(first.ok, true);

    const optOut = await upsertRefillReminder({
      orderNumber: 'DG-41001',
      phone: '01711410001',
      status: 'opted_out',
    });
    assert.equal(optOut.ok, true);

    const silentReactivate = await upsertRefillReminder({
      orderNumber: 'DG-41001',
      phone: '01711410001',
      status: 'active',
    });
    assert.equal(silentReactivate.ok, false);
    assert.equal(silentReactivate.code, 'consent_required');
  });

  it('/api/payments/initiate blocks COD orders and SSLCommerz IPN rejects incomplete verify_key', async () => {
    const mem = getOrderStorageMemoryStateForTests()!;
    mem.tracking.set('DG-51001_01711510001', {
      orderNumber: 'DG-51001',
      weight: '500g',
      qty: 1,
      itemsSummary: '500g × 1',
      totalBdt: 1370,
      status: 'pending',
      paymentMethod: 'cod',
      paymentStatus: 'cod_due',
      district: 'Dhaka',
      estimatedDelivery: 'Within 24h',
      updatedAt: Date.now(),
    });

    const prevStoreId = process.env.SSLCOMMERZ_STORE_ID;
    const prevStorePass = process.env.SSLCOMMERZ_STORE_PASSWD;
    try {
      process.env.SSLCOMMERZ_STORE_ID = 'store_test';
      process.env.SSLCOMMERZ_STORE_PASSWD = 'store_passwd_test';

      const initRes = await paymentInitiatePost(
        new Request('http://localhost:3001/api/payments/initiate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
          },
          body: JSON.stringify({
            gateway: 'sslcommerz',
            orderNumber: 'DG-51001',
            phone: '01711510001',
          }),
        })
      );
      assert.equal(initRes.status, 409);

      const weakVerifyKeySig = computeSslCommerzIpnSignature(
        { verify_key: 'amount', amount: '1370' },
        'store_passwd_test'
      );
      assert.equal(weakVerifyKeySig, null);
    } finally {
      if (prevStoreId === undefined) delete process.env.SSLCOMMERZ_STORE_ID;
      else process.env.SSLCOMMERZ_STORE_ID = prevStoreId;
      if (prevStorePass === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWD;
      else process.env.SSLCOMMERZ_STORE_PASSWD = prevStorePass;
    }
  });

  it('courier webhook HMAC accepts case-insensitive hex and normalizes deterministic eventId', async () => {
    const prevSecret = process.env.COURIER_WEBHOOK_SECRET;
    try {
      process.env.COURIER_WEBHOOK_SECRET = 'courier_secret_123456';
      const bodyStr = JSON.stringify({
        invoice: 'DG-61002',
        status: 'in_transit',
        tracking_message: 'Departed hub',
      });
      const upperHex = createHmac('sha256', process.env.COURIER_WEBHOOK_SECRET)
        .update(bodyStr)
        .digest('hex')
        .toUpperCase();
      assert.equal(
        verifyCourierWebhookAuth({
          rawBody: bodyStr,
          signatureHeader: `SHA256=${upperHex}`,
          bearerOrSecretHeader: null,
        }).ok,
        true
      );

      const ev1 = normalizeCourierWebhookPayload('steadfast', JSON.parse(bodyStr));
      const ev2 = normalizeCourierWebhookPayload('steadfast', JSON.parse(bodyStr));
      assert.ok(ev1 && ev2);
      assert.equal(ev1.eventId, ev2.eventId);

      // Missing order does not fail with 500 or throw
      const res = await courierWebhookPost(
        new Request('http://localhost:3001/api/courier/webhook?partner=steadfast', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-courier-signature': `SHA256=${upperHex}`,
          },
          body: bodyStr,
        })
      );
      assert.equal(res.status, 200);
    } finally {
      if (prevSecret === undefined) delete process.env.COURIER_WEBHOOK_SECRET;
      else process.env.COURIER_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('raster image validator blocks SVG XSS and spoofed PNG headers across reviews & storefront', async () => {
    assert.equal(
      validateRasterImageDataUrl('data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==').ok,
      false
    );
    assert.equal(
      validateRasterImageDataUrl('data:image/png;base64,dGhpc2lzbm90YXBuZ2ZpbGU=').ok,
      false
    );
    const validPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    assert.equal(validateRasterImageDataUrl(validPng).ok, true);

    const sfNull = await storefrontPost(
      new Request('http://localhost:3001/api/orders/storefront', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: 'null',
      })
    );
    assert.equal(sfNull.status, 400);

    const mem = getOrderStorageMemoryStateForTests()!;
    mem.tracking.set('DG-71001_01711710001', {
      orderNumber: 'DG-71001',
      weight: '500g',
      qty: 1,
      itemsSummary: '500g × 1',
      totalBdt: 1370,
      status: 'delivered',
      paymentMethod: 'cod',
      paymentStatus: 'cod_due',
      district: 'Dhaka',
      estimatedDelivery: 'Delivered',
      updatedAt: Date.now(),
    });
    const svgReviewRes = await reviewPost(
      new Request('http://localhost:3001/api/orders/review', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify({
          orderNumber: 'DG-71001',
          phone: '01711710001',
          customerName: 'Nadia',
          rating: 5,
          comment: 'Trying SVG injection payload cleanly',
          photoData: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==',
        }),
      })
    );
    assert.equal(svgReviewRes.status, 400);
  });
});
