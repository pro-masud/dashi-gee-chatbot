import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FieldValue } from 'firebase-admin/firestore';
import {
  adminWriteData,
  buildClientBatchWrite,
} from '../src/lib/server/adminRepository';

const now = (value: unknown) => value instanceof FieldValue && value.isEqual(FieldValue.serverTimestamp());
const serverTime = (...fields: string[]) =>
  fields.map((fieldPath) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' as const }));
const CLIENT_NOW = { __sentinel: 'clientServerTimestamp' };

test('admin_commit_new_document [unit]: a new order is saved with createdAt and updatedAt', () => {
  const { data, merge } = adminWriteData({
    currentDocument: { exists: false },
    update: { name: 'orders/DG-10001', fields: { orderNumber: { stringValue: 'DG-10001' } } },
    updateTransforms: serverTime('createdAt', 'updatedAt'),
  });
  assert.equal(merge, false);
  assert.equal(data.orderNumber, 'DG-10001');
  assert.ok(now(data.createdAt) && now(data.updatedAt));
});

test('admin_commit_masked_update [unit]: an update writes only masked fields plus the server time', () => {
  const { data, merge } = adminWriteData({
    update: {
      name: 'orders/DG-10001',
      fields: { status: { stringValue: 'cancelled' }, phone: { stringValue: '01700000000' } },
    },
    updateMask: { fieldPaths: ['status'] },
    updateTransforms: serverTime('updatedAt'),
  });
  assert.equal(merge, true);
  assert.deepEqual(Object.keys(data).sort(), ['status', 'updatedAt']);
  assert.ok(now(data.updatedAt));
});

test('admin_commit_unknown_transform [unit]: an unsupported transform fails loudly', () => {
  assert.throws(
    () =>
      adminWriteData({
        update: { name: 'orders/DG-10001', fields: {} },
        updateTransforms: [{ fieldPath: 'count', setToServerValue: 'SOMETHING_ELSE' as never }],
      }),
    /UNSUPPORTED_TRANSFORM/
  );
});

test('client_batch_chat_collections [unit]: REQUEST_TIME transforms are preserved for chatbot_rate_buckets, chatbot_cost_ledger, chatbot_logs, and order_drafts', () => {
  const rateCreate = buildClientBatchWrite(
    {
      currentDocument: { exists: false },
      update: {
        name: 'projects/p/databases/d/documents/chatbot_rate_buckets/abc123',
        fields: { count: { integerValue: '1' }, windowStartMs: { integerValue: '1700000000000' } },
      },
      updateTransforms: serverTime('updatedAt'),
    },
    CLIENT_NOW
  );
  assert.equal(rateCreate?.mode, 'set');
  assert.equal(rateCreate?.relPath, 'chatbot_rate_buckets/abc123');
  assert.equal(rateCreate?.data?.count, 1);
  assert.equal(rateCreate?.data?.updatedAt, CLIENT_NOW);

  const rateUpdate = buildClientBatchWrite(
    {
      currentDocument: { exists: true },
      update: {
        name: 'projects/p/databases/d/documents/chatbot_rate_buckets/abc123',
        fields: { count: { integerValue: '2' }, windowStartMs: { integerValue: '1700000000000' } },
      },
      updateTransforms: serverTime('updatedAt'),
    },
    CLIENT_NOW
  );
  assert.equal(rateUpdate?.mode, 'update');
  assert.equal(rateUpdate?.data?.updatedAt, CLIENT_NOW);

  const ledgerCreate = buildClientBatchWrite(
    {
      currentDocument: { exists: false },
      update: {
        name: 'projects/p/databases/d/documents/chatbot_cost_ledger/2026-12-01',
        fields: {
          dateKey: { stringValue: '2026-12-01' },
          totalUsd: { doubleValue: 0.001 },
          requestCount: { integerValue: '1' },
          promptTokens: { integerValue: '100' },
          outputTokens: { integerValue: '50' },
          capHit: { booleanValue: false },
        },
      },
      updateTransforms: serverTime('updatedAt'),
    },
    CLIENT_NOW
  );
  assert.equal(ledgerCreate?.mode, 'set');
  assert.equal(ledgerCreate?.data?.updatedAt, CLIENT_NOW);

  const chatLog = buildClientBatchWrite(
    {
      currentDocument: { exists: false },
      update: {
        name: 'projects/p/databases/d/documents/chatbot_logs/log_123',
        fields: { sessionId: { stringValue: 'sess_1234' }, resolved: { booleanValue: false } },
      },
      updateTransforms: serverTime('createdAt'),
    },
    CLIENT_NOW
  );
  assert.equal(chatLog?.mode, 'set');
  assert.equal(chatLog?.data?.createdAt, CLIENT_NOW);

  const draft = buildClientBatchWrite(
    {
      update: {
        name: 'projects/p/databases/d/documents/order_drafts/draft_123',
        fields: { draftId: { stringValue: 'draft_123' } },
      },
      updateTransforms: serverTime('updatedAt'),
    },
    CLIENT_NOW
  );
  assert.equal(draft?.mode, 'set');
  assert.equal(draft?.data?.updatedAt, CLIENT_NOW);
});

test('client_batch_chat_session_merge [unit]: chat_sessions masked upsert uses merge mode and sets lastTurnAt', () => {
  const plan = buildClientBatchWrite(
    {
      update: {
        name: 'projects/p/databases/d/documents/chat_sessions/ses_9999',
        fields: {
          sessionId: { stringValue: 'ses_9999' },
          language: { stringValue: 'bn' },
          aiPaused: { booleanValue: true },
        },
      },
      updateMask: { fieldPaths: ['sessionId', 'language'] },
      updateTransforms: serverTime('lastTurnAt'),
    },
    CLIENT_NOW
  );
  assert.equal(plan?.mode, 'merge');
  assert.deepEqual(Object.keys(plan?.data || {}).sort(), ['language', 'lastTurnAt', 'sessionId']);
  assert.equal(plan?.data?.lastTurnAt, CLIENT_NOW);
});

test('client_batch_order_sanitization [unit]: order updates keep createdAt untouched and strip trackingTokenHash', () => {
  const orderUpdate = buildClientBatchWrite(
    {
      currentDocument: { updateTime: '2026-12-01T10:00:00Z' },
      update: {
        name: 'projects/p/databases/d/documents/orders/DG-10001',
        fields: { status: { stringValue: 'cancelled' }, phone: { stringValue: '01700000000' } },
      },
      updateMask: { fieldPaths: ['status'] },
      updateTransforms: serverTime('updatedAt'),
    },
    CLIENT_NOW
  );
  assert.equal(orderUpdate?.mode, 'update');
  assert.deepEqual(Object.keys(orderUpdate?.data || {}).sort(), ['status', 'updatedAt']);
  assert.equal('createdAt' in (orderUpdate?.data || {}), false);

  const trackingCreate = buildClientBatchWrite(
    {
      currentDocument: { exists: false },
      update: {
        name: 'projects/p/databases/d/documents/order_tracking/DG-10001_01700000000',
        fields: {
          orderNumber: { stringValue: 'DG-10001' },
          trackingTokenHash: { stringValue: 'abcdef123456' },
        },
      },
      updateTransforms: serverTime('updatedAt'),
    },
    CLIENT_NOW
  );
  assert.equal(trackingCreate?.capturedTrackingTokenHash, 'abcdef123456');
  assert.equal('trackingTokenHash' in (trackingCreate?.data || {}), false);
  assert.equal(trackingCreate?.data?.updatedAt, CLIENT_NOW);
});
