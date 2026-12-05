import { FieldValue } from '../../../../src/lib/db/pgDocDb';
import { clearServerStoreSettingsCache } from '../../../../src/lib/chatbot/firestoreRest';
import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import { mergeSettingsForSave } from '../../../../src/lib/inventory/staleSave';
import { resolveFreeZones } from '../../../../src/lib/orders/deliveryFees';
import {
  handleAdminError,
  jsonError,
  jsonOk,
  requireAdmin,
} from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';
import { DEFAULT_STORE_SETTINGS, type StoreSettingsDoc } from '../../../../src/lib/storeTypes';

export const dynamic = 'force-dynamic';

const ALLOWED_SETTINGS_KEYS = new Set([
  'productNameEn',
  'productNameBn',
  'taglineEn',
  'taglineBn',
  'originLocation',
  'price500g',
  'price1kg',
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

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if ('response' in auth) return auth.response;
  try {
    const settings = await runAdminDbTask(async (db) => {
      const snap = await db.collection('store_settings').doc('main').get();
      if (!snap.exists) return DEFAULT_STORE_SETTINGS;
      return { ...DEFAULT_STORE_SETTINGS, ...(snap.data() as Partial<StoreSettingsDoc>) };
    });
    return jsonOk({ settings });
  } catch (err) {
    return handleAdminError(err);
  }
}

export async function PUT(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'catalog.manage' });
  if ('response' in auth) return auth.response;

  const parsed = await readJsonObjectBody(request);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status, parsed.code);

  const entered = parsed.body.settings as Record<string, unknown> | undefined;
  const opened = parsed.body.openedWith as Record<string, unknown> | undefined;
  if (!entered || typeof entered !== 'object' || !opened || typeof opened !== 'object') {
    return jsonError('Missing settings payload.', 400);
  }

  try {
    const outcome = await runAdminDbTask(async (db) => {
      const ref = db.collection('store_settings').doc('main');
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const live = snap.exists ? (snap.data() as Record<string, unknown>) : null;
        const merged = mergeSettingsForSave(ALLOWED_SETTINGS_KEYS, entered, opened, live);
        if (!merged.ok) {
          const latest: Record<string, unknown> = { ...DEFAULT_STORE_SETTINGS, ...opened };
          for (const key of ALLOWED_SETTINGS_KEYS) {
            if (live?.[key] !== undefined) latest[key] = live[key];
          }
          return { conflict: true as const, conflicts: merged.conflicts, latest };
        }

        const freeZones = resolveFreeZones({
          entered: entered as unknown as StoreSettingsDoc,
          opened: opened as unknown as StoreSettingsDoc,
          live,
          saved: merged.values,
        });

        const nextDoc: StoreSettingsDoc = {
          ...DEFAULT_STORE_SETTINGS,
          ...(entered as Partial<StoreSettingsDoc>),
          ...(merged.values as Partial<StoreSettingsDoc>),
          ownerConfirmedFields: freeZones,
        };

        tx.set(ref, {
          ...nextDoc,
          updatedAt: FieldValue.serverTimestamp(),
        });

        tx.set(db.collection('activity_logs').doc(), {
          action: 'store_settings.update',
          resource: 'store_settings/main',
          actorEmail: auth.actor.email,
          actorUid: auth.actor.uid,
          before: null,
          after: {
            price500g: nextDoc.price500g,
            price1kg: nextDoc.price1kg,
            stock500g: nextDoc.stock500g,
            stock1kg: nextDoc.stock1kg,
          },
          atIso: new Date().toISOString(),
        });

        return { conflict: false as const, saved: nextDoc };
      });
    }, 5000);

    if (outcome.conflict) {
      return jsonError('Stock changed while the settings form was open.', 409, 'stock_conflict');
    }
    clearServerStoreSettingsCache();
    return jsonOk({ settings: outcome.saved });
  } catch (err) {
    return handleAdminError(err);
  }
}
