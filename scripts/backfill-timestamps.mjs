// Fills in createdAt / updatedAt on documents the server saved without them.
//
//   node scripts/backfill-timestamps.mjs           report only, writes nothing
//   node scripts/backfill-timestamps.mjs --apply   write the missing fields
//
// Needs Application Default Credentials for the Firebase project. Values come from the time
// Firestore itself recorded for each document, and an existing field is never overwritten.

import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const config = JSON.parse(readFileSync(new URL('../firebase-applet-config.json', import.meta.url), 'utf8'));
const apply = process.argv.includes('--apply');

// collection -> fields the server is meant to set on it
const COLLECTIONS = {
  orders: ['createdAt', 'updatedAt'],
  order_tracking: ['updatedAt'],
  order_audit_logs: ['createdAt'],
  reviews: ['createdAt'],
  chatbot_logs: ['createdAt'],
  chatbot_feedback: ['createdAt'],
  chatbot_support_requests: ['createdAt', 'updatedAt'],
  support_agent_replies: ['createdAt'],
  refill_reminders: ['createdAt', 'updatedAt'],
  marketing_consents: ['createdAt', 'updatedAt'],
  payment_gateway_events: ['createdAt'],
};

const db = getFirestore(initializeApp({ projectId: config.projectId }), config.firestoreDatabaseId);
let total = 0;

for (const [name, fields] of Object.entries(COLLECTIONS)) {
  const snap = await db.collection(name).get();
  const fixes = [];
  for (const doc of snap.docs) {
    const data = doc.data();
    const patch = {};
    for (const field of fields) {
      if (data[field] === undefined) patch[field] = field === 'createdAt' ? doc.createTime : doc.updateTime;
    }
    if (Object.keys(patch).length > 0) fixes.push([doc.ref, patch]);
  }
  total += fixes.length;
  console.log(`${name}: ${fixes.length} of ${snap.docs.length} need timestamps`);

  if (apply) {
    for (let i = 0; i < fixes.length; i += 400) {
      const batch = db.batch();
      for (const [ref, patch] of fixes.slice(i, i + 400)) batch.update(ref, patch);
      await batch.commit();
    }
  }
}

console.log(
  apply
    ? `Done: ${total} documents updated.`
    : `Report only: ${total} documents would be updated. Run again with --apply to write.`
);
