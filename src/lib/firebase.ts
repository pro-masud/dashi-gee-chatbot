'use client';

import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  User,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  QueryConstraint,
  startAfter,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  runTransaction,
} from 'firebase/firestore';
import { mergeSettingsForSave, type StockConflict } from './inventory/staleSave';
import { resolveFreeZones } from './orders/deliveryFees';
import firebaseConfig from '../../firebase-applet-config.json';
import { normalizeBangladeshPhone } from './phone';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export const BOOTSTRAPPED_ADMIN_EMAIL = 'kinboni.bd@gmail.com';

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
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Validate live connection to Firestore on startup
export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Firebase client is offline. Please verify configuration.');
    }
    return false;
  }
}

export function subscribeToAuth(cb: (user: User | null) => void) {
  return onAuthStateChanged(auth, cb);
}

export async function signInAdminWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function signOutAdmin(): Promise<void> {
  await signOut(auth);
}

export async function checkIsAdminUser(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (user.email === BOOTSTRAPPED_ADMIN_EMAIL) return true;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export * from './storeTypes';
import {
  DEFAULT_ACTIVE_BATCH,
  DEFAULT_STORE_SETTINGS,
  type BatchRecord,
  type CouponRecord,
  type OrderRecord,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type ReviewRecord,
  type StoreSettingsDoc,
  type SubscriberRecord,
  type TrackingRecord,
} from './storeTypes';

export async function fetchStoreSettings(): Promise<StoreSettingsDoc> {
  try {
    const snap = await getDoc(doc(db, 'store_settings', 'main'));
    if (snap.exists()) {
      const data = { ...DEFAULT_STORE_SETTINGS, ...(snap.data() as Partial<StoreSettingsDoc>) };
      try {
        if (typeof window !== 'undefined') {
          localStorage.setItem('deshi_gee_cached_store_settings', JSON.stringify(data));
        }
      } catch {}
      return data;
    }
  } catch (error) {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('deshi_gee_cached_store_settings');
        if (cached) {
          return { ...DEFAULT_STORE_SETTINGS, ...(JSON.parse(cached) as Partial<StoreSettingsDoc>) };
        }
      } catch {}
    }
    handleFirestoreError(error, OperationType.GET, 'store_settings/main');
  }
  if (typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem('deshi_gee_cached_store_settings');
      if (cached) {
        return { ...DEFAULT_STORE_SETTINGS, ...(JSON.parse(cached) as Partial<StoreSettingsDoc>) };
      }
    } catch {}
  }
  return DEFAULT_STORE_SETTINGS;
}

/**
 * Recursively strips undefined fields from plain JavaScript objects before Firestore writes.
 * Preserves custom class instances and Firestore Sentinels (e.g. serverTimestamp()).
 */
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

const FIRESTORE_STORE_SETTINGS_ALLOWED_KEYS = new Set([
  'productNameEn',
  'productNameBn',
  'taglineEn',
  'taglineBn',
  'originLocation',
  'price250g',
  'price500g',
  'price1kg',
  'stock250g',
  'stock500g',
  'stock1kg',
  'insideDhakaFee',
  'dhakaSuburbanFee',
  'outsideDhakaFee',
  'remoteDistrictFee',
  'freeDeliveryThreshold',
  'estimatedDhakaDays',
  'estimatedSuburbanDays',
  'estimatedOutsideDays',
  'estimatedRemoteDays',
  'dispatchCutoffHourBst',
  'cutoffNoticeEn',
  'cutoffNoticeBn',
  'codConfirmEnabled',
  'codHighValueThresholdBdt',
  'lastOrderNumber',
  'bkashNumber',
  'nagadNumber',
  'advanceDiscountPct',
  'whatsappNumber',
  'supportPhone',
  'supportEmail',
  'businessAddress',
  'facebookUrl',
  'instagramUrl',
  'activeBatchCode',
]);

/** Thrown when stock moved while the settings form was open; nothing was written. */
export class StoreSettingsConflictError extends Error {
  readonly conflicts: StockConflict[];
  /** The settings as they are in the database now. */
  readonly latest: StoreSettingsDoc;

  constructor(conflicts: StockConflict[], latest: StoreSettingsDoc) {
    super('Stock changed while the settings form was open.');
    this.name = 'StoreSettingsConflictError';
    this.conflicts = conflicts;
    this.latest = latest;
  }
}

/** Adds the string fields firestore.rules requires (hasAll) when they are missing. */
function withRequiredSettingsDefaults(values: Record<string, unknown>): Record<string, unknown> {
  const firestorePayload: Record<string, unknown> = { ...values };

  // Ensure required default string fields to satisfy firestore.rules hasAll
  if (typeof firestorePayload.productNameEn !== 'string' || !firestorePayload.productNameEn) {
    firestorePayload.productNameEn = DEFAULT_STORE_SETTINGS.productNameEn;
  }
  if (typeof firestorePayload.productNameBn !== 'string' || !firestorePayload.productNameBn) {
    firestorePayload.productNameBn = DEFAULT_STORE_SETTINGS.productNameBn;
  }
  if (typeof firestorePayload.taglineEn !== 'string') firestorePayload.taglineEn = DEFAULT_STORE_SETTINGS.taglineEn || '';
  if (typeof firestorePayload.taglineBn !== 'string') firestorePayload.taglineBn = DEFAULT_STORE_SETTINGS.taglineBn || '';
  if (typeof firestorePayload.originLocation !== 'string') firestorePayload.originLocation = DEFAULT_STORE_SETTINGS.originLocation || '';
  if (typeof firestorePayload.estimatedDhakaDays !== 'string') firestorePayload.estimatedDhakaDays = '';
  if (typeof firestorePayload.estimatedOutsideDays !== 'string') firestorePayload.estimatedOutsideDays = '';
  if (typeof firestorePayload.bkashNumber !== 'string') firestorePayload.bkashNumber = '';
  if (typeof firestorePayload.nagadNumber !== 'string') firestorePayload.nagadNumber = '';
  if (typeof firestorePayload.whatsappNumber !== 'string') firestorePayload.whatsappNumber = '';
  if (typeof firestorePayload.supportPhone !== 'string') firestorePayload.supportPhone = '';
  if (typeof firestorePayload.supportEmail !== 'string') firestorePayload.supportEmail = '';
  if (typeof firestorePayload.businessAddress !== 'string') firestorePayload.businessAddress = '';
  if (typeof firestorePayload.facebookUrl !== 'string') firestorePayload.facebookUrl = '';
  if (typeof firestorePayload.instagramUrl !== 'string') firestorePayload.instagramUrl = '';
  if (typeof firestorePayload.activeBatchCode !== 'string') firestorePayload.activeBatchCode = '';

  return firestorePayload;
}

/**
 * Saves only what the owner changed since the form was loaded (`openedWith`), inside a transaction,
 * so stock sold in the meantime is never written back. Returns the settings as saved.
 */
export async function saveStoreSettings(
  settings: StoreSettingsDoc,
  openedWith: StoreSettingsDoc
): Promise<StoreSettingsDoc> {
  const path = 'store_settings/main';
  const entered = stripUndefinedDeep(settings) as unknown as Record<string, unknown>;
  const opened = openedWith as unknown as Record<string, unknown>;
  const ref = doc(db, 'store_settings', 'main');
  let saved: StoreSettingsDoc = settings;
  let savesFreeZone = false;

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const live = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      // Only fields allowed by firestore.rules (hasOnly rule) are merged and written.
      const merged = mergeSettingsForSave(FIRESTORE_STORE_SETTINGS_ALLOWED_KEYS, entered, opened, live);
      if (!merged.ok) {
        const latest: Record<string, unknown> = { ...opened };
        for (const key of FIRESTORE_STORE_SETTINGS_ALLOWED_KEYS) {
          if (live?.[key] !== undefined) latest[key] = live[key];
        }
        throw new StoreSettingsConflictError(merged.conflicts, latest as unknown as StoreSettingsDoc);
      }
      const freeZones = resolveFreeZones({
        entered: settings,
        opened: openedWith,
        live,
        saved: merged.values,
      });
      savesFreeZone = Object.keys(freeZones).length > 0;
      saved = {
        ...settings,
        ...(merged.values as Partial<StoreSettingsDoc>),
        // Zones with a charge are confirmed by their value, so only free zones carry a mark.
        ownerConfirmedFields: freeZones,
      };
      // Written only when needed, so ordinary saves work with the previously deployed rules.
      tx.set(ref, {
        ...withRequiredSettingsDefaults(merged.values),
        ...(savesFreeZone ? { ownerConfirmedFields: freeZones } : {}),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof StoreSettingsConflictError) throw error;
    if (savesFreeZone && (error as { code?: string })?.code === 'permission-denied') {
      throw new Error(
        'Nothing was saved. Free delivery for a zone needs the updated firestore.rules to be deployed first. Deploy the rules, or untick the free delivery box and save again.'
      );
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem('deshi_gee_cached_store_settings', JSON.stringify(saved));
    } catch {}
  }
  return saved;
}

/**
 * Stage 2.3: Direct browser Firestore order writes are permanently disabled.
 * Storefront orders MUST go through POST /api/orders/storefront (Admin SDK atomic transaction).
 */
export async function createOrderAtomically(
  _order: Omit<OrderRecord, 'createdAt' | 'updatedAt'>
): Promise<void> {
  void _order;
  throw new Error(
    'Direct client Firestore order writes are disabled. Use POST /api/orders/storefront.'
  );
}

/** The lookup itself failed (offline, rate limit, server trouble); the order may well exist. */
export class TrackingLookupError extends Error {
  readonly reason: 'network' | 'rate_limited' | 'unavailable';

  constructor(reason: TrackingLookupError['reason']) {
    super(`Order tracking lookup failed: ${reason}`);
    this.name = 'TrackingLookupError';
    this.reason = reason;
  }
}

/**
 * Decision D14 (Stage 2.4): Order tracking goes through POST /api/orders/track
 * (supports 192-bit CSPRNG token or rate-limited orderNumber + phone with uniform 404).
 * Returns null only when the server says there is no matching order; throws TrackingLookupError otherwise.
 */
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
  const data = (await res.json().catch(() => null)) as { ok?: boolean; tracking?: TrackingRecord } | null;
  if (!data) throw new TrackingLookupError('unavailable');
  return data.ok && data.tracking ? data.tracking : null;
}

export async function fetchBatchRecord(batchCode: string): Promise<BatchRecord | null> {
  const clean = batchCode.trim().toUpperCase();
  // firestore.rules refuses other ids, so such a code is simply unknown, not a failed lookup.
  if (!/^[A-Z0-9_-]{2,128}$/.test(clean)) return null;
  try {
    const snap = await getDoc(doc(db, 'batches', clean));
    if (snap.exists()) return snap.data() as BatchRecord;
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `batches/${clean}`);
  }
}

export async function fetchAllBatches(): Promise<BatchRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'batches'));
    return snap.docs.map((d) => d.data() as BatchRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'batches');
  }
}

export async function saveBatchRecord(batch: BatchRecord): Promise<void> {
  const id = batch.batchCode.trim().toUpperCase();
  const cleanBatch = stripUndefinedDeep(batch);
  try {
    await setDoc(doc(db, 'batches', id), {
      ...cleanBatch,
      batchCode: id,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `batches/${id}`);
  }
}

export async function fetchApprovedReviews(): Promise<ReviewRecord[]> {
  try {
    const q = query(
      collection(db, 'reviews'),
      where('status', '==', 'approved'),
      orderBy('createdAt', 'desc')
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ReviewRecord, 'id'>) }));
  } catch (error) {
    // Fallback query without composite index if index is not yet built
    try {
      const qSimple = query(collection(db, 'reviews'), where('status', '==', 'approved'));
      const snap = await getDocs(qSimple);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ReviewRecord, 'id'>) }));
    } catch (innerErr) {
      handleFirestoreError(innerErr, OperationType.LIST, 'reviews');
    }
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
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
  if (!res.ok || !data.ok || !data.id) {
    throw new Error(data.error || 'Could not submit review right now.');
  }
  return data.id;
}

export async function incrementReviewHelpful(reviewId: string, _currentCount?: number): Promise<void> {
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
    const snap = await getDoc(doc(db, 'coupons', clean));
    return snap.exists() ? (snap.data() as CouponRecord) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `coupons/${clean}`);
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

// --- ADMIN OPERATIONS ---
export async function fetchAdminOrders(pageSize = 500, after = ''): Promise<OrderRecord[]> {
  try {
    const constraints: QueryConstraint[] = [orderBy('createdAt', 'desc')];
    if (after) {
      const cursor = await getDoc(doc(db, 'orders', after));
      if (!cursor.exists()) return [];
      constraints.push(startAfter(cursor));
    }
    const snap = await getDocs(query(collection(db, 'orders'), ...constraints, limit(pageSize)));
    return snap.docs.map((d) => d.data() as OrderRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
  }
}

export async function updateAdminOrderStatus(
  order: OrderRecord,
  nextStatus: OrderStatus,
  nextPaymentStatus: PaymentStatus
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, 'orders', order.orderNumber), {
    status: nextStatus,
    paymentStatus: nextPaymentStatus,
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'order_tracking', `${order.orderNumber}_${order.phone}`), {
    status: nextStatus,
    paymentStatus: nextPaymentStatus,
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.orderNumber}`);
  }
}

export async function fetchAdminReviews(): Promise<ReviewRecord[]> {
  try {
    const q = query(collection(db, 'reviews'), orderBy('createdAt', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ReviewRecord, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'reviews');
  }
}

export async function moderateAdminReview(
  reviewId: string,
  status: 'approved' | 'rejected' | 'pending',
  verifiedPurchase: boolean
): Promise<void> {
  try {
    await updateDoc(doc(db, 'reviews', reviewId), {
      status,
      verifiedPurchase,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `reviews/${reviewId}`);
  }
}

export async function deleteAdminReview(reviewId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'reviews', reviewId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

export async function fetchAdminCoupons(): Promise<CouponRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'coupons'));
    return snap.docs.map((d) => d.data() as CouponRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'coupons');
  }
}

export async function saveAdminCoupon(coupon: CouponRecord): Promise<void> {
  const code = coupon.code.trim().toUpperCase();
  const cleanCoupon = stripUndefinedDeep(coupon);
  try {
    await setDoc(doc(db, 'coupons', code), {
      ...cleanCoupon,
      code,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `coupons/${code}`);
  }
}

export async function fetchAdminSubscribers(max = 500): Promise<SubscriberRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'subscribers'), limit(max)));
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<SubscriberRecord, 'id'>),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'subscribers');
  }
}
