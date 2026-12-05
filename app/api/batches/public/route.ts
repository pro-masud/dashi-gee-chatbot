import { NextResponse } from 'next/server';
import { isDatabaseConfigured } from '../../../../src/lib/db/postgres';
import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import { DEFAULT_ACTIVE_BATCH, type BatchRecord } from '../../../../src/lib/storeTypes';

export const dynamic = 'force-dynamic';

/**
 * GET /api/batches/public?code=... — public batch authenticity lookup from PostgreSQL.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = String(url.searchParams.get('code') || '').trim().toUpperCase();

  if (code && !/^[A-Z0-9_-]{2,128}$/.test(code)) {
    return NextResponse.json({ ok: true, batch: null }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (!isDatabaseConfigured()) {
    const batch =
      !code || code === DEFAULT_ACTIVE_BATCH.batchCode ? DEFAULT_ACTIVE_BATCH : null;
    return NextResponse.json(
      { ok: true, batch, batches: [DEFAULT_ACTIVE_BATCH] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const data = await runAdminDbTask(async (db) => {
      if (code) {
        const snap = await db.collection('batches').doc(code).get();
        if (snap.exists) {
          return { batch: snap.data() as BatchRecord };
        }
        return { batch: code === DEFAULT_ACTIVE_BATCH.batchCode ? DEFAULT_ACTIVE_BATCH : null };
      }
      const snap = await db.collection('batches').limit(100).get();
      return {
        batches: snap.docs.map((d) => d.data() as BatchRecord),
      };
    }, 4000);

    return NextResponse.json({ ok: true, ...data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    const batch = !code || code === DEFAULT_ACTIVE_BATCH.batchCode ? DEFAULT_ACTIVE_BATCH : null;
    return NextResponse.json(
      { ok: true, batch, batches: [DEFAULT_ACTIVE_BATCH] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
