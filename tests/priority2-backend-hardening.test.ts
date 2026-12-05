import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { POST as adminIntegrationsPost, GET as adminIntegrationsGet } from '../app/api/admin/integrations/route';
import { POST as adminNotificationsPost, GET as adminNotificationsGet } from '../app/api/admin/notifications/route';
import { POST as chatbotAdminPost } from '../app/api/chatbot/admin/route';
import { POST as chatbotBrainPost } from '../app/api/chatbot/brain/route';
import { POST as couponsValidatePost } from '../app/api/coupons/validate/route';
import { POST as leadsPost } from '../app/api/leads/route';
import { POST as newsletterPost } from '../app/api/newsletter/route';
import { POST as workerPost } from '../app/api/notifications/worker/route';
import { POST as paymentCallbackPost } from '../app/api/payments/callback/route';
import { POST as codVerifyPost } from '../app/api/orders/cod-verify/route';
import { POST as ordersNotifyPost } from '../app/api/orders/notify/route';
import { POST as orderPreparePost } from '../app/api/orders/prepare/route';
import { POST as refillReminderPost } from '../app/api/orders/refill-reminder/route';
import { POST as reorderPost } from '../app/api/orders/reorder/route';
import { POST as orderReviewPost } from '../app/api/orders/review/route';
import { POST as orderTrackPost } from '../app/api/orders/track/route';
import { POST as retentionPost } from '../app/api/retention/campaigns/route';
import { POST as reviewsHelpfulPost } from '../app/api/reviews/helpful/route';
import { POST as reviewsPost } from '../app/api/reviews/route';
import {
  setAdminAuthOverrideForTests,
  setRateLimitMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import {
  claimNotificationJobForProcessing,
  enqueueNotificationJob,
  getNotificationJob,
  getNotificationQueueStats,
  listDueNotificationJobs,
  saveIntegrationSettings,
  setNotificationStoreMemoryModeForTests,
  updateNotificationJob,
} from '../src/lib/notifications/store';
import { processNotificationQueue } from '../src/lib/notifications/engine';
import {
  DEFAULT_NOTIFICATION_RULES,
  mergeNotificationRules,
  type NotificationJobDoc,
} from '../src/lib/notifications/types';
import { validatePipelineUpdate } from '../src/lib/orders/pipeline';
import { verifySameOriginAndCsrf } from '../src/lib/server/requestSecurity';

describe('Priority 2 Backend Hardening Regressions', () => {
  const prevWorkerSecret = process.env.NOTIFICATION_WORKER_SECRET;
  const prevInternalSecret = process.env.INTERNAL_NOTIFY_SECRET;

  beforeEach(() => {
    process.env.DESHI_GEE_TEST_MODE = '1';
    setRateLimitMemoryModeForTests(true);
    setNotificationStoreMemoryModeForTests(true);
    setAdminAuthOverrideForTests(async (token) =>
      token === 'Bearer p2-admin-token'
        ? { ok: true, email: 'owner@deshigee.com', uid: 'p2-owner' }
        : { ok: false, email: '', uid: '' }
    );
  });

  afterEach(() => {
    setAdminAuthOverrideForTests(null);
    setNotificationStoreMemoryModeForTests(false);
    setRateLimitMemoryModeForTests(false);
    if (prevWorkerSecret === undefined) delete process.env.NOTIFICATION_WORKER_SECRET;
    else process.env.NOTIFICATION_WORKER_SECRET = prevWorkerSecret;
    if (prevInternalSecret === undefined) delete process.env.INTERNAL_NOTIFY_SECRET;
    else process.env.INTERNAL_NOTIFY_SECRET = prevInternalSecret;
  });

  it('guards mergeNotificationRules against NaN and preserves partial integration settings', async () => {
    const safeRules = mergeNotificationRules({
      maxRetries: Number.NaN,
      baseBackoffSeconds: Number('not-a-number'),
      lowStockThreshold: Number.NaN,
    });
    assert.equal(Number.isFinite(safeRules.maxRetries), true);
    assert.equal(safeRules.maxRetries, DEFAULT_NOTIFICATION_RULES.maxRetries);
    assert.equal(Number.isFinite(safeRules.baseBackoffSeconds), true);
    assert.equal(safeRules.baseBackoffSeconds, DEFAULT_NOTIFICATION_RULES.baseBackoffSeconds);
    assert.equal(Number.isFinite(safeRules.lowStockThreshold), true);
    assert.equal(safeRules.lowStockThreshold, DEFAULT_NOTIFICATION_RULES.lowStockThreshold);

    // Save telegram enabled = false first
    const firstRes = await adminIntegrationsPost(
      new Request('http://localhost:3000/api/admin/integrations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer p2-admin-token',
        },
        body: JSON.stringify({
          settings: { telegram: { enabled: false, chatIdsOverride: '-100111222' } },
        }),
      })
    );
    assert.equal(firstRes.status, 200);

    // Partial update of chatIdsOverride only must preserve telegram.enabled === false
    const secondRes = await adminIntegrationsPost(
      new Request('http://localhost:3000/api/admin/integrations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer p2-admin-token',
        },
        body: JSON.stringify({
          settings: { telegram: { chatIdsOverride: '-100999888' } },
        }),
      })
    );
    assert.equal(secondRes.status, 200);
    const secondData = (await secondRes.json()) as {
      settings: { telegram: { enabled: boolean; chatIdsOverride: string } };
      readiness: { couriers: { webhookPath: string } };
    };
    assert.equal(secondData.settings.telegram.enabled, false);
    assert.equal(secondData.settings.telegram.chatIdsOverride, '-100999888');
    assert.equal(secondData.readiness.couriers.webhookPath, '/api/courier/webhook');

    const getRes = await adminIntegrationsGet(
      new Request('http://localhost:3000/api/admin/integrations', {
        headers: { Authorization: 'Bearer p2-admin-token' },
      })
    );
    const getData = (await getRes.json()) as { readiness: { couriers: { webhookPath: string } } };
    assert.equal(getData.readiness.couriers.webhookPath, '/api/courier/webhook');

    // Non-numeric maxRetries is rejected with 400
    const badRulesRes = await adminIntegrationsPost(
      new Request('http://localhost:3000/api/admin/integrations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer p2-admin-token',
        },
        body: JSON.stringify({
          rules: { maxRetries: 'abc' },
        }),
      })
    );
    assert.equal(badRulesRes.status, 400);
  });

  it('claims notification jobs atomically, recovers stale processing jobs, clears deadLetteredAtIso, and skips disabled channels', async () => {
    const t0 = Date.now();
    const job: NotificationJobDoc = {
      jobId: 'njob_p2_atomic_1',
      eventId: 'nevt_p2_1',
      idempotencyKey: 'idem_p2_atomic_1',
      eventType: 'ORDER_CREATED',
      channel: 'telegram',
      status: 'queued',
      attemptCount: 0,
      maxAttempts: 3,
      nextRetryAtMs: t0 - 1000,
      nextRetryAtIso: new Date(t0 - 1000).toISOString(),
      payload: {
        type: 'ORDER_CREATED',
        orderNumber: 'DG-77001',
        customerName: 'P2 Test',
      },
      messageSummary: 'Order #DG-77001',
      createdAtMs: t0 - 2000,
      createdAtIso: new Date(t0 - 2000).toISOString(),
      updatedAtMs: t0 - 2000,
      updatedAtIso: new Date(t0 - 2000).toISOString(),
    };
    await enqueueNotificationJob(job);

    // Concurrent claim allows strictly 1 winner
    const [claim1, claim2] = await Promise.all([
      claimNotificationJobForProcessing(job.jobId, t0),
      claimNotificationJobForProcessing(job.jobId, t0),
    ]);
    const winners = [claim1, claim2].filter(Boolean);
    assert.equal(winners.length, 1);
    assert.equal(winners[0]?.status, 'processing');
    assert.equal(winners[0]?.attemptCount, 1);

    // Stale processing job (> 120s old) is picked up by listDueNotificationJobs & reclaimable
    const dueAfterStale = await listDueNotificationJobs(t0 + 180_000, 10);
    assert.equal(dueAfterStale.some((j) => j.jobId === job.jobId), true);

    // Clearing deadLetteredAtIso removes the field
    await updateNotificationJob(job.jobId, {
      status: 'dead_letter',
      deadLetteredAtIso: new Date(t0).toISOString(),
    });
    await updateNotificationJob(job.jobId, {
      status: 'queued',
      deadLetteredAtIso: undefined,
    });
    const cleared = await getNotificationJob(job.jobId);
    assert.equal(cleared?.deadLetteredAtIso, undefined);

    // If channel was disabled since enqueueing, processNotificationQueue marks skipped_disabled
    await saveIntegrationSettings({ telegram: { enabled: false, chatIdsOverride: '' } });
    const outcomes = await processNotificationQueue({
      jobIds: [job.jobId],
      nowMs: t0 + 1000,
    });
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0]?.status, 'skipped_disabled');

    const queueStats = await getNotificationQueueStats();
    assert.ok(queueStats.totalJobs >= 1);
    assert.ok(queueStats.skippedDisabled >= 1);
  });

  it('hardens notification worker, admin notifications, and orders/notify against null JSON, NaN, and cross-origin', async () => {
    process.env.NOTIFICATION_WORKER_SECRET = 'worker_secret_priority2_test_1234';
    process.env.INTERNAL_NOTIFY_SECRET = 'internal_secret_priority2_test_1234';

    // Worker rejects JSON null
    const workerNullRes = await workerPost(
      new Request('http://localhost:3000/api/notifications/worker', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-worker-secret': process.env.NOTIFICATION_WORKER_SECRET,
        },
        body: 'null',
      })
    );
    assert.equal(workerNullRes.status, 400);

    // Worker handles NaN fields safely on daily_summary without emitting NaN
    const workerNanRes = await workerPost(
      new Request('http://localhost:3000/api/notifications/worker', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-worker-secret': process.env.NOTIFICATION_WORKER_SECRET,
        },
        body: JSON.stringify({
          action: 'daily_summary',
          totalOrders: 'not-a-number',
          pendingOrders: 'bad',
          revenueBdt: 'NaN',
          openTickets: 'oops',
          force: true,
        }),
      })
    );
    assert.equal(workerNanRes.status, 200);
    const workerNanData = (await workerNanRes.json()) as {
      result?: { eventId?: string };
    };
    assert.ok(workerNanData.result?.eventId);

    // Worker allows empty cron body
    const workerEmptyRes = await workerPost(
      new Request('http://localhost:3000/api/notifications/worker', {
        method: 'POST',
        headers: { 'x-worker-secret': process.env.NOTIFICATION_WORKER_SECRET },
      })
    );
    assert.equal(workerEmptyRes.status, 200);

    // Admin notifications rejects cross-origin & JSON null, tolerates NaN pagination
    const adminNotifOrigin = await adminNotificationsPost(
      new Request('http://localhost:3000/api/admin/notifications', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer p2-admin-token',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ action: 'process_queue' }),
      })
    );
    assert.equal(adminNotifOrigin.status, 403);

    const adminNotifNull = await adminNotificationsPost(
      new Request('http://localhost:3000/api/admin/notifications', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer p2-admin-token',
        },
        body: 'null',
      })
    );
    assert.equal(adminNotifNull.status, 400);

    const adminNotifGetNan = await adminNotificationsGet(
      new Request('http://localhost:3000/api/admin/notifications?limit=abc&offset=xyz', {
        headers: { Authorization: 'Bearer p2-admin-token' },
      })
    );
    assert.equal(adminNotifGetNan.status, 200);

    // orders/notify rejects JSON null and malformed orderNumber
    const notifyBadOrder = await ordersNotifyPost(
      new Request('http://localhost:3000/api/orders/notify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-notify-secret': process.env.INTERNAL_NOTIFY_SECRET,
        },
        body: JSON.stringify({ orderNumber: 'INVALID_ID', totalBdt: 'bad' }),
      })
    );
    assert.equal(notifyBadOrder.status, 400);

    const notifyNull = await ordersNotifyPost(
      new Request('http://localhost:3000/api/orders/notify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-notify-secret': process.env.INTERNAL_NOTIFY_SECRET,
        },
        body: 'null',
      })
    );
    assert.equal(notifyNull.status, 400);
  });

  it('rejects settled COD reversion in pipeline and blocks JSON null / cross-origin across public routes', async () => {
    const settledErr = validatePipelineUpdate(
      {
        status: 'delivered',
        totalBdt: 1290,
        collectionStatus: 'collected',
        settlementStatus: 'settled',
      },
      { collectionStatus: 'awaiting' }
    );
    assert.equal(settledErr.ok, false, 'Expected settled COD collection reset to be blocked');

    const handlers: Array<{
      name: string;
      url: string;
      fn: (req: Request) => Promise<Response>;
    }> = [
      { name: 'cod-verify', url: 'http://localhost:3000/api/orders/cod-verify', fn: codVerifyPost },
      { name: 'prepare', url: 'http://localhost:3000/api/orders/prepare', fn: orderPreparePost },
      { name: 'reorder', url: 'http://localhost:3000/api/orders/reorder', fn: reorderPost },
      { name: 'review', url: 'http://localhost:3000/api/orders/review', fn: orderReviewPost },
      { name: 'track', url: 'http://localhost:3000/api/orders/track', fn: orderTrackPost },
      { name: 'refill-reminder', url: 'http://localhost:3000/api/orders/refill-reminder', fn: refillReminderPost },
      { name: 'coupons-validate', url: 'http://localhost:3000/api/coupons/validate', fn: couponsValidatePost },
      { name: 'reviews', url: 'http://localhost:3000/api/reviews', fn: reviewsPost },
      { name: 'reviews-helpful', url: 'http://localhost:3000/api/reviews/helpful', fn: reviewsHelpfulPost },
      { name: 'newsletter', url: 'http://localhost:3000/api/newsletter', fn: newsletterPost },
      { name: 'leads', url: 'http://localhost:3000/api/leads', fn: leadsPost },
      { name: 'retention', url: 'http://localhost:3000/api/retention/campaigns', fn: retentionPost },
    ];

    for (const h of handlers) {
      const nullRes = await h.fn(
        new Request(h.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
          },
          body: 'null',
        })
      );
      assert.equal(nullRes.status, 400, `${h.name} should reject JSON null with 400`);

      const crossRes = await h.fn(
        new Request(h.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
            Origin: 'https://evil-attacker.example',
          },
          body: JSON.stringify({ action: 'unsubscribe', phone: '01711223344' }),
        })
      );
      assert.equal(crossRes.status, 403, `${h.name} should reject cross-origin with 403`);
    }

    // Production verifySameOriginAndCsrf must NOT blindly trust localhost or x-forwarded-host
    const envObj = process.env as Record<string, string | undefined>;
    const prevNodeEnv = envObj.NODE_ENV;
    const prevKService = envObj.K_SERVICE;
    envObj.NODE_ENV = 'production';
    envObj.K_SERVICE = 'ais-pre-sample123';
    try {
      const localhostSpoof = verifySameOriginAndCsrf(
        new Request('https://deshigee.com/api/orders/track', {
          method: 'POST',
          headers: {
            'x-requested-with': 'DeshiGeeStorefront',
            Origin: 'http://localhost:3000',
          },
        })
      );
      assert.equal(localhostSpoof.ok, false);

      const xfhSpoof = verifySameOriginAndCsrf(
        new Request('https://deshigee.com/api/orders/track', {
          method: 'POST',
          headers: {
            'x-requested-with': 'DeshiGeeStorefront',
            Origin: 'https://evil.example',
            'x-forwarded-host': 'evil.example',
          },
        })
      );
      assert.equal(xfhSpoof.ok, false);

      const cloudRunAllowed = verifySameOriginAndCsrf(
        new Request('http://localhost:3000/api/orders/storefront', {
          method: 'POST',
          headers: {
            'x-requested-with': 'DeshiGeeStorefront',
            Origin: 'https://ais-pre-sample123-852078909534.asia-northeast1.run.app',
            'x-forwarded-host': 'ais-pre-sample123-852078909534.asia-northeast1.run.app',
          },
        })
      );
      assert.equal(cloudRunAllowed.ok, true);

      const cloudRunOtherServiceRejected = verifySameOriginAndCsrf(
        new Request('http://localhost:3000/api/orders/storefront', {
          method: 'POST',
          headers: {
            'x-requested-with': 'DeshiGeeStorefront',
            Origin: 'https://other-service-852078909534.asia-northeast1.run.app',
            'x-forwarded-host': 'other-service-852078909534.asia-northeast1.run.app',
          },
        })
      );
      assert.equal(cloudRunOtherServiceRejected.ok, false);
    } finally {
      envObj.NODE_ENV = prevNodeEnv;
      if (prevKService === undefined) delete envObj.K_SERVICE;
      else envObj.K_SERVICE = prevKService;
    }

    // Development loopback reverse proxy (e.g., nginx -> localhost:3000 or 0.0.0.0:3000) allows matching X-Forwarded-Host
    envObj.NODE_ENV = 'development';
    try {
      const devProxyAllowed = verifySameOriginAndCsrf(
        new Request('http://0.0.0.0:3000/api/orders/storefront', {
          method: 'POST',
          headers: {
            'x-requested-with': 'DeshiGeeStorefront',
            Origin: 'https://ais-dev-demo-123.asia-northeast1.run.app',
            'x-forwarded-host': 'ais-dev-demo-123.asia-northeast1.run.app',
          },
        })
      );
      assert.equal(devProxyAllowed.ok, true);
    } finally {
      envObj.NODE_ENV = prevNodeEnv;
    }

    // Disputed COD record cannot be reset to failed
    const disputedErr = validatePipelineUpdate(
      {
        status: 'delivered',
        totalBdt: 1290,
        collectionStatus: 'collected',
        settlementStatus: 'disputed',
      },
      { collectionStatus: 'failed' }
    );
    assert.equal(disputedErr.ok, false, 'Expected disputed COD collection reset to be blocked');

    // payments/callback handles JSON null gracefully with 400 (never TypeError 500)
    const payCbNull = await paymentCallbackPost(
      new Request('http://localhost:3000/api/payments/callback?gateway=sslcommerz&order=DG-88001', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'null',
      })
    );
    assert.equal(payCbNull.status, 400);

    // chatbot/admin and chatbot/brain reject cross-origin (403) and JSON null (400)
    for (const [label, handler] of [
      ['chatbot/admin', chatbotAdminPost],
      ['chatbot/brain', chatbotBrainPost],
    ] as const) {
      const badOrigin = await handler(
        new Request(`http://localhost:3000/api/${label}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer p2-admin-token',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ action: 'list_tickets' }),
        })
      );
      assert.equal(badOrigin.status, 403, `${label} should block cross-origin with 403`);

      const nullBody = await handler(
        new Request(`http://localhost:3000/api/${label}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer p2-admin-token',
          },
          body: 'null',
        })
      );
      assert.equal(nullBody.status, 400, `${label} should reject JSON null with 400`);
    }
  });
});
