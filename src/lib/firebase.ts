'use client';

import type { StockConflict } from './inventory/staleSave';
import { normalizeBangladeshPhone } from './phone';
import {
  authedAdminFetch,
  clearAdminSession,
  getAdminSessionUser,
  subscribeToAdminSession,
  type AdminSessionUser,
} from './clientAuth';

export type { AdminSessionUser };

export const BOOTSTRAPPED_ADMIN_EMAIL = '';

/** Compatibility shim exposing `auth.currentUser` from in-memory custom session state. */
export const auth = {
  get currentUser(): AdminSessionUser | null {
    return getAdminSessionUser();
  },
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const message = error instanceof Error ? error.message : String(error);
  console.error('API Data Error:', operationType, path, message);
  throw new Error(message);
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return res.ok && data.ok === true;
  } catch {
    return false;
  }
}

export function subscribeToAuth(cb: (user: AdminSessionUser | null) => void) {
  return subscribeToAdminSession(cb);
}

export async function signOutAdmin(): Promise<void> {
  clearAdminSession();
}

export async function checkIsAdminUser(user: AdminSessionUser | null): Promise<boolean> {
  return Boolean(user && user.uid && user.email);
}

export * from './storeTypes';
import {
  DEFAULT_STORE_SETTINGS,
  type BatchRecord,
  type CouponRecord,
  type OrderRecord,
  type ReviewRecord,
  type StoreSettingsDoc,
  type SubscriberRecord,
  type TrackingRecord,
} from './storeTypes';

export async function fetchStoreSettings(): Promise<StoreSettingsDoc> {
  try {
    const res = await fetch('/api/store/public', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        settings?: Partial<StoreSettingsDoc>;
      };
      if (data.settings) {
        return { ...DEFAULT_STORE_SETTINGS, ...data.settings };
      }
    }
  } catch {
    // fall back to default settings
  }
  return DEFAULT_STORE_SETTINGS;
}

export function stripUndefinedDeep<T>(val: T): T {
  if (val === undefined) return undefined as unknown as T;
  if (val === null || typeof val !== 'object') return val;
  if (val instanceof Date) return val;
  if (Array.isArray(val)) {
    return val.filter((item) => item !== undefined).map(stripUndefinedDeep) as unknown as T;
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    return val;
  }
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (v !== undefined) {
      result[k] = stripUndefinedDeep(v);
    }
  }
  return result as T;
}

export class StoreSettingsConflictError extends Error {
  readonly conflicts: StockConflict[];
  readonly latest: StoreSettingsDoc;

  constructor(conflicts: StockConflict[], latest: StoreSettingsDoc) {
    super('Stock changed while the settings form was open.');
    this.name = 'StoreSettingsConflictError';
    this.conflicts = conflicts;
    this.latest = latest;
  }
}

export async function saveStoreSettings(
  settings: StoreSettingsDoc,
  openedWith: StoreSettingsDoc
): Promise<StoreSettingsDoc> {
  const res = await authedAdminFetch('/api/admin/store-settings', {
    method: 'PUT',
    body: JSON.stringify({
      settings: stripUndefinedDeep(settings),
      openedWith: stripUndefinedDeep(openedWith),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    code?: string;
    settings?: StoreSettingsDoc;
    conflicts?: StockConflict[];
    latest?: StoreSettingsDoc;
  };
  if (res.status === 409 && data.code === 'stock_conflict') {
    throw new StoreSettingsConflictError(data.conflicts || [], data.latest || openedWith);
  }
  if (!res.ok || !data.ok || !data.settings) {
    throw new Error(data.error || 'Could not save store settings.');
  }
  return data.settings;
}

export async function createOrderAtomically(
  _order: Omit<OrderRecord, 'createdAt' | 'updatedAt'>
): Promise<void> {
  void _order;
  throw new Error(
    'Direct client order writes are disabled. Use POST /api/orders/storefront.'
  );
}

export class TrackingLookupError extends Error {
  readonly reason: 'network' | 'rate_limited' | 'unavailable';

  constructor(reason: TrackingLookupError['reason']) {
    super(`Order tracking lookup failed: ${reason}`);
    this.name = 'TrackingLookupError';
    this.reason = reason;
  }
}

export async function trackOrderLookup(
  orderNumber: string,
  phone: string,
  trackingToken?: string
): Promise<TrackingRecord | null> {
  let res: Response;
  try {
    res = await fetch('/api/orders/track', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'DeshiGeeStorefront',
      },
      body: JSON.stringify({
        trackingToken: trackingToken || undefined,
        orderNumber: orderNumber.trim().toUpperCase(),
        phone: normalizeBangladeshPhone(phone),
      }),
    });
  } catch {
    throw new TrackingLookupError('network');
  }
  if (res.status === 404) return null;
  if (res.status === 429) throw new TrackingLookupError('rate_limited');
  if (!res.ok) throw new TrackingLookupError('unavailable');
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    tracking?: TrackingRecord;
  } | null;
  if (!data) throw new TrackingLookupError('unavailable');
  return data.ok && data.tracking ? data.tracking : null;
}

export async function fetchBatchRecord(batchCode: string): Promise<BatchRecord | null> {
  const clean = batchCode.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,128}$/.test(clean)) return null;
  try {
    const res = await fetch(`/api/batches/public?code=${encodeURIComponent(clean)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { batch?: BatchRecord | null };
    return data.batch || null;
  } catch {
    return null;
  }
}

export async function fetchAllBatches(): Promise<BatchRecord[]> {
  const res = await authedAdminFetch('/api/admin/batches');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    batches?: BatchRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load batches.');
  }
  return Array.isArray(data.batches) ? data.batches : [];
}

export async function saveBatchRecord(batch: BatchRecord): Promise<void> {
  const res = await authedAdminFetch('/api/admin/batches', {
    method: 'POST',
    body: JSON.stringify({ batch: stripUndefinedDeep(batch) }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not save batch record.');
  }
}

export async function fetchApprovedReviews(): Promise<ReviewRecord[]> {
  try {
    const res = await fetch('/api/store/public', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json().catch(() => ({}))) as { reviews?: ReviewRecord[] };
    return Array.isArray(data.reviews) ? data.reviews : [];
  } catch {
    return [];
  }
}

export async function submitCustomerReview(input: {
  customerName: string;
  district: string;
  rating: number;
  comment: string;
  orderNumber: string;
  photoData: string;
}): Promise<string> {
  const res = await fetch('/api/reviews', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
    },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    id?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.id) {
    throw new Error(data.error || 'Could not submit review right now.');
  }
  return data.id;
}

export async function incrementReviewHelpful(
  reviewId: string,
  _currentCount?: number
): Promise<void> {
  void _currentCount;
  const res = await fetch('/api/reviews/helpful', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
    },
    body: JSON.stringify({ reviewId }),
  });
  if (!res.ok) {
    throw new Error('Could not mark review helpful right now.');
  }
}

export async function fetchCouponByCode(code: string): Promise<CouponRecord | null> {
  const clean = code.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(clean)) return null;
  try {
    const res = await fetch('/api/coupons/validate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'DeshiGeeStorefront',
      },
      body: JSON.stringify({ code: clean, subtotalBdt: 100000 }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { coupon?: CouponRecord | null };
    return data.coupon || null;
  } catch {
    return null;
  }
}

export async function subscribeNewsletterEmail(
  email: string,
  lang: 'en' | 'bn'
): Promise<void> {
  const res = await fetch('/api/newsletter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
    },
    body: JSON.stringify({ email, lang }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not subscribe right now.');
  }
}

// --- ADMIN OPERATIONS (all routed through authenticated Next.js APIs backed by PostgreSQL) ---
export async function fetchAdminOrders(pageSize = 500, after = ''): Promise<OrderRecord[]> {
  const cursor = after ? `&after=${encodeURIComponent(after)}` : '';
  const res = await authedAdminFetch(`/api/admin/orders?limit=${pageSize}${cursor}`);
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    orders?: OrderRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load orders.');
  }
  return Array.isArray(data.orders) ? data.orders : [];
}

export async function fetchAdminReviews(): Promise<ReviewRecord[]> {
  const res = await authedAdminFetch('/api/admin/reviews');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    reviews?: ReviewRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load reviews.');
  }
  return Array.isArray(data.reviews) ? data.reviews : [];
}

export async function moderateAdminReview(
  reviewId: string,
  status: 'approved' | 'rejected' | 'pending',
  verifiedPurchase: boolean
): Promise<void> {
  const res = await authedAdminFetch('/api/admin/reviews', {
    method: 'PATCH',
    body: JSON.stringify({ reviewId, status, verifiedPurchase }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not moderate review.');
  }
}

export async function deleteAdminReview(reviewId: string): Promise<void> {
  const res = await authedAdminFetch(`/api/admin/reviews?id=${encodeURIComponent(reviewId)}`, {
    method: 'DELETE',
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not delete review.');
  }
}

export async function fetchAdminCoupons(): Promise<CouponRecord[]> {
  const res = await authedAdminFetch('/api/admin/coupons');
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    coupons?: CouponRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load coupons.');
  }
  return Array.isArray(data.coupons) ? data.coupons : [];
}

export async function saveAdminCoupon(coupon: CouponRecord): Promise<void> {
  const res = await authedAdminFetch('/api/admin/coupons', {
    method: 'PUT',
    body: JSON.stringify(stripUndefinedDeep(coupon)),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not save coupon.');
  }
}

export async function fetchAdminSubscribers(max = 500): Promise<SubscriberRecord[]> {
  const res = await authedAdminFetch(`/api/admin/subscribers?limit=${max}`);
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    subscribers?: SubscriberRecord[];
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load subscribers.');
  }
  return Array.isArray(data.subscribers) ? data.subscribers : [];
}
