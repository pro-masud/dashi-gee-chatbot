import test from 'node:test';
import assert from 'node:assert/strict';
import type { QueryResult, QueryResultRow } from 'pg';
import {
  checkLoginRateLimit,
  clearLoginRateLimit,
  hashPassword,
  isAdminAccessCodeRequired,
  isAdminSetupKeyRequired,
  signAdminSessionToken,
  validateEmail,
  validatePasswordStrength,
  verifyAdminAccessCode,
  verifyAdminSetupKey,
  verifyPassword,
  verifySessionTokenSignature,
} from '../src/lib/auth/customAuth';
import {
  applyDocumentWrite,
  createPgDocDb,
  FieldValue,
  matchesFilter,
  Timestamp,
  type PgDocExecutor,
} from '../src/lib/db/pgDocDb';
import { normalizePgConnectionString, shouldEnablePgSsl } from '../src/lib/db/postgres';
import { roleHasPermission } from '../src/lib/auth/permissions';

test('scrypt password hashing produces unique salts and verifies accurately', () => {
  const pw = 'DeshiGee@2026!Secure';
  const h1 = hashPassword(pw);
  const h2 = hashPassword(pw);

  assert.ok(h1.startsWith('scrypt$'));
  assert.notEqual(h1, h2, 'each hash must use a unique random salt');
  assert.equal(verifyPassword(pw, h1), true);
  assert.equal(verifyPassword(pw, h2), true);
  assert.equal(verifyPassword('wrong-password', h1), false);
  assert.equal(verifyPassword(pw, 'invalid-hash-format'), false);
  assert.equal(verifyPassword('', h1), false);
});

test('password & email validation enforce minimum strength and clean syntax', () => {
  assert.equal(validateEmail('owner@deshigee.com'), true);
  assert.equal(validateEmail('bad-email'), false);
  assert.ok(validatePasswordStrength('1234567'));
  assert.equal(validatePasswordStrength('12345678'), null);
});

test('HMAC-SHA256 admin session tokens verify, reject tampering, and enforce expiry', () => {
  const token = signAdminSessionToken(
    { uid: 'usr_owner1', email: 'Owner@DeshiGee.com', role: 'owner' },
    3600
  );
  const valid = verifySessionTokenSignature(token);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.payload.uid, 'usr_owner1');
    assert.equal(valid.payload.email, 'owner@deshigee.com');
    assert.equal(valid.payload.role, 'owner');
  }

  // Tampering with payload must fail signature check
  const parts = token.split('.');
  const fakePayload = Buffer.from(
    JSON.stringify({ uid: 'usr_owner1', email: 'attacker@evil.com', role: 'owner', exp: 9999999999 })
  ).toString('base64url');
  const tampered = `${parts[0]}.${fakePayload}.${parts[2]}`;
  const tamperedRes = verifySessionTokenSignature(tampered);
  assert.equal(tamperedRes.ok, false);

  // Expired token must be rejected
  const expired = signAdminSessionToken(
    { uid: 'usr_owner1', email: 'owner@deshigee.com', role: 'owner' },
    -10
  );
  const expRes = verifySessionTokenSignature(expired);
  assert.equal(expRes.ok, false);
  if (!expRes.ok) {
    assert.equal(expRes.reason, 'token_expired');
  }
});

test('login rate limiter blocks after max attempts and clears cleanly', () => {
  const key = `test_rate_${Date.now()}`;
  assert.equal(checkLoginRateLimit(key, 3, 60_000), true);
  assert.equal(checkLoginRateLimit(key, 3, 60_000), true);
  assert.equal(checkLoginRateLimit(key, 3, 60_000), true);
  assert.equal(checkLoginRateLimit(key, 3, 60_000), false);
  clearLoginRateLimit(key);
  assert.equal(checkLoginRateLimit(key, 3, 60_000), true);
});

test('PostgreSQL SSL auto-detection handles Neon, Supabase, and local URLs', () => {
  assert.deepEqual(
    shouldEnablePgSsl('postgresql://user:pass@ep-cool-forest.us-east-2.aws.neon.tech/neondb?sslmode=require'),
    { rejectUnauthorized: false }
  );
  assert.deepEqual(
    shouldEnablePgSsl('postgresql://postgres:pass@db.xyz.supabase.co:5432/postgres'),
    { rejectUnauthorized: false }
  );
  assert.equal(shouldEnablePgSsl('postgresql://postgres:pass@localhost:5432/deshigee'), false);
  assert.equal(
    shouldEnablePgSsl('postgresql://postgres:pass@remote.host:5432/db?sslmode=disable'),
    false
  );
});

test('applyDocumentWrite handles merge, nested updates, serverTimestamp, increment, and delete', () => {
  const nowIso = '2026-12-04T10:00:00.000Z';
  const initial = {
    helpfulCount: 3,
    meta: { note: 'old', keep: true },
    obsolete: 'bye',
  };
  const next = applyDocumentWrite(
    initial,
    {
      helpfulCount: FieldValue.increment(2),
      'meta.note': 'updated',
      obsolete: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    'update',
    nowIso
  );
  assert.equal(next.helpfulCount, 5);
  assert.deepEqual(next.meta, { note: 'updated', keep: true });
  assert.equal('obsolete' in next, false);
  assert.equal(next.updatedAt, nowIso);
});

test('matchesFilter evaluates equality, comparisons, timestamps, in, and array-contains', () => {
  const doc = {
    status: 'approved',
    totalBdt: 1850,
    tags: ['vip', 'dhaka'],
    createdAt: '2026-12-04T10:00:00.000Z',
  };
  assert.equal(matchesFilter(doc, 'status', '==', 'approved'), true);
  assert.equal(matchesFilter(doc, 'totalBdt', '>=', 1500), true);
  assert.equal(matchesFilter(doc, 'totalBdt', '<', 1500), false);
  assert.equal(matchesFilter(doc, 'tags', 'array-contains', 'vip'), true);
  assert.equal(matchesFilter(doc, 'status', 'in', ['approved', 'pending']), true);
  assert.equal(
    matchesFilter(doc, 'createdAt', '>=', Timestamp.fromDate(new Date('2026-12-04T09:00:00.000Z'))),
    true
  );
  assert.equal(
    matchesFilter(doc, 'createdAt', '<', new Date('2026-12-04T09:00:00.000Z')),
    false
  );
});

test('PgDocDb executes parameterized reads, filters, sorting, and atomic transactions', async () => {
  const appDocs = new Map<string, { data: Record<string, unknown>; created_at: Date; updated_at: Date }>();
  const orders = new Map<string, { data: Record<string, unknown>; created_at: Date; updated_at: Date }>();

  const mockQuery = async <T extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> => {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (sql.startsWith('SELECT order_number, data, created_at, updated_at FROM orders WHERE order_number = $1')) {
      const row = orders.get(String(params[0]));
      return {
        rows: (row ? [{ order_number: String(params[0]), ...row }] : []) as unknown as T[],
        rowCount: row ? 1 : 0,
        command: 'SELECT',
        oid: 0,
        fields: [],
      };
    }
    // SQL pre-filters (data->>field = value) only narrow to a superset; the mock returns all rows and
    // PgDocDb re-applies the exact in-memory filter.
    if (
      sql.startsWith('SELECT order_number, data, created_at, updated_at FROM orders ORDER BY') ||
      sql.startsWith('SELECT order_number, data, created_at, updated_at FROM orders WHERE data->>')
    ) {
      const rows = Array.from(orders.entries()).map(([order_number, r]) => ({ order_number, ...r }));
      return { rows: rows as unknown as T[], rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.startsWith('INSERT INTO orders')) {
      const id = String(params[0]);
      const data = JSON.parse(String(params[5]));
      orders.set(id, { data, created_at: new Date(String(params[6])), updated_at: new Date(String(params[7])) });
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.startsWith('SELECT doc_id, data, created_at, updated_at FROM app_documents WHERE collection = $1 AND doc_id = $2')) {
      const key = `${params[0]}/${params[1]}`;
      const row = appDocs.get(key);
      return {
        rows: (row ? [{ doc_id: String(params[1]), ...row }] : []) as unknown as T[],
        rowCount: row ? 1 : 0,
        command: 'SELECT',
        oid: 0,
        fields: [],
      };
    }
    if (
      sql.startsWith('SELECT doc_id, data, created_at, updated_at FROM app_documents WHERE collection = $1 ORDER BY') ||
      sql.startsWith('SELECT doc_id, data, created_at, updated_at FROM app_documents WHERE collection = $1 AND data->>')
    ) {
      const prefix = `${params[0]}/`;
      const rows = Array.from(appDocs.entries())
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, r]) => ({ doc_id: k.slice(prefix.length), ...r }));
      return { rows: rows as unknown as T[], rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.startsWith('INSERT INTO app_documents')) {
      const key = `${params[0]}/${params[1]}`;
      const data = JSON.parse(String(params[2]));
      appDocs.set(key, { data, created_at: new Date(String(params[3])), updated_at: new Date(String(params[4])) });
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.startsWith('DELETE FROM app_documents')) {
      appDocs.delete(`${params[0]}/${params[1]}`);
      return { rows: [], rowCount: 1, command: 'DELETE', oid: 0, fields: [] };
    }
    throw new Error(`Unexpected SQL in mock executor: ${sql}`);
  };

  const executor: PgDocExecutor = {
    query: mockQuery,
    async transaction(fn) {
      return fn({ query: mockQuery });
    },
  };

  const db = createPgDocDb(executor);

  await db.collection('store_settings').doc('main').set({ stock500g: 10, stock1kg: 5 });
  await db.runTransaction(async (tx) => {
    const storeSnap = await tx.get(db.doc('store_settings/main'));
    assert.equal(storeSnap.exists, true);
    assert.equal(storeSnap.data()?.stock500g, 10);

    tx.set(db.doc('orders/DG-9001'), {
      orderNumber: 'DG-9001',
      phone: '01711111111',
      status: 'pending',
      totalBdt: 1550,
      createdAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.doc('store_settings/main'), { stock500g: 9 }, { merge: true });
  });

  const orderSnap = await db.collection('orders').doc('DG-9001').get();
  assert.equal(orderSnap.exists, true);
  assert.equal(orderSnap.data()?.totalBdt, 1550);

  const updatedStore = await db.doc('store_settings/main').get();
  assert.equal(updatedStore.data()?.stock500g, 9);
  assert.equal(updatedStore.data()?.stock1kg, 5);

  const countSnap = await db.collection('orders').where('status', '==', 'pending').count().get();
  assert.equal(countSnap.data().count, 1);

  // Subcollection path resolution via db.doc(...) must match .collection().doc().collection().doc()
  const nestedViaChain = db.collection('orders').doc('DG-9001').collection('notes').doc('note-1');
  const nestedViaPath = db.doc('orders/DG-9001/notes/note-1');
  assert.equal(nestedViaPath.collectionName, nestedViaChain.collectionName);
  assert.equal(nestedViaPath.id, nestedViaChain.id);
});

test('RBAC role permissions enforce strict boundaries for non-owner staff', () => {
  assert.equal(roleHasPermission('owner', 'staff.manage'), true);
  assert.equal(roleHasPermission('call_agent', 'staff.manage'), false);
  assert.equal(roleHasPermission('call_agent', 'orders.update'), true);
  assert.equal(roleHasPermission('call_agent', 'finance.view'), false);
  assert.equal(roleHasPermission('accountant', 'finance.view'), true);
  assert.equal(roleHasPermission('accountant', 'orders.update'), false);
});

test('optional ADMIN_ACCESS_CODE and ADMIN_SETUP_KEY enforce constant-time checks when configured', () => {
  const prevAccess = process.env.ADMIN_ACCESS_CODE;
  const prevSetup = process.env.ADMIN_SETUP_KEY;
  try {
    delete process.env.ADMIN_ACCESS_CODE;
    delete process.env.ADMIN_SETUP_KEY;
    assert.equal(isAdminAccessCodeRequired(), false);
    assert.equal(isAdminSetupKeyRequired(), false);
    assert.equal(verifyAdminAccessCode(''), true);
    assert.equal(verifyAdminSetupKey(''), true);

    process.env.ADMIN_ACCESS_CODE = 'DeshiSecret#2026';
    process.env.ADMIN_SETUP_KEY = 'BootstrapKey#99';
    assert.equal(isAdminAccessCodeRequired(), true);
    assert.equal(isAdminSetupKeyRequired(), true);
    assert.equal(verifyAdminAccessCode('wrong'), false);
    assert.equal(verifyAdminAccessCode(''), false);
    assert.equal(verifyAdminAccessCode('DeshiSecret#2026'), true);
    assert.equal(verifyAdminSetupKey('wrong'), false);
    assert.equal(verifyAdminSetupKey('BootstrapKey#99'), true);
  } finally {
    if (prevAccess === undefined) delete process.env.ADMIN_ACCESS_CODE;
    else process.env.ADMIN_ACCESS_CODE = prevAccess;
    if (prevSetup === undefined) delete process.env.ADMIN_SETUP_KEY;
    else process.env.ADMIN_SETUP_KEY = prevSetup;
  }
});

test('normalizePgConnectionString strips legacy sslmode=require to eliminate pg warning', () => {
  const raw = 'postgresql://user:pass@ep-test.aws.neon.tech/neondb?sslmode=require&channel_binding=require';
  const normalized = normalizePgConnectionString(raw);
  assert.equal(normalized.includes('sslmode='), false);
  assert.ok(normalized.includes('channel_binding=require'));
  assert.equal(
    normalizePgConnectionString('postgresql://postgres:pass@localhost:5432/deshigee'),
    'postgresql://postgres:pass@localhost:5432/deshigee'
  );
});
