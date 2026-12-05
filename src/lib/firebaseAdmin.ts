import {
  checkPostgresHealth,
  DatabaseNotConfiguredError,
  ensurePgSchema,
  isDatabaseConfigured,
} from './db/postgres';
import { getPgDocDb, type PgDocDb } from './db/pgDocDb';
import { verifyAdminSessionBearer } from './auth/customAuth';
import type { Role } from './auth/permissions';
import {
  assertNoTestModeInProduction,
  isTestProcessRuntime,
} from './server/runtimeGuards';

// Refuse startup if production mistakenly enables DESHI_GEE_TEST_MODE=1.
assertNoTestModeInProduction();

export const BOOTSTRAPPED_ADMIN_EMAIL = '';
export const ADMIN_PROJECT_ID = 'deshi-gee-postgres';
export const ADMIN_DATABASE_ID = 'postgres';

export class AdminSdkUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'admin_sdk_unavailable';
  readonly customerMessageEn =
    'Ordering is temporarily unavailable. Please try again shortly or request a callback from our team.';
  readonly customerMessageBn =
    'অর্ডার সিস্টেম সাময়িকভাবে অনুপলব্ধ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন অথবা কলব্যাক অনুরোধ করুন।';

  constructor(detail?: string) {
    super(
      detail ||
        'PostgreSQL database is unavailable. Set DATABASE_URL in Settings -> Secrets and try again.'
    );
    this.name = 'AdminSdkUnavailableError';
  }
}

export class AdminSdkTimeoutError extends Error {
  constructor(ms: number) {
    super(`Database query timed out after ${ms}ms`);
    this.name = 'AdminSdkTimeoutError';
  }
}

export function isAdminSdkCredentialOrIamError(err: unknown): boolean {
  if (
    err instanceof AdminSdkUnavailableError ||
    err instanceof AdminSdkTimeoutError ||
    err instanceof DatabaseNotConfiguredError
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  return (
    /database_not_configured/i.test(code) ||
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|28P01|28000|3D000/i.test(code) ||
    /DATABASE_URL is not configured/i.test(msg) ||
    /password authentication failed/i.test(msg) ||
    /Connection terminated/i.test(msg)
  );
}

export function getAdminDb(): PgDocDb {
  assertNoTestModeInProduction();
  if (!isDatabaseConfigured() && !isTestProcessRuntime()) {
    throw new AdminSdkUnavailableError();
  }
  return getPgDocDb();
}

export interface StrictAdminAuthResult {
  ok: boolean;
  email: string;
  uid: string;
  name?: string;
  role?: Role;
  emailVerified: boolean;
  reason?: string;
}

type AdminAuthTestHook = (
  authHeader: string | null
) => Promise<{ ok: boolean; email: string; uid: string; role?: Role; emailVerified?: boolean }>;

const DB_NEGATIVE_CACHE_TTL_MS = 15_000;

const adminAuthGlobal = globalThis as unknown as {
  __deshiGeeStrictAdminAuthOverride?: AdminAuthTestHook | null;
  __deshiGeeAdminSdkAvailabilityOverride?: boolean | null;
  __deshiGeeAdcStatus?: boolean | null;
  __deshiGeeAdcCheckedAt?: number;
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

export function getCachedAdcAvailability(): boolean | null {
  const override = getAdminSdkTestAvailabilityOverride();
  if (override !== null) return override;
  const status = adminAuthGlobal.__deshiGeeAdcStatus ?? null;
  if (status === false) {
    const checkedAt = adminAuthGlobal.__deshiGeeAdcCheckedAt ?? 0;
    if (Date.now() - checkedAt > DB_NEGATIVE_CACHE_TTL_MS) {
      adminAuthGlobal.__deshiGeeAdcStatus = null;
      return null;
    }
  }
  return status;
}

export function isAdminSdkKnownUnavailable(): boolean {
  if (!isDatabaseConfigured() && getAdminSdkTestAvailabilityOverride() !== true) {
    return true;
  }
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
  }
}

export async function ensureAdminSdkAdcReady(): Promise<boolean> {
  const override = getAdminSdkTestAvailabilityOverride();
  if (override !== null) return override;

  if (isTestProcessRuntime()) {
    return false;
  }

  if (!isDatabaseConfigured()) {
    markAdminSdkAvailability(false);
    return false;
  }

  const cached = getCachedAdcAvailability();
  if (cached !== null) return cached;

  try {
    await ensurePgSchema();
    markAdminSdkAvailability(true);
    return true;
  } catch {
    markAdminSdkAvailability(false);
    return false;
  }
}

export async function withAdminSdkTimeout<T>(
  promise: Promise<T>,
  timeoutMs = 5000
): Promise<T> {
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

export async function runAdminDbTask<T>(
  fn: (db: PgDocDb) => Promise<T>,
  timeoutMs = 6000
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
      throw new AdminSdkUnavailableError(err instanceof Error ? err.message : undefined);
    }
    throw err;
  }
}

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
      role: res.role || 'owner',
      emailVerified: true,
    };
  }

  return verifyAdminSessionBearer(authHeader);
}

export interface AdminSdkReadinessReport {
  ok: boolean;
  mode: 'postgres' | 'unavailable';
  projectId: string;
  databaseId: string;
  latencyMs: number;
  code: string;
  detail: string;
}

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
      detail: 'Simulated database unavailability (test mode).',
    };
  }
  if (override === true) {
    return {
      ok: true,
      mode: 'postgres',
      projectId: ADMIN_PROJECT_ID,
      databaseId: ADMIN_DATABASE_ID,
      latencyMs: Date.now() - started,
      code: 'ok',
      detail: 'PostgreSQL mock active.',
    };
  }

  const health = await checkPostgresHealth();
  markAdminSdkAvailability(health.ok);
  return {
    ok: health.ok,
    mode: health.ok ? 'postgres' : 'unavailable',
    projectId: ADMIN_PROJECT_ID,
    databaseId: ADMIN_DATABASE_ID,
    latencyMs: health.latencyMs,
    code: health.ok ? 'ok' : health.configured ? 'postgres_unreachable' : 'database_not_configured',
    detail: health.detail,
  };
}
