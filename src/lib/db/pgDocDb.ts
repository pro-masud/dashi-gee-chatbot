import crypto from 'crypto';
import type { QueryResult, QueryResultRow } from 'pg';
import { ensurePgSchema, getPgPool, withPgTransaction } from './postgres';

export type WhereFilterOp =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'array-contains'
  | 'in'
  | 'not-in'
  | 'array-contains-any';

export type OrderByDirection = 'asc' | 'desc';

export class Timestamp {
  readonly seconds: number;
  readonly nanoseconds: number;

  constructor(seconds: number, nanoseconds = 0) {
    this.seconds = Math.floor(seconds);
    this.nanoseconds = Math.floor(nanoseconds);
  }

  static now(): Timestamp {
    return Timestamp.fromMillis(Date.now());
  }

  static fromDate(date: Date): Timestamp {
    return Timestamp.fromMillis(date.getTime());
  }

  static fromMillis(ms: number): Timestamp {
    const seconds = Math.floor(ms / 1000);
    const nanoseconds = (ms - seconds * 1000) * 1_000_000;
    return new Timestamp(seconds, nanoseconds);
  }

  toMillis(): number {
    return this.seconds * 1000 + Math.floor(this.nanoseconds / 1_000_000);
  }

  toDate(): Date {
    return new Date(this.toMillis());
  }

  toJSON(): string {
    return this.toDate().toISOString();
  }
}

type FieldSentinel =
  | { __pgFieldOp: 'serverTimestamp' }
  | { __pgFieldOp: 'increment'; delta: number }
  | { __pgFieldOp: 'delete' }
  | { __pgFieldOp: 'arrayUnion'; elements: unknown[] }
  | { __pgFieldOp: 'arrayRemove'; elements: unknown[] };

function isFieldSentinel(val: unknown): val is FieldSentinel {
  return (
    typeof val === 'object' &&
    val !== null &&
    '__pgFieldOp' in val &&
    typeof (val as { __pgFieldOp?: unknown }).__pgFieldOp === 'string'
  );
}

export class FieldValue {
  static serverTimestamp(): FieldSentinel {
    return { __pgFieldOp: 'serverTimestamp' };
  }

  static increment(n: number): FieldSentinel {
    return { __pgFieldOp: 'increment', delta: Number(n) || 0 };
  }

  static delete(): FieldSentinel {
    return { __pgFieldOp: 'delete' };
  }

  static arrayUnion(...elements: unknown[]): FieldSentinel {
    return { __pgFieldOp: 'arrayUnion', elements };
  }

  static arrayRemove(...elements: unknown[]): FieldSentinel {
    return { __pgFieldOp: 'arrayRemove', elements };
  }
}

export interface PgQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

export interface PgDocExecutor extends PgQueryable {
  readonly supportsBatchSql?: boolean;
  /** True for a real PostgreSQL executor: transactions serialise per document via advisory locks. */
  readonly supportsAdvisoryLocks?: boolean;
  transaction<T>(fn: (client: PgQueryable) => Promise<T>): Promise<T>;
}

const defaultExecutor: PgDocExecutor = {
  supportsBatchSql: true,
  supportsAdvisoryLocks: true,
  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    await ensurePgSchema();
    return getPgPool().query<T>(text, params);
  },
  async transaction<T>(fn: (client: PgQueryable) => Promise<T>): Promise<T> {
    return withPgTransaction((client) => fn(client));
  },
};

function generateDocId(): string {
  return crypto.randomBytes(10).toString('base64url');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (v instanceof Date || v instanceof Timestamp || isFieldSentinel(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function getNestedField(obj: Record<string, unknown>, fieldPath: string): unknown {
  if (fieldPath in obj) return obj[fieldPath];
  const parts = fieldPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function setNestedField(target: Record<string, unknown>, fieldPath: string, value: unknown): void {
  const parts = fieldPath.split('.');
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!isPlainObject(cur[key])) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

function deleteNestedField(target: Record<string, unknown>, fieldPath: string): void {
  const parts = fieldPath.split('.');
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!isPlainObject(cur[key])) return;
    cur = cur[key] as Record<string, unknown>;
  }
  delete cur[parts[parts.length - 1]];
}

function sanitizeValueForStorage(
  val: unknown,
  existingVal: unknown,
  nowIso: string
): { skip?: boolean; deleteField?: boolean; value?: unknown } {
  if (val === undefined) return { skip: true };
  if (isFieldSentinel(val)) {
    switch (val.__pgFieldOp) {
      case 'serverTimestamp':
        return { value: nowIso };
      case 'increment': {
        const base = typeof existingVal === 'number' && Number.isFinite(existingVal) ? existingVal : 0;
        return { value: base + val.delta };
      }
      case 'delete':
        return { deleteField: true };
      case 'arrayUnion': {
        const curArr = Array.isArray(existingVal) ? [...existingVal] : [];
        for (const el of val.elements) {
          if (!curArr.some((item) => JSON.stringify(item) === JSON.stringify(el))) {
            curArr.push(el);
          }
        }
        return { value: curArr };
      }
      case 'arrayRemove': {
        const curArr = Array.isArray(existingVal) ? existingVal : [];
        const removeSet = new Set(val.elements.map((el) => JSON.stringify(el)));
        return { value: curArr.filter((item) => !removeSet.has(JSON.stringify(item))) };
      }
    }
  }
  if (val instanceof Timestamp) {
    return { value: val.toDate().toISOString() };
  }
  if (val instanceof Date) {
    return { value: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return {
      value: val
        .filter((item) => item !== undefined)
        .map((item) => {
          const s = sanitizeValueForStorage(item, undefined, nowIso);
          return s.value;
        }),
    };
  }
  if (isPlainObject(val)) {
    const existingObj = isPlainObject(existingVal) ? existingVal : {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      const s = sanitizeValueForStorage(v, existingObj[k], nowIso);
      if (s.skip || s.deleteField) continue;
      out[k] = s.value;
    }
    return { value: out };
  }
  return { value: val };
}

export function applyDocumentWrite(
  existing: Record<string, unknown> | null,
  patch: Record<string, unknown>,
  mode: 'set' | 'merge' | 'update',
  nowIso: string
): Record<string, unknown> {
  const base: Record<string, unknown> =
    mode === 'set' ? {} : existing ? structuredClone(existing) : {};

  for (const [key, rawVal] of Object.entries(patch)) {
    if (rawVal === undefined) continue;
    if (mode === 'update' && key.includes('.')) {
      const prev = getNestedField(base, key);
      const res = sanitizeValueForStorage(rawVal, prev, nowIso);
      if (res.skip) continue;
      if (res.deleteField) {
        deleteNestedField(base, key);
      } else {
        setNestedField(base, key, res.value);
      }
      continue;
    }

    const prev = base[key];
    if (mode === 'merge' && isPlainObject(rawVal) && isPlainObject(prev)) {
      base[key] = applyDocumentWrite(prev, rawVal, 'merge', nowIso);
      continue;
    }
    const res = sanitizeValueForStorage(rawVal, prev, nowIso);
    if (res.skip) continue;
    if (res.deleteField) {
      delete base[key];
    } else {
      base[key] = res.value;
    }
  }
  return base;
}

function toComparable(v: unknown): number | string | boolean | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    // ISO timestamp strings sort chronologically and lexicographically alike,
    // and comparing as strings handles both ISO dates and arbitrary text cleanly.
    return v;
  }
  if (typeof v === 'object' && 'seconds' in (v as Record<string, unknown>)) {
    const rec = v as { seconds?: unknown; nanoseconds?: unknown };
    if (typeof rec.seconds === 'number') {
      return new Date(rec.seconds * 1000 + Math.floor(Number(rec.nanoseconds || 0) / 1e6)).toISOString();
    }
  }
  return String(v);
}

function compareValues(a: unknown, b: unknown): number {
  const ca = toComparable(a);
  const cb = toComparable(b);
  if (ca === cb) return 0;
  if (ca === null) return -1;
  if (cb === null) return 1;
  if (typeof ca === 'number' && typeof cb === 'number') {
    return ca < cb ? -1 : 1;
  }
  if (typeof ca === 'boolean' && typeof cb === 'boolean') {
    return ca === cb ? 0 : ca ? 1 : -1;
  }
  const sa = String(ca);
  const sb = String(cb);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function matchesFilter(
  docData: Record<string, unknown>,
  field: string,
  op: WhereFilterOp,
  val: unknown
): boolean {
  const actual = getNestedField(docData, field);
  switch (op) {
    case '==':
      return compareValues(actual, val) === 0;
    case '!=':
      return compareValues(actual, val) !== 0;
    case '<':
      return actual !== undefined && actual !== null && compareValues(actual, val) < 0;
    case '<=':
      return actual !== undefined && actual !== null && compareValues(actual, val) <= 0;
    case '>':
      return actual !== undefined && actual !== null && compareValues(actual, val) > 0;
    case '>=':
      return actual !== undefined && actual !== null && compareValues(actual, val) >= 0;
    case 'array-contains':
      return Array.isArray(actual) && actual.some((el) => compareValues(el, val) === 0);
    case 'in':
      return Array.isArray(val) && val.some((el) => compareValues(actual, el) === 0);
    case 'not-in':
      return Array.isArray(val) && !val.some((el) => compareValues(actual, el) === 0);
    case 'array-contains-any':
      return (
        Array.isArray(actual) &&
        Array.isArray(val) &&
        actual.some((el) => val.some((target) => compareValues(el, target) === 0))
      );
    default:
      return false;
  }
}

export interface StoredDocRow {
  id: string;
  data: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

async function readSingleDoc(
  client: PgQueryable,
  collection: string,
  docId: string
): Promise<StoredDocRow | null> {
  if (collection === 'orders') {
    const res = await client.query<{
      order_number: string;
      data: Record<string, unknown>;
      created_at: Date;
      updated_at: Date;
    }>(
      'SELECT order_number, data, created_at, updated_at FROM orders WHERE order_number = $1 LIMIT 1',
      [docId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.order_number,
      data: (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
  const res = await client.query<{
    doc_id: string;
    data: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
  }>(
    'SELECT doc_id, data, created_at, updated_at FROM app_documents WHERE collection = $1 AND doc_id = $2 LIMIT 1',
    [collection, docId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.doc_id,
    data: (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

async function writeSingleDoc(
  client: PgQueryable,
  collection: string,
  docId: string,
  data: Record<string, unknown>,
  nowIso: string
): Promise<void> {
  const createdIso =
    typeof data.createdAt === 'string' && !Number.isNaN(Date.parse(data.createdAt))
      ? data.createdAt
      : nowIso;
  if (collection === 'orders') {
    const phone = String(data.phone || '');
    const status = String(data.status || 'pending');
    const totalBdt = Number(data.totalBdt ?? 0) || 0;
    const trackingHash =
      typeof data.trackingTokenHash === 'string' && data.trackingTokenHash
        ? data.trackingTokenHash
        : null;
    await client.query(
      `INSERT INTO orders (order_number, phone, status, total_bdt, tracking_token_hash, data, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, $8::timestamptz)
       ON CONFLICT (order_number) DO UPDATE SET
         phone = EXCLUDED.phone,
         status = EXCLUDED.status,
         total_bdt = EXCLUDED.total_bdt,
         tracking_token_hash = COALESCE(EXCLUDED.tracking_token_hash, orders.tracking_token_hash),
         data = EXCLUDED.data,
         updated_at = EXCLUDED.updated_at`,
      [docId, phone, status, totalBdt, trackingHash, JSON.stringify(data), createdIso, nowIso]
    );
    return;
  }

  await client.query(
    `INSERT INTO app_documents (collection, doc_id, data, created_at, updated_at)
     VALUES ($1, $2, $3::jsonb, $4::timestamptz, $5::timestamptz)
     ON CONFLICT (collection, doc_id) DO UPDATE SET
       data = EXCLUDED.data,
       updated_at = EXCLUDED.updated_at`,
    [collection, docId, JSON.stringify(data), createdIso, nowIso]
  );
}

async function deleteSingleDoc(
  client: PgQueryable,
  collection: string,
  docId: string
): Promise<void> {
  if (collection === 'orders') {
    await client.query('DELETE FROM orders WHERE order_number = $1', [docId]);
    return;
  }
  await client.query('DELETE FROM app_documents WHERE collection = $1 AND doc_id = $2', [
    collection,
    docId,
  ]);
}

/** Top-level string equality that SQL can safely pre-filter on (JS still re-applies the exact filter). */
interface SqlPrefilter {
  field: string;
  value: string;
}

/**
 * Derives conservative SQL pre-filters from `==` query filters. It only ever narrows to a SUPERSET
 * of what the in-memory filter accepts (text equality of `data->>field`), so results stay identical
 * while far fewer rows are loaded and parsed. Time-like fields are skipped because they are stored
 * as structured values and compared specially in memory.
 */
function sqlPrefiltersFor(filters: QueryFilter[]): SqlPrefilter[] {
  const out: SqlPrefilter[] = [];
  for (const f of filters) {
    if (f.op !== '==' || typeof f.val !== 'string') continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.field)) continue;
    if (/(At|Date|Time|Timestamp)$/.test(f.field)) continue;
    out.push({ field: f.field, value: f.val });
  }
  return out;
}

async function readCollectionDocs(
  client: PgQueryable,
  collection: string,
  prefilters: SqlPrefilter[] = []
): Promise<StoredDocRow[]> {
  if (collection === 'orders') {
    const params: unknown[] = [];
    const where = prefilters
      .map((f) => {
        params.push(f.field, f.value);
        return `data->>$${params.length - 1}::text = $${params.length}::text`;
      })
      .join(' AND ');
    const res = await client.query<{
      order_number: string;
      data: Record<string, unknown>;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT order_number, data, created_at, updated_at FROM orders${
        where ? ` WHERE ${where}` : ''
      } ORDER BY created_at DESC`,
      params
    );
    return res.rows.map((row) => ({
      id: row.order_number,
      data: (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    }));
  }
  const res = await client.query<{
    doc_id: string;
    data: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT doc_id, data, created_at, updated_at FROM app_documents WHERE collection = $1${prefilters
      .map((_, i) => ` AND data->>$${i * 2 + 2}::text = $${i * 2 + 3}::text`)
      .join('')} ORDER BY updated_at DESC`,
    [collection, ...prefilters.flatMap((f) => [f.field, f.value])]
  );
  return res.rows.map((row) => ({
    id: row.doc_id,
    data: (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PgDocumentData = Record<string, any>;

export class PgDocSnapshot {
  readonly id: string;
  readonly exists: boolean;
  readonly ref: PgDocRef;
  readonly createTime?: Timestamp;
  readonly updateTime?: Timestamp;
  protected readonly rawData: PgDocumentData | undefined;

  constructor(ref: PgDocRef, row: StoredDocRow | null) {
    this.ref = ref;
    this.id = ref.id;
    this.exists = Boolean(row);
    this.rawData = row ? structuredClone(row.data) : undefined;
    this.createTime = row ? Timestamp.fromDate(row.createdAt) : undefined;
    this.updateTime = row ? Timestamp.fromDate(row.updatedAt) : undefined;
  }

  data(): PgDocumentData | undefined {
    return this.rawData ? structuredClone(this.rawData) : undefined;
  }

  get(fieldPath: string): unknown {
    return this.rawData ? getNestedField(this.rawData, fieldPath) : undefined;
  }
}

export class PgQueryDocSnapshot extends PgDocSnapshot {
  constructor(ref: PgDocRef, row: StoredDocRow) {
    super(ref, row);
  }

  override data(): PgDocumentData {
    return structuredClone(this.rawData || {});
  }
}

export class PgQuerySnapshot {
  readonly docs: PgQueryDocSnapshot[];
  readonly empty: boolean;
  readonly size: number;

  constructor(docs: PgQueryDocSnapshot[]) {
    this.docs = docs;
    this.size = docs.length;
    this.empty = docs.length === 0;
  }

  forEach(cb: (doc: PgQueryDocSnapshot) => void): void {
    this.docs.forEach(cb);
  }
}

export class PgDocRef {
  readonly collectionName: string;
  readonly id: string;
  readonly path: string;
  private readonly executor: PgDocExecutor;

  constructor(executor: PgDocExecutor, collectionName: string, id: string) {
    this.executor = executor;
    this.collectionName = collectionName;
    this.id = id;
    this.path = `${collectionName}/${id}`;
  }

  collection(subCollectionName: string): PgCollectionRef {
    const sub = subCollectionName.replace(/^\/+|\/+$/g, '');
    return new PgCollectionRef(this.executor, `${this.path}/${sub}`);
  }

  async get(): Promise<PgDocSnapshot> {
    const row = await readSingleDoc(this.executor, this.collectionName, this.id);
    return new PgDocSnapshot(this, row);
  }

  async set(data: object, options?: { merge?: boolean }): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.executor.transaction(async (client) => {
      const existing = options?.merge
        ? await readSingleDoc(client, this.collectionName, this.id)
        : null;
      const merged = applyDocumentWrite(
        existing ? existing.data : null,
        data as Record<string, unknown>,
        options?.merge ? 'merge' : 'set',
        nowIso
      );
      await writeSingleDoc(client, this.collectionName, this.id, merged, nowIso);
    });
  }

  async update(data: object): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.executor.transaction(async (client) => {
      const existing = await readSingleDoc(client, this.collectionName, this.id);
      if (!existing) {
        const err = new Error(`NOT_FOUND: ${this.path}`) as Error & { code?: number };
        err.code = 5;
        throw err;
      }
      const next = applyDocumentWrite(
        existing.data,
        data as Record<string, unknown>,
        'update',
        nowIso
      );
      await writeSingleDoc(client, this.collectionName, this.id, next, nowIso);
    });
  }

  async delete(): Promise<void> {
    await deleteSingleDoc(this.executor, this.collectionName, this.id);
  }
}

interface QueryFilter {
  field: string;
  op: WhereFilterOp;
  val: unknown;
}

interface QueryOrder {
  field: string;
  dir: OrderByDirection;
}

export class PgQuery {
  protected readonly executor: PgDocExecutor;
  protected readonly collectionName: string;
  protected readonly filters: QueryFilter[];
  protected readonly orders: QueryOrder[];
  protected readonly limitCount: number | null;
  protected readonly startAfterSnap: PgDocSnapshot | null;

  constructor(
    executor: PgDocExecutor,
    collectionName: string,
    filters: QueryFilter[] = [],
    orders: QueryOrder[] = [],
    limitCount: number | null = null,
    startAfterSnap: PgDocSnapshot | null = null
  ) {
    this.executor = executor;
    this.collectionName = collectionName;
    this.filters = filters;
    this.orders = orders;
    this.limitCount = limitCount;
    this.startAfterSnap = startAfterSnap;
  }

  where(field: string, op: WhereFilterOp, val: unknown): PgQuery {
    return new PgQuery(
      this.executor,
      this.collectionName,
      [...this.filters, { field, op, val }],
      this.orders,
      this.limitCount,
      this.startAfterSnap
    );
  }

  orderBy(field: string, dir: OrderByDirection = 'asc'): PgQuery {
    return new PgQuery(
      this.executor,
      this.collectionName,
      this.filters,
      [...this.orders, { field, dir }],
      this.limitCount,
      this.startAfterSnap
    );
  }

  limit(n: number): PgQuery {
    return new PgQuery(
      this.executor,
      this.collectionName,
      this.filters,
      this.orders,
      Math.max(0, Math.floor(n)),
      this.startAfterSnap
    );
  }

  startAfter(snap: PgDocSnapshot): PgQuery {
    return new PgQuery(
      this.executor,
      this.collectionName,
      this.filters,
      this.orders,
      this.limitCount,
      snap
    );
  }

  select(..._fields: string[]): PgQuery {
    void _fields;
    return this;
  }

  count(): { get: () => Promise<{ data: () => { count: number } }> } {
    return {
      get: async () => {
        // Unfiltered count: let PostgreSQL count rows instead of loading and parsing every document.
        if (this.filters.length === 0 && !this.startAfterSnap && this.executor.supportsBatchSql) {
          const res =
            this.collectionName === 'orders'
              ? await this.executor.query<{ n: string }>('SELECT count(*)::text AS n FROM orders')
              : await this.executor.query<{ n: string }>(
                  'SELECT count(*)::text AS n FROM app_documents WHERE collection = $1',
                  [this.collectionName]
                );
          const n = Number(res.rows[0]?.n ?? 0);
          return { data: () => ({ count: Number.isFinite(n) ? n : 0 }) };
        }
        const snap = await this.executeWithClient(this.executor, true);
        const total = snap.size;
        return {
          data: () => ({ count: total }),
        };
      },
    };
  }

  async get(): Promise<PgQuerySnapshot> {
    return this.executeWithClient(this.executor, false);
  }

  async executeWithClient(
    client: PgQueryable,
    ignoreLimit = false
  ): Promise<PgQuerySnapshot> {
    const rows = await readCollectionDocs(
      client,
      this.collectionName,
      sqlPrefiltersFor(this.filters)
    );
    let matched = rows.filter((row) =>
      this.filters.every((f) => matchesFilter(row.data, f.field, f.op, f.val))
    );

    if (this.orders.length > 0) {
      matched.sort((a, b) => {
        for (const o of this.orders) {
          const av =
            o.field === 'createdAt'
              ? getNestedField(a.data, o.field) ?? a.createdAt.toISOString()
              : o.field === 'updatedAt'
                ? getNestedField(a.data, o.field) ?? a.updatedAt.toISOString()
                : getNestedField(a.data, o.field);
          const bv =
            o.field === 'createdAt'
              ? getNestedField(b.data, o.field) ?? b.createdAt.toISOString()
              : o.field === 'updatedAt'
                ? getNestedField(b.data, o.field) ?? b.updatedAt.toISOString()
                : getNestedField(b.data, o.field);
          const cmp = compareValues(av, bv);
          if (cmp !== 0) return o.dir === 'desc' ? -cmp : cmp;
        }
        return a.id.localeCompare(b.id);
      });
    }

    if (this.startAfterSnap) {
      const idx = matched.findIndex((r) => r.id === this.startAfterSnap!.id);
      if (idx >= 0) {
        matched = matched.slice(idx + 1);
      }
    }

    if (!ignoreLimit && this.limitCount !== null) {
      matched = matched.slice(0, this.limitCount);
    }

    const snaps = matched.map(
      (row) => new PgQueryDocSnapshot(new PgDocRef(this.executor, this.collectionName, row.id), row)
    );
    return new PgQuerySnapshot(snaps);
  }
}

export class PgCollectionRef extends PgQuery {
  constructor(executor: PgDocExecutor, collectionName: string) {
    super(executor, collectionName);
  }

  doc(id?: string): PgDocRef {
    const docId = id && id.trim() ? id.trim() : generateDocId();
    return new PgDocRef(this.executor, this.collectionName, docId);
  }

  async add(data: object): Promise<PgDocRef> {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
}

type PendingOp =
  | { type: 'create'; ref: PgDocRef; data: Record<string, unknown> }
  | { type: 'set'; ref: PgDocRef; data: Record<string, unknown>; merge: boolean }
  | { type: 'update'; ref: PgDocRef; data: Record<string, unknown> }
  | { type: 'delete'; ref: PgDocRef };

function docMapKey(collection: string, docId: string): string {
  return `${collection}\0${docId}`;
}

/**
 * Serialises concurrent transactions that touch the same documents (Firestore-style semantics on
 * top of READ COMMITTED). Transaction-scoped advisory locks are taken in sorted key order, held
 * until COMMIT/ROLLBACK, and also cover rows that do not exist yet — so a read-modify-write of
 * stock, coupon counters or idempotency keys can never interleave with another order.
 */
async function lockDocs(
  client: PgQueryable,
  targets: Array<{ collection: string; id: string }>
): Promise<void> {
  const keys = Array.from(new Set(targets.map((t) => `${t.collection}/${t.id}`))).sort();
  for (const key of keys) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
  }
}

async function readManyDocs(
  client: PgQueryable,
  targets: Array<{ collection: string; id: string }>,
  supportsBatchSql: boolean
): Promise<Map<string, StoredDocRow | null>> {
  const result = new Map<string, StoredDocRow | null>();
  if (targets.length === 0) return result;

  const unique: Array<{ collection: string; id: string; key: string }> = [];
  const seen = new Set<string>();
  for (const t of targets) {
    const key = docMapKey(t.collection, t.id);
    if (seen.has(key)) continue;
    seen.add(key);
    result.set(key, null);
    unique.push({ collection: t.collection, id: t.id, key });
  }

  if (!supportsBatchSql || unique.length === 1) {
    for (const u of unique) {
      const row = await readSingleDoc(client, u.collection, u.id);
      result.set(u.key, row);
    }
    return result;
  }

  const orderIds: string[] = [];
  const appCols: string[] = [];
  const appIds: string[] = [];
  for (const u of unique) {
    if (u.collection === 'orders') {
      orderIds.push(u.id);
    } else {
      appCols.push(u.collection);
      appIds.push(u.id);
    }
  }

  type BatchReadRow = {
    collection: string;
    doc_id: string;
    data: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
  };

  let rows: BatchReadRow[] = [];
  if (orderIds.length > 0 && appCols.length > 0) {
    const res = await client.query<BatchReadRow>(
      `SELECT 'orders'::text AS collection, order_number AS doc_id, data, created_at, updated_at
       FROM orders
       WHERE order_number = ANY($1::text[])
       UNION ALL
       SELECT d.collection, d.doc_id, d.data, d.created_at, d.updated_at
       FROM app_documents d
       JOIN UNNEST($2::text[], $3::text[]) AS k(collection, doc_id)
         ON d.collection = k.collection AND d.doc_id = k.doc_id`,
      [orderIds, appCols, appIds]
    );
    rows = res.rows;
  } else if (orderIds.length > 0) {
    const res = await client.query<BatchReadRow>(
      `SELECT 'orders'::text AS collection, order_number AS doc_id, data, created_at, updated_at
       FROM orders
       WHERE order_number = ANY($1::text[])`,
      [orderIds]
    );
    rows = res.rows;
  } else if (appCols.length > 0) {
    const res = await client.query<BatchReadRow>(
      `SELECT d.collection, d.doc_id, d.data, d.created_at, d.updated_at
       FROM app_documents d
       JOIN UNNEST($1::text[], $2::text[]) AS k(collection, doc_id)
         ON d.collection = k.collection AND d.doc_id = k.doc_id`,
      [appCols, appIds]
    );
    rows = res.rows;
  }

  for (const row of rows) {
    const key = docMapKey(row.collection, row.doc_id);
    result.set(key, {
      id: row.doc_id,
      data: (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    });
  }

  return result;
}

async function flushPendingOps(
  client: PgQueryable,
  ops: PendingOp[],
  supportsBatchSql = false,
  preloadedReads?: Map<string, StoredDocRow | null>
): Promise<void> {
  if (ops.length === 0) return;
  const nowIso = new Date().toISOString();

  // 1. Pre-load existing rows for any create / update / merge op not already cached by tx.get / tx.getAll
  const stateMap = new Map<string, Record<string, unknown> | null>();
  if (preloadedReads) {
    for (const [key, row] of preloadedReads.entries()) {
      stateMap.set(key, row ? { ...row.data } : null);
    }
  }

  const missingReads: Array<{ collection: string; id: string }> = [];
  const touchedBefore = new Set<string>();
  for (const op of ops) {
    const key = docMapKey(op.ref.collectionName, op.ref.id);
    const needsExisting =
      op.type === 'create' || op.type === 'update' || (op.type === 'set' && op.merge);
    if (needsExisting && !stateMap.has(key) && !touchedBefore.has(key)) {
      missingReads.push({ collection: op.ref.collectionName, id: op.ref.id });
    }
    touchedBefore.add(key);
  }

  if (missingReads.length > 0) {
    const fetched = await readManyDocs(client, missingReads, supportsBatchSql);
    for (const [key, row] of fetched.entries()) {
      stateMap.set(key, row ? { ...row.data } : null);
    }
  }

  // 2. Fold all operations sequentially in memory so multi-op mutations on the same doc stay exact
  const finalUpserts = new Map<string, { collection: string; id: string; data: Record<string, unknown> }>();
  const finalDeletes = new Map<string, { collection: string; id: string }>();

  for (const op of ops) {
    const collection = op.ref.collectionName;
    const id = op.ref.id;
    const key = docMapKey(collection, id);

    if (op.type === 'delete') {
      stateMap.set(key, null);
      finalUpserts.delete(key);
      finalDeletes.set(key, { collection, id });
      continue;
    }

    if (op.type === 'create') {
      const existing = stateMap.get(key) ?? null;
      if (existing) {
        const err = new Error(`ALREADY_EXISTS: ${op.ref.path}`) as Error & { code?: number };
        err.code = 6;
        throw err;
      }
      const next = applyDocumentWrite(null, op.data, 'set', nowIso);
      stateMap.set(key, next);
      finalDeletes.delete(key);
      finalUpserts.set(key, { collection, id, data: next });
      continue;
    }

    if (op.type === 'update') {
      const existing = stateMap.get(key) ?? null;
      if (!existing) {
        const err = new Error(`NOT_FOUND: ${op.ref.path}`) as Error & { code?: number };
        err.code = 5;
        throw err;
      }
      const next = applyDocumentWrite(existing, op.data, 'update', nowIso);
      stateMap.set(key, next);
      finalDeletes.delete(key);
      finalUpserts.set(key, { collection, id, data: next });
      continue;
    }

    const existing = op.merge ? (stateMap.get(key) ?? null) : null;
    const next = applyDocumentWrite(existing, op.data, op.merge ? 'merge' : 'set', nowIso);
    stateMap.set(key, next);
    finalDeletes.delete(key);
    finalUpserts.set(key, { collection, id, data: next });
  }

  // 3. Flush folded writes/deletes — single batched SQL per table on real PostgreSQL
  if (!supportsBatchSql) {
    for (const del of finalDeletes.values()) {
      await deleteSingleDoc(client, del.collection, del.id);
    }
    for (const item of finalUpserts.values()) {
      await writeSingleDoc(client, item.collection, item.id, item.data, nowIso);
    }
    return;
  }

  const orderDeletes: string[] = [];
  const appDelCols: string[] = [];
  const appDelIds: string[] = [];
  for (const del of finalDeletes.values()) {
    if (del.collection === 'orders') {
      orderDeletes.push(del.id);
    } else {
      appDelCols.push(del.collection);
      appDelIds.push(del.id);
    }
  }

  const orderUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
  const appUpserts: Array<{ collection: string; id: string; data: Record<string, unknown> }> = [];
  for (const item of finalUpserts.values()) {
    if (item.collection === 'orders') {
      orderUpserts.push({ id: item.id, data: item.data });
    } else {
      appUpserts.push(item);
    }
  }

  const writeTasks: Promise<unknown>[] = [];

  if (orderDeletes.length === 1) {
    writeTasks.push(deleteSingleDoc(client, 'orders', orderDeletes[0]));
  } else if (orderDeletes.length > 1) {
    writeTasks.push(
      client.query('DELETE FROM orders WHERE order_number = ANY($1::text[])', [orderDeletes])
    );
  }

  if (appDelCols.length === 1) {
    writeTasks.push(deleteSingleDoc(client, appDelCols[0], appDelIds[0]));
  } else if (appDelCols.length > 1) {
    writeTasks.push(
      client.query(
        `DELETE FROM app_documents d
         USING UNNEST($1::text[], $2::text[]) AS k(collection, doc_id)
         WHERE d.collection = k.collection AND d.doc_id = k.doc_id`,
        [appDelCols, appDelIds]
      )
    );
  }

  if (orderUpserts.length === 1) {
    writeTasks.push(writeSingleDoc(client, 'orders', orderUpserts[0].id, orderUpserts[0].data, nowIso));
  } else if (orderUpserts.length > 1) {
    const ids: string[] = [];
    const phones: string[] = [];
    const statuses: string[] = [];
    const totals: number[] = [];
    const hashes: Array<string | null> = [];
    const payloads: string[] = [];
    const createdIsos: string[] = [];
    const updatedIsos: string[] = [];
    for (const item of orderUpserts) {
      const createdIso =
        typeof item.data.createdAt === 'string' && !Number.isNaN(Date.parse(item.data.createdAt))
          ? item.data.createdAt
          : nowIso;
      ids.push(item.id);
      phones.push(String(item.data.phone || ''));
      statuses.push(String(item.data.status || 'pending'));
      totals.push(Number(item.data.totalBdt ?? 0) || 0);
      hashes.push(
        typeof item.data.trackingTokenHash === 'string' && item.data.trackingTokenHash
          ? item.data.trackingTokenHash
          : null
      );
      payloads.push(JSON.stringify(item.data));
      createdIsos.push(createdIso);
      updatedIsos.push(nowIso);
    }
    writeTasks.push(
      client.query(
        `INSERT INTO orders (order_number, phone, status, total_bdt, tracking_token_hash, data, created_at, updated_at)
         SELECT k.order_number, k.phone, k.status, k.total_bdt, k.tracking_token_hash, k.data::jsonb, k.created_at::timestamptz, k.updated_at::timestamptz
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::numeric[], $5::text[], $6::text[], $7::text[], $8::text[])
           AS k(order_number, phone, status, total_bdt, tracking_token_hash, data, created_at, updated_at)
         ON CONFLICT (order_number) DO UPDATE SET
           phone = EXCLUDED.phone,
           status = EXCLUDED.status,
           total_bdt = EXCLUDED.total_bdt,
           tracking_token_hash = COALESCE(EXCLUDED.tracking_token_hash, orders.tracking_token_hash),
           data = EXCLUDED.data,
           updated_at = EXCLUDED.updated_at`,
        [ids, phones, statuses, totals, hashes, payloads, createdIsos, updatedIsos]
      )
    );
  }

  if (appUpserts.length === 1) {
    writeTasks.push(
      writeSingleDoc(client, appUpserts[0].collection, appUpserts[0].id, appUpserts[0].data, nowIso)
    );
  } else if (appUpserts.length > 1) {
    const cols: string[] = [];
    const ids: string[] = [];
    const payloads: string[] = [];
    const createdIsos: string[] = [];
    const updatedIsos: string[] = [];
    for (const item of appUpserts) {
      const createdIso =
        typeof item.data.createdAt === 'string' && !Number.isNaN(Date.parse(item.data.createdAt))
          ? item.data.createdAt
          : nowIso;
      cols.push(item.collection);
      ids.push(item.id);
      payloads.push(JSON.stringify(item.data));
      createdIsos.push(createdIso);
      updatedIsos.push(nowIso);
    }
    writeTasks.push(
      client.query(
        `INSERT INTO app_documents (collection, doc_id, data, created_at, updated_at)
         SELECT k.collection, k.doc_id, k.data::jsonb, k.created_at::timestamptz, k.updated_at::timestamptz
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
           AS k(collection, doc_id, data, created_at, updated_at)
         ON CONFLICT (collection, doc_id) DO UPDATE SET
           data = EXCLUDED.data,
           updated_at = EXCLUDED.updated_at`,
        [cols, ids, payloads, createdIsos, updatedIsos]
      )
    );
  }

  if (writeTasks.length > 0) {
    await Promise.all(writeTasks);
  }
}

export class PgWriteBatch {
  private readonly executor: PgDocExecutor;
  private readonly ops: PendingOp[] = [];

  constructor(executor: PgDocExecutor) {
    this.executor = executor;
  }

  create(ref: PgDocRef, data: object): this {
    this.ops.push({ type: 'create', ref, data: data as Record<string, unknown> });
    return this;
  }

  set(ref: PgDocRef, data: object, options?: { merge?: boolean }): this {
    this.ops.push({
      type: 'set',
      ref,
      data: data as Record<string, unknown>,
      merge: Boolean(options?.merge),
    });
    return this;
  }

  update(ref: PgDocRef, data: object): this {
    this.ops.push({ type: 'update', ref, data: data as Record<string, unknown> });
    return this;
  }

  delete(ref: PgDocRef): this {
    this.ops.push({ type: 'delete', ref });
    return this;
  }

  async commit(): Promise<void> {
    if (this.ops.length === 0) return;
    const supportsBatchSql = Boolean(this.executor.supportsBatchSql);
    await this.executor.transaction(async (client) => {
      await flushPendingOps(client, this.ops, supportsBatchSql);
    });
  }
}

export class PgTransaction {
  private readonly client: PgQueryable;
  private readonly supportsBatchSql: boolean;
  private readonly advisoryLocks: boolean;
  readonly readCache = new Map<string, StoredDocRow | null>();
  readonly ops: PendingOp[] = [];

  constructor(client: PgQueryable, supportsBatchSql = false, advisoryLocks = false) {
    this.client = client;
    this.supportsBatchSql = supportsBatchSql;
    this.advisoryLocks = advisoryLocks;
  }

  get(target: PgDocRef): Promise<PgDocSnapshot>;
  get(target: PgQuery): Promise<PgQuerySnapshot>;
  async get(target: PgDocRef | PgQuery): Promise<PgDocSnapshot | PgQuerySnapshot> {
    if (target instanceof PgDocRef) {
      if (this.advisoryLocks) {
        await lockDocs(this.client, [{ collection: target.collectionName, id: target.id }]);
      }
      const row = await readSingleDoc(this.client, target.collectionName, target.id);
      this.readCache.set(docMapKey(target.collectionName, target.id), row);
      return new PgDocSnapshot(target, row);
    }
    return target.executeWithClient(this.client, false);
  }

  async getAll(...refs: PgDocRef[]): Promise<PgDocSnapshot[]> {
    if (refs.length === 0) return [];
    if (this.advisoryLocks) {
      await lockDocs(
        this.client,
        refs.map((r) => ({ collection: r.collectionName, id: r.id }))
      );
    }
    const fetched = await readManyDocs(
      this.client,
      refs.map((r) => ({ collection: r.collectionName, id: r.id })),
      this.supportsBatchSql
    );
    const out: PgDocSnapshot[] = [];
    for (const ref of refs) {
      const key = docMapKey(ref.collectionName, ref.id);
      const row = fetched.get(key) ?? null;
      this.readCache.set(key, row);
      out.push(new PgDocSnapshot(ref, row));
    }
    return out;
  }

  create(ref: PgDocRef, data: object): this {
    this.ops.push({ type: 'create', ref, data: data as Record<string, unknown> });
    return this;
  }

  set(ref: PgDocRef, data: object, options?: { merge?: boolean }): this {
    this.ops.push({
      type: 'set',
      ref,
      data: data as Record<string, unknown>,
      merge: Boolean(options?.merge),
    });
    return this;
  }

  update(ref: PgDocRef, data: object): this {
    this.ops.push({ type: 'update', ref, data: data as Record<string, unknown> });
    return this;
  }

  delete(ref: PgDocRef): this {
    this.ops.push({ type: 'delete', ref });
    return this;
  }
}

export class PgDocDb {
  private readonly executor: PgDocExecutor;

  constructor(executor: PgDocExecutor = defaultExecutor) {
    this.executor = executor;
  }

  collection(name: string): PgCollectionRef {
    return new PgCollectionRef(this.executor, name.replace(/^\/+|\/+$/g, ''));
  }

  doc(fullPath: string): PgDocRef {
    const clean = fullPath.replace(/^\/+|\/+$/g, '');
    const slash = clean.lastIndexOf('/');
    if (slash < 0) {
      throw new Error(`Invalid document path: ${fullPath}`);
    }
    const collectionName = clean.slice(0, slash);
    const id = clean.slice(slash + 1);
    return new PgDocRef(this.executor, collectionName, id);
  }

  async getAll(...refs: PgDocRef[]): Promise<PgDocSnapshot[]> {
    return Promise.all(refs.map((ref) => ref.get()));
  }

  batch(): PgWriteBatch {
    return new PgWriteBatch(this.executor);
  }

  async runTransaction<T>(fn: (tx: PgTransaction) => Promise<T>): Promise<T> {
    const supportsBatchSql = Boolean(this.executor.supportsBatchSql);
    const advisoryLocks = Boolean(this.executor.supportsAdvisoryLocks);
    return this.executor.transaction(async (client) => {
      const tx = new PgTransaction(client, supportsBatchSql, advisoryLocks);
      const result = await fn(tx);
      if (tx.ops.length > 0) {
        if (advisoryLocks) {
          // Lock every written doc (including ones never read) before folding writes.
          await lockDocs(
            client,
            tx.ops.map((op) => ({ collection: op.ref.collectionName, id: op.ref.id }))
          );
        }
        await flushPendingOps(client, tx.ops, supportsBatchSql, tx.readCache);
      }
      return result;
    });
  }
}

export function createPgDocDb(executor?: PgDocExecutor): PgDocDb {
  return new PgDocDb(executor);
}

let cachedPgDocDb: PgDocDb | null = null;

export function getPgDocDb(): PgDocDb {
  if (!cachedPgDocDb) {
    cachedPgDocDb = new PgDocDb();
  }
  return cachedPgDocDb;
}
