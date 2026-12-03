import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AdminSdkTimeoutError,
  isAdminSdkCredentialOrIamError,
  isAdminSdkKnownUnavailable,
  markAdminSdkAvailability,
  resetCachedAdcAvailabilityForTests,
  setAdminSdkAvailableForTests,
  withAdminSdkTimeout,
} from '../src/lib/firebaseAdmin';
import { buildClientBatchWrite } from '../src/lib/server/adminRepository';
import { scheduleAfterResponse } from '../src/lib/server/afterResponse';

const ROOT = process.cwd();

describe('Firestore gRPC stream fix, ADC circuit-breaker, and order latency optimizations', () => {
  it('adminRepository uses stateless firebase/firestore/lite instead of gRPC firebase/firestore', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/lib/server/adminRepository.ts'), 'utf8');
    assert.match(src, /from\s+['"]firebase\/firestore\/lite['"]/);
    assert.doesNotMatch(src, /from\s+['"]firebase\/firestore['"]/);
  });

  it('buildClientBatchWrite strips cogsBdt and trackingTokenHash from orders/ writes to satisfy firestore.rules', () => {
    const built = buildClientBatchWrite({
      update: {
        name: 'projects/p/databases/d/documents/orders/DG-12345',
        fields: {
          orderNumber: { stringValue: 'DG-12345' },
          totalBdt: { integerValue: '1500' },
          cogsBdt: { integerValue: '900' },
          trackingTokenHash: { stringValue: 'abc123' },
        },
      },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
    });

    assert.ok(built);
    assert.equal(built.relPath, 'orders/DG-12345');
    assert.ok(built.data);
    assert.equal(built.data.orderNumber, 'DG-12345');
    assert.equal(built.data.totalBdt, 1500);
    assert.equal('cogsBdt' in built.data, false);
    assert.equal('trackingTokenHash' in built.data, false);
  });

  it('withAdminSdkTimeout rejects fast with AdminSdkTimeoutError and is recognized as ADC unavailable', async () => {
    const started = Date.now();
    let caught: unknown;
    try {
      await withAdminSdkTimeout(
        new Promise((resolve) => setTimeout(resolve, 500)),
        35
      );
    } catch (err) {
      caught = err;
    }
    const elapsed = Date.now() - started;
    assert.ok(caught instanceof AdminSdkTimeoutError);
    assert.equal(isAdminSdkCredentialOrIamError(caught), true);
    assert.ok(elapsed < 250, `Expected fast timeout, got ${elapsed}ms`);
  });

  it('shared ADC availability cache short-circuits immediately when marked unavailable', () => {
    setAdminSdkAvailableForTests(null);
    resetCachedAdcAvailabilityForTests();
    try {
      assert.equal(isAdminSdkKnownUnavailable(), false);
      markAdminSdkAvailability(false);
      assert.equal(isAdminSdkKnownUnavailable(), true);
      markAdminSdkAvailability(true);
      assert.equal(isAdminSdkKnownUnavailable(), false);
    } finally {
      resetCachedAdcAvailabilityForTests();
    }
  });

  it('scheduleAfterResponse returns immediately when Next.js after() is available', async () => {
    const registered: Array<() => Promise<void> | void> = [];
    let taskFinished = false;

    const started = Date.now();
    const res = await scheduleAfterResponse(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        taskFinished = true;
      },
      (cb) => {
        registered.push(cb);
      }
    );
    const elapsed = Date.now() - started;

    assert.equal(res.mode, 'after');
    assert.equal(taskFinished, false, 'Response should not wait for deferred background task');
    assert.ok(elapsed < 40, `Expected immediate return, got ${elapsed}ms`);
    assert.equal(registered.length, 1, 'after() callback should be registered');

    await registered[0]();
    assert.equal(taskFinished, true);
  });

  it('scheduleAfterResponse awaits safely and swallows errors outside request scope in tests', async () => {
    let ran = false;
    const res = await scheduleAfterResponse(async () => {
      ran = true;
      throw new Error('simulated_background_failure');
    });
    assert.equal(res.mode, 'awaited_in_test');
    assert.equal(ran, true);
  });

  it('mounts Vercel SpeedInsights and Analytics in layout and keeps Firebase SDK out of BagCheckoutDrawer', () => {
    const layoutSrc = fs.readFileSync(path.join(ROOT, 'app/layout.tsx'), 'utf8');
    assert.match(layoutSrc, /@vercel\/speed-insights\/next/);
    assert.match(layoutSrc, /<SpeedInsights\s*\/>/);
    assert.match(layoutSrc, /@vercel\/analytics\/next/);
    assert.match(layoutSrc, /<Analytics\s*\/>/);

    const drawerSrc = fs.readFileSync(path.join(ROOT, 'src/components/BagCheckoutDrawer.tsx'), 'utf8');
    assert.doesNotMatch(drawerSrc, /from\s+['"]\.\.\/lib\/firebase['"]/);
    assert.match(drawerSrc, /from\s+['"]\.\.\/lib\/storeTypes['"]/);
  });

  it('adminRepository batches transaction prechecks with tx.getAll and provides single-round-trip executeDirectAdminOrderTransaction', () => {
    const repoSrc = fs.readFileSync(path.join(ROOT, 'src/lib/server/adminRepository.ts'), 'utf8');
    assert.match(repoSrc, /txWithGetAll\.getAll/);
    assert.doesNotMatch(repoSrc, /for\s*\([^)]*writes[\s\S]{0,300}await\s+tx\.get\(/);
    assert.match(repoSrc, /export\s+async\s+function\s+executeDirectAdminOrderTransaction/);
  });

  it('packagesRepository getEnabledSlotsBestEffort queries packages only instead of re-reading store_settings and finance_settings', () => {
    const pkgSrc = fs.readFileSync(path.join(ROOT, 'src/lib/server/packagesRepository.ts'), 'utf8');
    const fnStart = pkgSrc.indexOf('export async function getEnabledSlotsBestEffort');
    assert.ok(fnStart >= 0);
    const fnBody = pkgSrc.slice(fnStart);
    assert.match(fnBody, /collection\(['"]packages['"]\)/);
    assert.doesNotMatch(fnBody, /readPackagesBestEffort\(/);
  });

  it('storefront order route avoids speculative pre-write idempotency reads while preserving retry fallback on conflict', () => {
    const sfSrc = fs.readFileSync(path.join(ROOT, 'app/api/orders/storefront/route.ts'), 'utf8');
    const batchMatch = sfSrc.match(
      /const\s+\[settings,\s*coupon,\s*duplicateCheck,\s*enabledSlots,\s*financeSettings\]\s*=\s*await\s+Promise\.all\(/
    );
    assert.ok(batchMatch, 'Initial Promise.all should fetch store/coupon/fingerprint/slots/finance without speculative savedOrderResponse');
    assert.match(sfSrc, /if\s*\(writeRes\.conflict\s*\|\|\s*writeRes\.outOfStock\s*\|\|\s*writeRes\.couponExhausted\)/);
  });
});
