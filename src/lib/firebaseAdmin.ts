import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  cert,
  deleteApp,
  getApp,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  assertNoTestModeInProduction,
  isTestProcessRuntime,
} from './server/runtimeGuards';

// Refuse startup if production mistakenly enables DESHI_GEE_TEST_MODE=1.
assertNoTestModeInProduction();

export const BOOTSTRAPPED_ADMIN_EMAIL = 'kinboni.bd@gmail.com';
export const ADMIN_PROJECT_ID = String(firebaseConfig.projectId || '').trim();
export const ADMIN_DATABASE_ID = String(firebaseConfig.firestoreDatabaseId || '').trim();

export class AdminSdkUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'admin_sdk_unavailable';
  readonly customerMessageEn =
    'Ordering is temporarily unavailable. Please try again shortly or request a callback from our team.';
  readonly customerMessageBn =
    'অর্ডার সিস্টেম সাময়িকভাবে অনুপলব্ধ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন অথবা কলব্যাক অনুরোধ করুন।';

  constructor(detail?: string) {
    super(detail || 'Firebase Admin SDK (ADC) is unavailable or lacks IAM datastore permission.');
    this.name = 'AdminSdkUnavailableError';
  }
}

export function isAdminSdkCredentialOrIamError(err: unknown): boolean {
  if (err instanceof AdminSdkUnavailableError || err instanceof AdminSdkTimeoutError) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  return (
    /could not load the default credentials/i.test(msg) ||
    /unable to detect a project id/i.test(msg) ||
    /default credentials/i.test(msg) ||
    /PERMISSION_DENIED/i.test(msg) ||
    /UNAUTHENTICATED/i.test(msg) ||
    /app\/invalid-credential/i.test(code) ||
    code === '7' ||
    code === '16'
  );
}

function assertValidAdminConfig(): void {
  assertNoTestModeInProduction();
  if (!ADMIN_PROJECT_ID) {
    throw new AdminSdkUnavailableError('Missing projectId in firebase-applet-config.json.');
  }
  if (!ADMIN_DATABASE_ID || ADMIN_DATABASE_ID === '(default)') {
    throw new AdminSdkUnavailableError(
      'Invalid firestoreDatabaseId: must target the named Deshi Gee database, never (default).'
    );
  }
}

let cachedAdminApp: App | null = null;
let cachedAdminDb: Firestore | null = null;
let cachedAdminAuth: Auth | null = null;

export type EnvCredentialResolution =
  | {
      ok: true;
      source: 'env_json' | 'env_pair';
      serviceAccount: Required<Pick<ServiceAccount, 'projectId' | 'clientEmail' | 'privateKey'>>;
    }
  | {
      ok: false;
      reason: 'unset' | 'invalid_json' | 'missing_fields' | 'invalid_private_key';
      detail: string;
    };

function unwrapQuotedEnvValue(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Normalizes PEM private keys pasted into Vercel / .env environment variables
 * (handles literal `\n`, CRLF line endings, and accidental wrapping quotes).
 */
export function normalizePemPrivateKey(raw: string): string {
  return unwrapQuotedEnvValue(raw)
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();
}

function isValidPemPrivateKey(key: string): boolean {
  return /-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+-----END (?:RSA )?PRIVATE KEY-----/.test(key);
}

function buildValidatedServiceAccount(
  rawProjectId: string,
  rawClientEmail: string,
  rawPrivateKey: string,
  source: 'env_json' | 'env_pair'
): EnvCredentialResolution {
  const projectId = unwrapQuotedEnvValue(rawProjectId) || ADMIN_PROJECT_ID;
  const clientEmail = unwrapQuotedEnvValue(rawClientEmail);
  const privateKey = normalizePemPrivateKey(rawPrivateKey);

  if (!projectId) {
    return {
      ok: false,
      reason: 'missing_fields',
      detail: 'Missing projectId for Firebase Admin SDK service account.',
    };
  }
  if (!clientEmail || !clientEmail.includes('@')) {
    return {
      ok: false,
      reason: 'missing_fields',
      detail: 'Firebase Admin SDK client_email (FIREBASE_CLIENT_EMAIL) is missing or invalid.',
    };
  }
  if (!isValidPemPrivateKey(privateKey)) {
    return {
      ok: false,
      reason: 'invalid_private_key',
      detail: 'Firebase Admin SDK private_key (FIREBASE_PRIVATE_KEY) is not a valid PEM private key.',
    };
  }

  return {
    ok: true,
    source,
    serviceAccount: { projectId, clientEmail, privateKey },
  };
}

/**
 * Resolves explicit server-only Service Account credentials from environment variables
 * for external hosts like Vercel (supports FIREBASE_SERVICE_ACCOUNT_JSON raw/base64
 * or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY). Returns `unset` on GCP runtimes
 * so Application Default Credentials (ADC) continue to work with zero changes.
 */
export function resolveEnvServiceAccountCredential(): EnvCredentialResolution {
  const rawJsonEnv = unwrapQuotedEnvValue(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '');
  if (rawJsonEnv) {
    let parsed: unknown = null;
    try {
      const jsonText = rawJsonEnv.startsWith('{')
        ? rawJsonEnv
        : Buffer.from(rawJsonEnv, 'base64').toString('utf8').trim();
      parsed = JSON.parse(jsonText);
    } catch {
      return {
        ok: false,
        reason: 'invalid_json',
        detail: 'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON or base64-encoded JSON.',
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        reason: 'invalid_json',
        detail: 'FIREBASE_SERVICE_ACCOUNT_JSON must parse to a service-account JSON object.',
      };
    }
    const rec = parsed as Record<string, unknown>;
    return buildValidatedServiceAccount(
      String(rec.project_id ?? rec.projectId ?? ''),
      String(rec.client_email ?? rec.clientEmail ?? ''),
      String(rec.private_key ?? rec.privateKey ?? ''),
      'env_json'
    );
  }

  const rawEmail = String(process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const rawKey = String(process.env.FIREBASE_PRIVATE_KEY || '').trim();
  if (!rawEmail && !rawKey) {
    return { ok: false, reason: 'unset', detail: '' };
  }
  if (!rawEmail || !rawKey) {
    return {
      ok: false,
      reason: 'missing_fields',
      detail: 'Both FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY must be set together.',
    };
  }
  return buildValidatedServiceAccount(
    String(process.env.FIREBASE_PROJECT_ID || ''),
    rawEmail,
    rawKey,
    'env_pair'
  );
}

/**
 * Initializes Firebase Admin SDK using explicit env service-account credentials when provided
 * (e.g. Vercel), otherwise falling back to Application Default Credentials (Cloud Run / App Hosting).
 */
export function getAdminApp(): App {
  assertValidAdminConfig();
  if (cachedAdminApp) return cachedAdminApp;
  const existing = getApps();
  if (existing.length > 0) {
    cachedAdminApp = getApp();
    return cachedAdminApp;
  }
  const envCred = resolveEnvServiceAccountCredential();
  cachedAdminApp = envCred.ok
    ? initializeApp({
        credential: cert(envCred.serviceAccount),
        projectId: ADMIN_PROJECT_ID,
      })
    : initializeApp({
        projectId: ADMIN_PROJECT_ID,
      });
  return cachedAdminApp;
}

export async function resetAdminAppForTests(): Promise<void> {
  if (!isTestProcessRuntime()) return;
  cachedAdminApp = null;
  cachedAdminDb = null;
  cachedAdminAuth = null;
  await Promise.all(getApps().map((app) => deleteApp(app).catch(() => {})));
}

/**
 * Returns the Firestore Admin instance pinned strictly to firebaseConfig.firestoreDatabaseId.
 */
export function getAdminDb(): Firestore {
  assertValidAdminConfig();
  if (cachedAdminDb) return cachedAdminDb;
  cachedAdminDb = getFirestore(getAdminApp(), ADMIN_DATABASE_ID);
  return cachedAdminDb;
}

export function getAdminAuth(): Auth {
  assertValidAdminConfig();
  if (cachedAdminAuth) return cachedAdminAuth;
  cachedAdminAuth = getAuth(getAdminApp());
  return cachedAdminAuth;
}

export interface StrictAdminAuthResult {
  ok: boolean;
  email: string;
  uid: string;
  emailVerified: boolean;
  reason?: string;
}

type AdminAuthTestHook = (
  authHeader: string | null
) => Promise<{ ok: boolean; email: string; uid: string; emailVerified?: boolean }>;

const ADC_NEGATIVE_CACHE_TTL_MS = 5 * 60_000;

const adminAuthGlobal = globalThis as unknown as {
  __deshiGeeStrictAdminAuthOverride?: AdminAuthTestHook | null;
  __deshiGeeAdminSdkAvailabilityOverride?: boolean | null;
  __deshiGeeAdcStatus?: boolean | null;
  __deshiGeeAdcCheckedAt?: number;
  __deshiGeeAdcProbePromise?: Promise<boolean> | null;
};

export function setStrictAdminAuthOverrideForTests(fn: AdminAuthTestHook | null): void {
  assertNoTestModeInProduction();
  if (process.env.NODE_ENV !== 'production' && isTestProcessRuntime()) {
    adminAuthGlobal.__deshiGeeStrictAdminAuthOverride = fn;
  }
}

export function setAdminSdkAvailableForTests(available: boolean | null): void {
  assertNoTestModeInProduction();
  if (isTestProcessRuntime()) {
    adminAuthGlobal.__deshiGeeAdminSdkAvailabilityOverride = available;
  }
}

export function getAdminSdkTestAvailabilityOverride(): boolean | null {
  if (!isTestProcessRuntime()) return null;
  return adminAuthGlobal.__deshiGeeAdminSdkAvailabilityOverride ?? null;
}

/**
 * Shared ADC availability cache across all server repositories.
 * Negative results expire after 5 minutes so environments that later grant IAM self-heal automatically.
 */
export function getCachedAdcAvailability(): boolean | null {
  const override = getAdminSdkTestAvailabilityOverride();
  if (override !== null) return override;
  const status = adminAuthGlobal.__deshiGeeAdcStatus ?? null;
  if (status === false) {
    const checkedAt = adminAuthGlobal.__deshiGeeAdcCheckedAt ?? 0;
    if (Date.now() - checkedAt > ADC_NEGATIVE_CACHE_TTL_MS) {
      adminAuthGlobal.__deshiGeeAdcStatus = null;
      return null;
    }
  }
  return status;
}

export function isAdminSdkKnownUnavailable(): boolean {
  return getCachedAdcAvailability() === false;
}

export function markAdminSdkAvailability(available: boolean): void {
  adminAuthGlobal.__deshiGeeAdcStatus = available;
  adminAuthGlobal.__deshiGeeAdcCheckedAt = Date.now();
}

export function resetCachedAdcAvailabilityForTests(): void {
  if (isTestProcessRuntime()) {
    adminAuthGlobal.__deshiGeeAdcStatus = null;
    adminAuthGlobal.__deshiGeeAdcCheckedAt = 0;
    adminAuthGlobal.__deshiGeeAdcProbePromise = null;
  }
}

function hasLocalOrCloudAdcHintSync(): boolean {
  if (process.env.FIRESTORE_EMULATOR_HOST) return true;
  if (resolveEnvServiceAccountCredential().ok) return true;
  if (
    process.env.K_SERVICE ||
    process.env.K_REVISION ||
    process.env.CLOUD_RUN_JOB ||
    process.env.CLOUD_RUN_EXECUTION ||
    process.env.FUNCTION_TARGET ||
    process.env.FUNCTION_NAME ||
    process.env.GAE_ENV ||
    process.env.FIREBASE_APP_HOSTING
  ) {
    return true;
  }
  const gacPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (gacPath && fs.existsSync(gacPath)) {
    return true;
  }
  const gcloudDir =
    process.env.CLOUDSDK_CONFIG ||
    (process.platform === 'win32' && process.env.APPDATA
      ? path.join(process.env.APPDATA, 'gcloud')
      : path.join(os.homedir(), '.config', 'gcloud'));
  if (gcloudDir && fs.existsSync(path.join(gcloudDir, 'application_default_credentials.json'))) {
    return true;
  }
  return false;
}

/**
 * Single-flight ADC readiness preflight check. Prevents @google-cloud/firestore's internal
 * gRPC stub creation from spawning detached unhandledRejections and stalling requests by
 * 10+ seconds in local dev environments where no ADC credentials or GCP metadata server exist.
 */
export async function ensureAdminSdkAdcReady(): Promise<boolean> {
  const override = getAdminSdkTestAvailabilityOverride();
  if (override !== null) return override;

  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return false;
  }

  const cached = getCachedAdcAvailability();
  if (cached !== null) return cached;

  if (hasLocalOrCloudAdcHintSync()) {
    return true;
  }

  if (adminAuthGlobal.__deshiGeeAdcProbePromise) {
    return adminAuthGlobal.__deshiGeeAdcProbePromise;
  }

  const probe = (async () => {
    try {
      const res = await fetch(
        'http://metadata.google.internal/computeMetadata/v1/project/project-id',
        {
          headers: { 'Metadata-Flavor': 'Google' },
          signal: AbortSignal.timeout(150),
        }
      );
      if (res.ok) {
        markAdminSdkAvailability(true);
        return true;
      }
    } catch {
      // Expected on non-GCP local hosts without a service account or gcloud ADC file.
    }
    markAdminSdkAvailability(false);
    return false;
  })();

  adminAuthGlobal.__deshiGeeAdcProbePromise = probe;
  try {
    return await probe;
  } finally {
    if (adminAuthGlobal.__deshiGeeAdcProbePromise === probe) {
      adminAuthGlobal.__deshiGeeAdcProbePromise = null;
    }
  }
}

/**
 * Runs an Admin SDK Firestore callback with preflight ADC detection, a bounded timeout,
 * and fail-closed AdminSdkUnavailableError mapping on credential/IAM/timeout failures.
 */
export async function runAdminDbTask<T>(
  fn: (db: Firestore) => Promise<T>,
  timeoutMs = 3500
): Promise<T> {
  if (!(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }
  try {
    const db = getAdminDb();
    const res = await withAdminSdkTimeout(fn(db), timeoutMs);
    markAdminSdkAvailability(true);
    return res;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      throw new AdminSdkUnavailableError();
    }
    throw err;
  }
}

export class AdminSdkTimeoutError extends Error {
  constructor(ms: number) {
    super(`Admin SDK timeout (NO_ADC) after ${ms}ms`);
    this.name = 'AdminSdkTimeoutError';
  }
}

/**
 * Bounds an Admin SDK Firestore call so missing ADC / unreachable metadata servers
 * fail fast instead of stalling customer requests for 10+ seconds.
 */
export async function withAdminSdkTimeout<T>(
  promise: Promise<T>,
  timeoutMs = 1500
): Promise<T> {
  // Prevent unhandled rejection if the underlying gRPC call rejects after the timeout fires.
  promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AdminSdkTimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Strict Admin ID token verifier (Stage 2.5 / Decision D3):
 * - Verifies cryptographic signature & expiry via Firebase Admin Auth `verifyIdToken`
 * - Requires `email_verified === true`
 * - Requires allowlisted admin email (`kinboni.bd@gmail.com`) OR an explicit `admins/{uid}` document
 */
export async function verifyAdminIdTokenStrict(
  authHeader: string | null
): Promise<StrictAdminAuthResult> {
  assertNoTestModeInProduction();
  if (
    process.env.NODE_ENV !== 'production' &&
    isTestProcessRuntime() &&
    adminAuthGlobal.__deshiGeeStrictAdminAuthOverride
  ) {
    const res = await adminAuthGlobal.__deshiGeeStrictAdminAuthOverride(authHeader);
    const verified = res.emailVerified ?? res.ok;
    if (!res.ok || !verified) {
      return {
        ok: false,
        email: res.email || '',
        uid: res.uid || '',
        emailVerified: Boolean(verified),
        reason: !verified ? 'email_not_verified' : 'unauthorized',
      };
    }
    return {
      ok: true,
      email: res.email,
      uid: res.uid,
      emailVerified: true,
    };
  }

  const raw = String(authHeader || '').trim();
  if (!raw.startsWith('Bearer ')) {
    return { ok: false, email: '', uid: '', emailVerified: false, reason: 'missing_bearer_token' };
  }
  const idToken = raw.slice('Bearer '.length).trim();
  if (idToken.length < 20) {
    return { ok: false, email: '', uid: '', emailVerified: false, reason: 'invalid_token_format' };
  }

  try {
    const decoded = await withAdminSdkTimeout(getAdminAuth().verifyIdToken(idToken), 3000);
    const email = String(decoded.email || '').trim().toLowerCase();
    const uid = String(decoded.uid || '').trim();
    const emailVerified = decoded.email_verified === true;

    if (!uid || !emailVerified) {
      return {
        ok: false,
        email,
        uid,
        emailVerified,
        reason: 'email_not_verified',
      };
    }

    if (email === BOOTSTRAPPED_ADMIN_EMAIL) {
      return { ok: true, email, uid, emailVerified: true };
    }

    // Check admins/{uid} allowlist via Admin SDK
    if (!(await ensureAdminSdkAdcReady())) {
      return {
        ok: false,
        email,
        uid,
        emailVerified: true,
        reason: 'admin_sdk_unavailable',
      };
    }
    try {
      const adminDoc = await withAdminSdkTimeout(
        getAdminDb().collection('admins').doc(uid).get(),
        1500
      );
      if (adminDoc.exists) {
        return { ok: true, email, uid, emailVerified: true };
      }
    } catch {
      return { ok: false, email, uid, emailVerified: true, reason: 'admin_allowlist_lookup_failed' };
    }

    return { ok: false, email, uid, emailVerified: true, reason: 'not_an_admin' };
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      return {
        ok: false,
        email: '',
        uid: '',
        emailVerified: false,
        reason: 'admin_sdk_unavailable',
      };
    }
    return {
      ok: false,
      email: '',
      uid: '',
      emailVerified: false,
      reason: 'token_verification_failed',
    };
  }
}

export interface AdminSdkReadinessReport {
  ok: boolean;
  mode: 'admin_sdk_adc' | 'unavailable';
  projectId: string;
  databaseId: string;
  latencyMs: number;
  code: string;
  detail: string;
}

/**
 * Non-mutating Admin SDK + ADC + IAM datastore readiness probe for Admin Diagnostics.
 */
export async function checkAdminSdkReadiness(): Promise<AdminSdkReadinessReport> {
  const started = Date.now();
  const override = getAdminSdkTestAvailabilityOverride();
  if (override === false) {
    return {
      ok: false,
      mode: 'unavailable',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'admin_sdk_unavailable',
      detail: 'Simulated Admin SDK / ADC unavailability (test mode).',
    };
  }
  if (override === true) {
    return {
      ok: true,
      mode: 'admin_sdk_adc',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'ok',
      detail: 'Admin SDK ADC mock active.',
    };
  }

  const envCred = resolveEnvServiceAccountCredential();
  if (!envCred.ok && envCred.reason !== 'unset') {
    return {
      ok: false,
      mode: 'unavailable',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'admin_credential_invalid',
      detail: envCred.detail,
    };
  }

  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return {
      ok: false,
      mode: 'unavailable',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'adc_credentials_missing',
      detail: 'Admin SDK live probe skipped in test runtime without FIRESTORE_EMULATOR_HOST or test override.',
    };
  }

  const hasCredentialHint = hasLocalOrCloudAdcHintSync();
  if (!hasCredentialHint && !(await ensureAdminSdkAdcReady())) {
    return {
      ok: false,
      mode: 'unavailable',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'adc_credentials_missing',
      detail:
        'No Firebase Admin SDK credentials or GCP metadata ADC detected in this runtime. On Vercel set FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON); on GCP/App Hosting grant roles/datastore.user.',
    };
  }

  try {
    const db = getAdminDb();
    await withAdminSdkTimeout(db.collection('store_settings').doc('main').get(), 2500);
    markAdminSdkAvailability(true);
    return {
      ok: true,
      mode: 'admin_sdk_adc',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'ok',
      detail: envCred.ok
        ? 'Firebase Admin SDK connected via environment service-account credentials with Firestore read access.'
        : 'Firebase Admin SDK connected via ADC with Firestore read access.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isPerm = /PERMISSION_DENIED|code=7|\b7\b/i.test(msg);
    const isCred = /default credentials|UNAUTHENTICATED|NO_ADC|invalid-credential/i.test(msg);
    if (isPerm || isCred || isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return {
      ok: false,
      mode: 'unavailable',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: isPerm
        ? 'iam_permission_denied'
        : isCred
          ? envCred.ok
            ? 'admin_credential_invalid'
            : 'adc_credentials_missing'
          : 'admin_sdk_unavailable',
      detail: isPerm
        ? `${envCred.ok ? 'Configured service account' : 'Runtime service account'} lacks roles/datastore.user on project ${ADMIN_PROJECT_ID}.`
        : isCred
          ? envCred.ok
            ? 'Configured Firebase Admin SDK service-account credentials were rejected.'
            : 'Application Default Credentials (ADC) not detected in this runtime.'
          : 'Firebase Admin SDK Firestore probe failed.',
    };
  }
}
