import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  ADMIN_DATABASE_ID,
  ADMIN_PROJECT_ID,
  checkAdminSdkReadiness,
  ensureAdminSdkAdcReady,
  getAdminApp,
  getAdminDb,
  normalizePemPrivateKey,
  resetAdminAppForTests,
  resetCachedAdcAvailabilityForTests,
  resolveEnvServiceAccountCredential,
} from '../src/lib/firebaseAdmin';

const CREDENTIAL_ENV_KEYS = [
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_PROJECT_ID',
  'FIREBASE_APP_HOSTING',
] as const;

const { privateKey: TEST_PEM_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

describe('Firebase Admin SDK dual-mode credentials (Vercel env + GCP/App Hosting ADC)', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let savedNodeEnv: string | undefined;

  beforeEach(async () => {
    savedNodeEnv = process.env.NODE_ENV;
    for (const key of CREDENTIAL_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    resetCachedAdcAvailabilityForTests();
    await resetAdminAppForTests();
  });

  afterEach(async () => {
    const env = process.env as Record<string, string | undefined>;
    if (savedNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = savedNodeEnv;
    for (const key of CREDENTIAL_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete env[key];
      else env[key] = savedEnv[key];
    }
    resetCachedAdcAvailabilityForTests();
    await resetAdminAppForTests();
  });

  it('returns unset when no explicit env credentials are configured (ADC default)', () => {
    const resolved = resolveEnvServiceAccountCredential();
    assert.deepEqual(resolved, { ok: false, reason: 'unset', detail: '' });
  });

  it('normalizes escaped newlines and wrapping quotes from Vercel FIREBASE_PRIVATE_KEY', () => {
    const escapedWithQuotes = `"${TEST_PEM_PRIVATE_KEY.trim().replace(/\n/g, '\\n')}"`;
    const normalized = normalizePemPrivateKey(escapedWithQuotes);
    assert.equal(normalized, TEST_PEM_PRIVATE_KEY.trim());

    process.env.FIREBASE_CLIENT_EMAIL = 'deshigee-vercel@qualified-transit-lpd8p.iam.gserviceaccount.com';
    process.env.FIREBASE_PRIVATE_KEY = escapedWithQuotes;

    const resolved = resolveEnvServiceAccountCredential();
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.source, 'env_pair');
    assert.equal(resolved.serviceAccount.projectId, ADMIN_PROJECT_ID);
    assert.equal(
      resolved.serviceAccount.clientEmail,
      'deshigee-vercel@qualified-transit-lpd8p.iam.gserviceaccount.com'
    );
    assert.equal(resolved.serviceAccount.privateKey, TEST_PEM_PRIVATE_KEY.trim());
  });

  it('parses FIREBASE_SERVICE_ACCOUNT_JSON from both raw JSON and base64-encoded JSON', () => {
    const saJson = JSON.stringify({
      type: 'service_account',
      project_id: ADMIN_PROJECT_ID,
      client_email: 'deshigee-sa@qualified-transit-lpd8p.iam.gserviceaccount.com',
      private_key: TEST_PEM_PRIVATE_KEY,
    });

    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = saJson;
    const rawRes = resolveEnvServiceAccountCredential();
    assert.equal(rawRes.ok, true);
    if (!rawRes.ok) return;
    assert.equal(rawRes.source, 'env_json');
    assert.equal(
      rawRes.serviceAccount.clientEmail,
      'deshigee-sa@qualified-transit-lpd8p.iam.gserviceaccount.com'
    );

    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = Buffer.from(saJson, 'utf8').toString('base64');
    const b64Res = resolveEnvServiceAccountCredential();
    assert.equal(b64Res.ok, true);
    if (!b64Res.ok) return;
    assert.equal(b64Res.source, 'env_json');
    assert.equal(b64Res.serviceAccount.privateKey, TEST_PEM_PRIVATE_KEY.trim());
  });

  it('rejects partial, malformed, or non-PEM credentials and reports admin_credential_invalid without leaking keys', async () => {
    process.env.FIREBASE_CLIENT_EMAIL = 'deshigee-vercel@qualified-transit-lpd8p.iam.gserviceaccount.com';
    const partial = resolveEnvServiceAccountCredential();
    assert.equal(partial.ok, false);
    if (partial.ok) return;
    assert.equal(partial.reason, 'missing_fields');

    process.env.FIREBASE_PRIVATE_KEY = 'not-a-valid-private-key-secret-value';
    const badPem = resolveEnvServiceAccountCredential();
    assert.equal(badPem.ok, false);
    if (badPem.ok) return;
    assert.equal(badPem.reason, 'invalid_private_key');

    const report = await checkAdminSdkReadiness();
    assert.equal(report.ok, false);
    assert.equal(report.code, 'admin_credential_invalid');
    assert.equal(report.detail.includes('not-a-valid-private-key-secret-value'), false);

    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{not valid json';
    const badJson = resolveEnvServiceAccountCredential();
    assert.equal(badJson.ok, false);
    if (badJson.ok) return;
    assert.equal(badJson.reason, 'invalid_json');
  });

  it('initializes Firebase Admin App with cert() when env creds are set and ADC when unset, pinned to named DB', async () => {
    process.env.FIREBASE_CLIENT_EMAIL = 'deshigee-vercel@qualified-transit-lpd8p.iam.gserviceaccount.com';
    process.env.FIREBASE_PRIVATE_KEY = TEST_PEM_PRIVATE_KEY.replace(/\n/g, '\\n');

    const envApp = getAdminApp();
    assert.equal(envApp.options.projectId, ADMIN_PROJECT_ID);
    assert.equal(envApp.options.credential?.constructor?.name, 'ServiceAccountCredential');
    assert.equal(
      (envApp.options.credential as { clientEmail?: string } | undefined)?.clientEmail,
      'deshigee-vercel@qualified-transit-lpd8p.iam.gserviceaccount.com'
    );
    const envDb = getAdminDb() as unknown as { databaseId?: string };
    assert.ok(ADMIN_DATABASE_ID && ADMIN_DATABASE_ID !== '(default)');
    assert.ok(envDb);

    await resetAdminAppForTests();
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;

    const adcApp = getAdminApp();
    assert.equal(adcApp.options.projectId, ADMIN_PROJECT_ID);
    assert.equal(adcApp.options.credential?.constructor?.name, 'ApplicationDefaultCredential');
  });

  it('ensureAdminSdkAdcReady resolves true immediately in production for both Vercel env creds and Firebase App Hosting', async () => {
    const env = process.env as Record<string, string | undefined>;
    const prevTestMode = env.DESHI_GEE_TEST_MODE;
    delete env.DESHI_GEE_TEST_MODE;
    env.NODE_ENV = 'production';

    const origFetch = globalThis.fetch;
    let metadataCalls = 0;
    globalThis.fetch = (async () => {
      metadataCalls += 1;
      throw new Error('unexpected metadata call');
    }) as typeof fetch;

    try {
      // 1. Vercel env pair
      env.FIREBASE_CLIENT_EMAIL = 'deshigee-vercel@qualified-transit-lpd8p.iam.gserviceaccount.com';
      env.FIREBASE_PRIVATE_KEY = TEST_PEM_PRIVATE_KEY.replace(/\n/g, '\\n');
      assert.equal(await ensureAdminSdkAdcReady(), true);
      assert.equal(metadataCalls, 0);

      // 2. Firebase App Hosting env hint without private key
      delete env.FIREBASE_CLIENT_EMAIL;
      delete env.FIREBASE_PRIVATE_KEY;
      env.FIREBASE_APP_HOSTING = '1';
      assert.equal(await ensureAdminSdkAdcReady(), true);
      assert.equal(metadataCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
      if (prevTestMode === undefined) delete env.DESHI_GEE_TEST_MODE;
      else env.DESHI_GEE_TEST_MODE = prevTestMode;
    }
  });
});
