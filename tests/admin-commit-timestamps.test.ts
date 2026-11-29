import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FieldValue } from 'firebase-admin/firestore';
import { adminWriteData } from '../src/lib/server/adminRepository';

const now = (value: unknown) => value instanceof FieldValue && value.isEqual(FieldValue.serverTimestamp());
const serverTime = (...fields: string[]) =>
  fields.map((fieldPath) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' as const }));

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
