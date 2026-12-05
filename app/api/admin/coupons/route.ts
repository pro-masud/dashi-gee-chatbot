import { validateCouponInput } from '../../../../src/lib/coupons/coupons';
import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import { handleAdminError, jsonError, jsonOk, requireAdmin } from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';
import { FieldValue } from '../../../../src/lib/db/pgDocDb';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/coupons — list all coupons (owner / catalog.manage).
 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request, { permission: 'catalog.manage' });
  if ('response' in auth) return auth.response;
  try {
    const coupons = await runAdminDbTask(async (db) => {
      const snap = await db.collection('coupons').limit(200).get();
      return snap.docs.map((d) => ({ code: d.id, ...(d.data() || {}) }));
    }, 4000);
    return jsonOk({ coupons });
  } catch (err) {
    return handleAdminError(err);
  }
}

/**
 * PUT /api/admin/coupons — create or update one coupon (owner only).
 * usedCount is never touched here (only the order engine increments it, atomically).
 */
export async function PUT(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'catalog.manage' });
  if ('response' in auth) return auth.response;

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);
  const parsed = validateCouponInput(parsedBody.body);
  if (!parsed.ok) return jsonError(parsed.error, 400);
  const c = parsed.value;

  try {
    const nowIso = new Date().toISOString();
    await runAdminDbTask(async (db) => {
      const ref = db.collection('coupons').doc(c.code);
      await db.runTransaction(async (tx) => {
        const before = await tx.get(ref);
        tx.set(
          ref,
          {
            code: c.code,
            discountPct: c.discountPct,
            minSubtotalBdt: c.minSubtotalBdt,
            active: c.active,
            expiresAt: c.expiresAt,
            startsAt: c.startsAt,
            maxUses: c.maxUses,
            stackableWithAdvance: c.stackableWithAdvance,
            maxDiscountBdt: c.maxDiscountBdt,
            freeDelivery: c.freeDelivery,
            descriptionEn: c.descriptionEn,
            ...(before.exists ? {} : { usedCount: 0 }),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        tx.set(db.collection('activity_logs').doc(), {
          action: before.exists ? 'coupon.update' : 'coupon.create',
          resource: `coupons/${c.code}`,
          actorEmail: auth.actor.email,
          actorUid: auth.actor.uid,
          before: before.exists ? before.data() : null,
          after: c,
          atIso: nowIso,
        });
      });
    }, 3500);
    return jsonOk({ coupon: c });
  } catch (err) {
    return handleAdminError(err);
  }
}
