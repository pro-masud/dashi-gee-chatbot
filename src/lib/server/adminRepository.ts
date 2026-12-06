import {
  FieldValue,
  Timestamp,
  type PgDocRef,
  type PgDocSnapshot,
  type PgQuery,
  type WhereFilterOp,
} from '../db/pgDocDb';
import {
  ADMIN_DATABASE_ID,
  ADMIN_PROJECT_ID,
  AdminSdkUnavailableError,
  ensureAdminSdkAdcReady,
  getAdminDb,
  getAdminSdkTestAvailabilityOverride,
  getCachedAdcAvailability,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatbotConfigDoc,
} from '../chatbot/types';
import {
  resolveAssistantUiConfig,
  type AssistantUiConfig,
} from '../chatbot/assistantConfig';
import {
  hashTrackingToken,
  isSafeCourierTrackingUrl,
  timingSafeHexEqual,
} from './requestSecurity';
import {
  DEFAULT_STORE_SETTINGS,
  type OrderRecord,
  type TrackingRecord,
} from '../storeTypes';
import {
  isTestProcessRuntime,
  LiveFirestoreWriteBlockedInTestError,
} from './runtimeGuards';

const DOC_NAME_PREFIX = `projects/${ADMIN_PROJECT_ID}/databases/${ADMIN_DATABASE_ID}/documents/`;

export interface FsValueWire {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: null;
  arrayValue?: { values?: FsValueWire[] };
  mapValue?: { fields?: Record<string, FsValueWire> };
}

export interface FsWriteOp {
  update?: {
    name: string;
    fields?: Record<string, FsValueWire>;
  };
  delete?: string;
  updateMask?: {
    fieldPaths?: string[];
  };
  currentDocument?: {
    exists?: boolean;
    updateTime?: string;
  };
  updateTransforms?: { fieldPath: string; setToServerValue: 'REQUEST_TIME' }[];
}

function decodeWireValue(val: FsValueWire | undefined): unknown {
  if (!val) return undefined;
  if (val.stringValue !== undefined) return val.stringValue;
  if (val.integerValue !== undefined) return Number(val.integerValue);
  if (val.doubleValue !== undefined) return Number(val.doubleValue);
  if (val.booleanValue !== undefined) return val.booleanValue;
  if (val.timestampValue !== undefined) return val.timestampValue;
  if (val.nullValue === null) return null;
  if (val.arrayValue !== undefined) {
    return (val.arrayValue.values || []).map((v) => decodeWireValue(v));
  }
  if (val.mapValue !== undefined) {
    return decodeWireFields(val.mapValue.fields);
  }
  return undefined;
}

function decodeWireFields(fields?: Record<string, FsValueWire>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    const decoded = decodeWireValue(v);
    if (decoded !== undefined) {
      out[k] = decoded;
    }
  }
  return out;
}

export function adminWriteData(op: FsWriteOp): { data: Record<string, unknown>; merge: boolean } {
  const decoded = decodeWireFields(op.update?.fields);
  const mask = op.updateMask?.fieldPaths;
  const merge = Boolean(mask && mask.length > 0);
  const data: Record<string, unknown> = merge
    ? Object.fromEntries(mask!.filter((field) => field in decoded).map((field) => [field, decoded[field]]))
    : { ...decoded };

  for (const transform of op.updateTransforms || []) {
    if (transform.setToServerValue !== 'REQUEST_TIME') {
      throw new Error(`UNSUPPORTED_TRANSFORM on ${transform.fieldPath}`);
    }
    data[transform.fieldPath] = FieldValue.serverTimestamp();
  }
  return { data, merge };
}

function normalizeAdminData(value: unknown): unknown {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((v) => normalizeAdminData(v));
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec.toDate === 'function') {
      try {
        return (rec.toDate as () => Date)().toISOString();
      } catch {
        // ignore
      }
    }
    if (typeof (rec as { toMillis?: unknown }).toMillis === 'function') {
      try {
        return new Date((rec as { toMillis: () => number }).toMillis()).toISOString();
      } catch {
        // ignore
      }
    }
    if (
      typeof rec.seconds === 'number' &&
      typeof rec.nanoseconds === 'number' &&
      Object.keys(rec).length <= 4
    ) {
      try {
        return new Date(rec.seconds * 1000 + Math.floor(rec.nanoseconds / 1000000)).toISOString();
      } catch {
        // ignore
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === 'function') continue;
      out[k] = normalizeAdminData(v);
    }
    return out;
  }
  return value;
}

function extractRelativeDocPath(fullName: string): string {
  if (fullName.startsWith(DOC_NAME_PREFIX)) {
    return fullName.slice(DOC_NAME_PREFIX.length);
  }
  const idx = fullName.indexOf('/documents/');
  if (idx >= 0) {
    return fullName.slice(idx + '/documents/'.length);
  }
  return fullName.replace(/^\/+/, '');
}

function ensureAdminAvailable(): void {
  if (getAdminSdkTestAvailabilityOverride() === false) {
    throw new AdminSdkUnavailableError('Database unavailable (fail-closed test override).');
  }
}

function ensureLiveWriteAllowedInTest(operation: string): void {
  if (isTestProcessRuntime() && !process.env.DATABASE_URL_TEST) {
    throw new LiveFirestoreWriteBlockedInTestError(
      `[SECURITY_GUARD] Blocked live database write in test mode (${operation}).`
    );
  }
}

export interface AdminCommitResult {
  ok: boolean;
  status: number;
  errorText?: string;
}

export async function executeAdminFirestoreCommit(
  writes: FsWriteOp[]
): Promise<AdminCommitResult> {
  ensureLiveWriteAllowedInTest('executeAdminFirestoreCommit');
  ensureAdminAvailable();

  if (getCachedAdcAvailability() === false || !(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }

  try {
    const db = getAdminDb();
    const txPromise = db.runTransaction(async (tx) => {
      const opsWithPaths: Array<{ op: FsWriteOp; path: string }> = [];
      const uniquePaths: string[] = [];
      const uniquePathSet = new Set<string>();

      for (const op of writes) {
        const targetName = op.update?.name || op.delete || '';
        const relPath = extractRelativeDocPath(targetName);
        if (!relPath) continue;
        opsWithPaths.push({ op, path: relPath });
        if (op.currentDocument && !uniquePathSet.has(relPath)) {
          uniquePathSet.add(relPath);
          uniquePaths.push(relPath);
        }
      }

      const refsToFetch = uniquePaths.map((p) => db.doc(p));
      const snaps = refsToFetch.length === 0 ? [] : await tx.getAll(...refsToFetch);

      const snapByPath = new Map<string, PgDocSnapshot>();
      for (let i = 0; i < uniquePaths.length; i++) {
        snapByPath.set(uniquePaths[i], snaps[i]);
      }

      const precheckedRefs = opsWithPaths.map(({ op, path: relPath }) => ({
        op,
        path: relPath,
        snap: op.currentDocument ? snapByPath.get(relPath) : undefined,
      }));

      for (const item of precheckedRefs) {
        const pre = item.op.currentDocument;
        if (!pre || !item.snap) continue;
        if (pre.exists === false && item.snap.exists) {
          const err = new Error('ALREADY_EXISTS') as Error & { httpStatus?: number };
          err.httpStatus = 409;
          throw err;
        }
        if (pre.exists === true && !item.snap.exists) {
          const err = new Error('NOT_FOUND') as Error & { httpStatus?: number };
          err.httpStatus = 404;
          throw err;
        }
        if (pre.updateTime) {
          const actualIso = item.snap.updateTime
            ? item.snap.updateTime.toDate().toISOString()
            : '';
          if (!item.snap.exists || (actualIso && actualIso !== pre.updateTime)) {
            const err = new Error('FAILED_PRECONDITION') as Error & { httpStatus?: number };
            err.httpStatus = 409;
            throw err;
          }
        }
      }

      for (const item of precheckedRefs) {
        const ref = db.doc(item.path);
        if (item.op.delete) {
          tx.delete(ref);
        } else if (item.op.update) {
          const { data, merge } = adminWriteData(item.op);
          if (merge) {
            tx.set(ref, data, { merge: true });
          } else {
            tx.set(ref, data);
          }
        }
      }
    });

    await withAdminSdkTimeout(txPromise, 6000);
    markAdminSdkAvailability(true);
    return { ok: true, status: 200 };
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      throw new AdminSdkUnavailableError(
        err instanceof Error ? err.message : 'Database transaction unavailable'
      );
    }
    const status =
      typeof err === 'object' && err !== null && 'httpStatus' in err
        ? Number((err as { httpStatus?: number }).httpStatus || 500)
        : 500;
    return {
      ok: false,
      status,
      errorText: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface DirectAdminOrderTxInput {
  order: Omit<OrderRecord, 'createdAt' | 'updatedAt'> & { trackingTokenHash?: string };
  trackingPayload: Omit<TrackingRecord, 'updatedAt'>;
  auditId: string;
  tokenMeta?: { tokenId: string; sessionId: string; idemKey: string };
  fingerprintHash?: string;
}

export interface DirectAdminOrderTxResult {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  orderNumberCollision?: boolean;
  outOfStock?: boolean;
  couponExhausted?: boolean;
  serviceUnavailable?: boolean;
  existingOrderNumber?: string;
  fallbackClientRequired?: boolean;
  nextStock?: { stock500g: number; stock1kg: number };
}

function stripUndefinedFields(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export async function executeDirectAdminOrderTransaction(
  input: DirectAdminOrderTxInput
): Promise<DirectAdminOrderTxResult> {
  ensureAdminAvailable();
  ensureLiveWriteAllowedInTest('executeDirectAdminOrderTransaction');

  if (getCachedAdcAvailability() === false || !(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }

  const { order, trackingPayload, auditId, tokenMeta, fingerprintHash } = input;
  const cleanCoupon = String(order.couponCode || '').trim().toUpperCase();

  try {
    const db = getAdminDb();
    const orderRef = db.doc(`orders/${order.orderNumber}`);
    const trackingRef = db.doc(`order_tracking/${order.orderNumber}_${order.phone}`);
    const storeRef = db.doc('store_settings/main');
    const couponRef = cleanCoupon ? db.doc(`coupons/${encodeURIComponent(cleanCoupon)}`) : null;
    const usedTokenRef = tokenMeta ? db.doc(`chatbot_used_tokens/${tokenMeta.tokenId}`) : null;
    const idemRef = tokenMeta ? db.doc(`chatbot_order_idempotency/${tokenMeta.idemKey}`) : null;

    const txPromise = db.runTransaction(async (tx) => {
      const refsToRead: PgDocRef[] = [orderRef, trackingRef, storeRef];
      if (couponRef) refsToRead.push(couponRef);
      if (usedTokenRef) refsToRead.push(usedTokenRef);
      if (idemRef) refsToRead.push(idemRef);

      const snaps = await tx.getAll(...refsToRead);

      let idx = 0;
      const orderSnap = snaps[idx++];
      const trackingSnap = snaps[idx++];
      const storeSnap = snaps[idx++];
      const couponSnap = couponRef ? snaps[idx++] : null;
      const usedTokenSnap = usedTokenRef ? snaps[idx++] : null;
      const idemSnap = idemRef ? snaps[idx++] : null;

      if (idemSnap?.exists) {
        const existingOrderNumber = String(idemSnap.data()?.orderNumber || '').trim() || undefined;
        return { ok: false, conflict: true, existingOrderNumber, error: 'ALREADY_EXISTS' };
      }
      if (usedTokenSnap?.exists) {
        return { ok: false, conflict: true, error: 'TOKEN_ALREADY_USED' };
      }
      if (orderSnap.exists || trackingSnap.exists) {
        return { ok: false, conflict: true, orderNumberCollision: true, error: 'ORDER_NUMBER_COLLISION' };
      }

      const storeData = storeSnap.exists ? storeSnap.data() || {} : {};
      const s500 = Number(storeData.stock500g ?? DEFAULT_STORE_SETTINGS.stock500g);
      const s1k = Number(storeData.stock1kg ?? DEFAULT_STORE_SETTINGS.stock1kg);
      if (s500 < order.qty500g || s1k < order.qty1kg) {
        return { ok: false, conflict: true, outOfStock: true, error: 'INSUFFICIENT_STOCK' };
      }
      const nextStock = {
        stock500g: s500 - order.qty500g,
        stock1kg: s1k - order.qty1kg,
      };

      let nextUsedCount: number | undefined;
      if (couponRef && couponSnap?.exists) {
        const couponData = couponSnap.data() || {};
        const used = Number(couponData.usedCount ?? 0);
        const maxUses = Number(couponData.maxUses ?? 0);
        const active = couponData.active !== false;
        if (!active || (maxUses > 0 && used >= maxUses)) {
          return {
            ok: false,
            conflict: true,
            couponExhausted: true,
            error: 'COUPON_USAGE_LIMIT_REACHED',
          };
        }
        nextUsedCount = used + 1;
      }

      tx.set(orderRef, {
        ...stripUndefinedFields(order as unknown as Record<string, unknown>),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(trackingRef, {
        ...stripUndefinedFields(trackingPayload as unknown as Record<string, unknown>),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db.doc(`order_audit_logs/${auditId}`), {
        orderNumber: order.orderNumber,
        action: 'created',
        actorType: 'system',
        summary: `Order created (${order.itemsSummary}, total ৳${order.totalBdt}).`.slice(0, 300),
        nextStatus: order.status,
        nextTotalBdt: order.totalBdt,
        createdAt: FieldValue.serverTimestamp(),
      });

      tx.set(
        storeRef,
        {
          ...(storeSnap.exists ? {} : DEFAULT_STORE_SETTINGS),
          ...nextStock,
          lastOrderNumber: order.orderNumber,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      if (couponRef && nextUsedCount !== undefined) {
        tx.set(couponRef, { usedCount: nextUsedCount }, { merge: true });
      }

      if (usedTokenRef && idemRef && tokenMeta) {
        tx.set(usedTokenRef, {
          orderNumber: order.orderNumber,
          sessionId: tokenMeta.sessionId.slice(0, 64),
          createdAt: FieldValue.serverTimestamp(),
        });
        tx.set(idemRef, {
          orderNumber: order.orderNumber,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      if (fingerprintHash) {
        tx.set(db.doc(`order_fingerprints/${fingerprintHash}`), {
          orderNumber: order.orderNumber,
          createdAtMs: Date.now(),
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return { ok: true, nextStock };
    });

    const txRes = await withAdminSdkTimeout(txPromise, 15000);
    markAdminSdkAvailability(true);
    return txRes;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      throw new AdminSdkUnavailableError(
        err instanceof Error ? err.message : 'Database order transaction unavailable'
      );
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function adminGetDocumentWithMeta(
  path: string,
  options: { failOnError?: boolean } = {}
): Promise<{ data: Record<string, unknown>; updateTime?: string } | null> {
  ensureAdminAvailable();
  if (isTestProcessRuntime()) {
    return null;
  }
  if (getCachedAdcAvailability() === false || !(await ensureAdminSdkAdcReady())) {
    if (options.failOnError) {
      throw new AdminSdkUnavailableError();
    }
    return null;
  }
  try {
    const db = getAdminDb();
    const snap = await withAdminSdkTimeout(db.doc(path).get(), 4000);
    markAdminSdkAvailability(true);
    if (!snap.exists) return null;
    const raw = (normalizeAdminData(snap.data() || {}) as Record<string, unknown>) || {};
    return {
      data: {
        id: snap.id,
        ...raw,
      },
      updateTime: snap.updateTime ? snap.updateTime.toDate().toISOString() : undefined,
    };
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      if (options.failOnError) {
        throw new AdminSdkUnavailableError(err instanceof Error ? err.message : 'Database read unavailable');
      }
      return null;
    }
    if (options.failOnError) {
      throw new AdminSdkUnavailableError(err instanceof Error ? err.message : 'Database read failed');
    }
    return null;
  }
}

export async function adminListCollection(
  collectionId: string,
  pageSize = 200
): Promise<Record<string, unknown>[]> {
  ensureAdminAvailable();
  if (isTestProcessRuntime()) {
    return [];
  }
  if (getCachedAdcAvailability() === false || !(await ensureAdminSdkAdcReady())) {
    return [];
  }
  try {
    const db = getAdminDb();
    const snap = await withAdminSdkTimeout(db.collection(collectionId).limit(pageSize).get(), 4000);
    markAdminSdkAvailability(true);
    return snap.docs.map((d) => ({
      id: d.id,
      ...((normalizeAdminData(d.data() || {}) as Record<string, unknown>) || {}),
    }));
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return [];
  }
}

const OP_MAP: Record<string, WhereFilterOp> = {
  EQUAL: '==',
  NOT_EQUAL: '!=',
  LESS_THAN: '<',
  LESS_THAN_OR_EQUAL: '<=',
  GREATER_THAN: '>',
  GREATER_THAN_OR_EQUAL: '>=',
  ARRAY_CONTAINS: 'array-contains',
  IN: 'in',
};

function extractStructuredQueryFilters(
  node: Record<string, unknown>,
  out: Array<{ fieldPath: string; op: WhereFilterOp; val: unknown }>
): void {
  if (node.fieldFilter && typeof node.fieldFilter === 'object') {
    const ff = node.fieldFilter as {
      field?: { fieldPath?: string };
      op?: string;
      value?: FsValueWire;
    };
    const fieldPath = ff.field?.fieldPath;
    const op = OP_MAP[String(ff.op || '')];
    const val = decodeWireValue(ff.value);
    if (fieldPath && op && val !== undefined) {
      out.push({ fieldPath, op, val });
    }
  } else if (node.compositeFilter && typeof node.compositeFilter === 'object') {
    const cf = node.compositeFilter as { filters?: Record<string, unknown>[] };
    for (const child of cf.filters || []) {
      extractStructuredQueryFilters(child, out);
    }
  }
}

export async function adminRunStructuredQuery(
  structuredQuery: Record<string, unknown>
): Promise<Record<string, unknown>[]> {
  ensureAdminAvailable();
  if (isTestProcessRuntime()) {
    return [];
  }
  if (getCachedAdcAvailability() === false || !(await ensureAdminSdkAdcReady())) {
    return [];
  }
  try {
    const fromArr = structuredQuery.from as Array<{ collectionId?: string }> | undefined;
    const collectionId = fromArr?.[0]?.collectionId;
    if (!collectionId) return [];

    const db = getAdminDb();
    let q: PgQuery = db.collection(collectionId);

    const parsedFilters: Array<{ fieldPath: string; op: WhereFilterOp; val: unknown }> = [];
    if (structuredQuery.where && typeof structuredQuery.where === 'object') {
      extractStructuredQueryFilters(structuredQuery.where as Record<string, unknown>, parsedFilters);
    }
    for (const f of parsedFilters) {
      q = q.where(f.fieldPath, f.op, f.val);
    }

    const orderByArr = structuredQuery.orderBy as
      | Array<{ field?: { fieldPath?: string }; direction?: string }>
      | undefined;
    if (orderByArr) {
      for (const ob of orderByArr) {
        if (ob.field?.fieldPath) {
          q = q.orderBy(ob.field.fieldPath, ob.direction === 'DESCENDING' ? 'desc' : 'asc');
        }
      }
    }

    if (typeof structuredQuery.limit === 'number' && structuredQuery.limit > 0) {
      q = q.limit(structuredQuery.limit);
    }

    const snap = await withAdminSdkTimeout(q.get(), 4000);
    markAdminSdkAvailability(true);
    return snap.docs.map((d) => ({
      id: d.id,
      ...((normalizeAdminData(d.data() || {}) as Record<string, unknown>) || {}),
    }));
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return [];
  }
}

export interface PublicChatbotConfigPayload {
  enabled: boolean;
  botName: string;
  welcomeMessage: string;
  quickQuestions: string[];
  enableVoiceFeatures: boolean;
}

export function projectPublicChatbotConfig(
  cfg: Partial<ChatbotConfigDoc> | null | undefined
): PublicChatbotConfigPayload {
  const merged = { ...DEFAULT_CHATBOT_CONFIG, ...(cfg || {}) };
  const rawQuestions = Array.isArray(merged.quickQuestionsBn)
    ? merged.quickQuestionsBn
    : Array.isArray(merged.quickQuestionsEn)
      ? merged.quickQuestionsEn
      : [];
  const quickQuestions = rawQuestions
    .map((q) => String(q || '').trim())
    .filter(Boolean)
    .slice(0, 6);
  return {
    enabled: merged.enabled !== false,
    botName: String(merged.botName || DEFAULT_CHATBOT_CONFIG.botName).slice(0, 80),
    welcomeMessage: String(
      merged.welcomeMessageBn ||
        merged.welcomeMessageEn ||
        DEFAULT_CHATBOT_CONFIG.welcomeMessageBn
    ).slice(0, 400),
    quickQuestions,
    enableVoiceFeatures: merged.enableVoiceFeatures === true,
  };
}

export function projectPublicChatbotUiConfig(
  cfg: Partial<ChatbotConfigDoc> | null | undefined
): AssistantUiConfig {
  return resolveAssistantUiConfig(cfg);
}

export function maskBangladeshPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return '***';
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

export function sanitizePublicTrackingRecord(
  record: Record<string, unknown>,
  rawPhone?: string
): TrackingRecord & { maskedPhone?: string } {
  const rawUrl = typeof record.courierTrackingUrl === 'string' ? record.courierTrackingUrl : '';
  const safeUrl = rawUrl && isSafeCourierTrackingUrl(rawUrl) ? rawUrl : '';
  const {
    trackingTokenHash: _dropHash,
    trackingToken: _dropToken,
    phone: recPhone,
    ...rest
  } = record;
  void _dropHash;
  void _dropToken;
  const phoneToMask = rawPhone || (typeof recPhone === 'string' ? recPhone : '');
  return {
    ...(rest as unknown as TrackingRecord),
    courierTrackingUrl: safeUrl || undefined,
    maskedPhone: phoneToMask ? maskBangladeshPhone(phoneToMask) : undefined,
  };
}

export async function adminFindTrackingByToken(
  token: string
): Promise<(TrackingRecord & { maskedPhone?: string }) | null> {
  const clean = String(token || '').trim();
  if (clean.length < 24 || clean.length > 96) return null;
  ensureAdminAvailable();
  const targetHash = hashTrackingToken(clean);
  if (getCachedAdcAvailability() === false || !(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }
  try {
    const db = getAdminDb();
    const snap = await withAdminSdkTimeout(
      db.collection('order_tracking').where('trackingTokenHash', '==', targetHash).limit(1).get(),
      4000
    );
    markAdminSdkAvailability(true);
    if (snap.empty) return null;
    const docData = normalizeAdminData(snap.docs[0].data()) as Record<string, unknown>;
    const storedHash = String(docData.trackingTokenHash || '');
    if (!timingSafeHexEqual(storedHash, targetHash)) return null;
    const docId = snap.docs[0].id;
    const phonePart = docId.includes('_') ? docId.split('_').slice(1).join('_') : '';
    return sanitizePublicTrackingRecord(docData, phonePart);
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    throw new AdminSdkUnavailableError(err instanceof Error ? err.message : 'Tracking lookup failed');
  }
}

export async function adminCreatePendingReview(input: {
  customerName: string;
  district: string;
  rating: number;
  comment: string;
  orderNumber: string;
  photoData: string;
}): Promise<{ id: string }> {
  ensureLiveWriteAllowedInTest('adminCreatePendingReview');
  ensureAdminAvailable();
  if (!(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }
  const id = `rev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    const db = getAdminDb();
    await withAdminSdkTimeout(
      db.collection('reviews').doc(id).set({
        customerName: input.customerName.trim().slice(0, 80),
        district: input.district.trim().slice(0, 80),
        rating: Math.max(1, Math.min(5, Math.round(input.rating))),
        comment: input.comment.trim().slice(0, 600),
        orderNumber: input.orderNumber.trim().toUpperCase().slice(0, 20),
        verifiedPurchase: false,
        helpfulCount: 0,
        photoData: input.photoData.slice(0, 180000),
        status: 'pending',
        createdAt: FieldValue.serverTimestamp(),
      }),
      4000
    );
    markAdminSdkAvailability(true);
    return { id };
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      throw new AdminSdkUnavailableError(err instanceof Error ? err.message : undefined);
    }
    throw err;
  }
}

export async function adminIncrementReviewHelpfulAtomic(reviewId: string): Promise<boolean> {
  ensureLiveWriteAllowedInTest('adminIncrementReviewHelpfulAtomic');
  ensureAdminAvailable();
  if (!(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }
  const cleanId = String(reviewId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,96}$/.test(cleanId)) return false;
  try {
    const db = getAdminDb();
    const ref = db.collection('reviews').doc(cleanId);
    const updated = await withAdminSdkTimeout(
      db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data()?.status !== 'approved') return false;
        tx.update(ref, {
          helpfulCount: FieldValue.increment(1),
        });
        return true;
      }),
      4000
    );
    markAdminSdkAvailability(true);
    return updated;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      throw new AdminSdkUnavailableError(err instanceof Error ? err.message : undefined);
    }
    throw err;
  }
}

export async function adminSubscribeNewsletter(
  email: string,
  lang: 'en' | 'bn'
): Promise<{ id: string }> {
  ensureLiveWriteAllowedInTest('adminSubscribeNewsletter');
  ensureAdminAvailable();
  if (!(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError();
  }
  const clean = email.trim().toLowerCase();
  const id = `sub_${clean.replace(/[^a-z0-9]/g, '_').slice(0, 96)}`;
  try {
    const db = getAdminDb();
    await withAdminSdkTimeout(
      db.collection('subscribers').doc(id).set(
        {
          email: clean,
          lang,
          createdAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      ),
      4000
    );
    markAdminSdkAvailability(true);
    return { id };
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
      throw new AdminSdkUnavailableError(err instanceof Error ? err.message : undefined);
    }
    throw err;
  }
}
