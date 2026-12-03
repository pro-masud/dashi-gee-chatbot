import { FieldValue } from 'firebase-admin/firestore';
import { clearServerStoreSettingsCache } from '../chatbot/firestoreRest';
import {
  ensureAdminSdkAdcReady,
  getAdminDb,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  runAdminDbTask,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  PACKAGE_SLOTS,
  defaultPackagesState,
  sellingPrice,
  type PackageSlot,
  type PackagesState,
} from '../packages/packages';
import { resolveStockWrite } from '../inventory/staleSave';
import { isTestProcessRuntime } from './runtimeGuards';

type Actor = { email: string; uid: string };

export class StockConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StockConflictError';
  }
}

function wrap<T>(fn: (db: FirebaseFirestore.Firestore) => Promise<T>): Promise<T> {
  return runAdminDbTask(fn);
}

const priceKey = (s: PackageSlot) => `price${s}` as const;
const stockKey = (s: PackageSlot) => `stock${s}` as const;
const cogsKey = (s: PackageSlot) => `cogs${s}` as const;

/**
 * Merge the three sources into one editable view:
 *  - store_settings/main   → selling price + stock (what the order engine reads)
 *  - packages/{slot}       → regular price, badge, enabled, default, description
 *  - finance_settings/main → cost of goods
 */
export async function readPackages(): Promise<PackagesState> {
  return wrap(async (db) => {
    const [store, fin, pkgs] = await Promise.all([
      db.collection('store_settings').doc('main').get(),
      db.collection('finance_settings').doc('main').get(),
      db.collection('packages').get(),
    ]);
    const s = store.exists ? store.data() || {} : {};
    const f = fin.exists ? fin.data() || {} : {};
    const meta = new Map(pkgs.docs.map((d) => [d.id, d.data()]));
    const anyDefault = pkgs.docs.some((d) => d.data().isDefault === true);
    const out = defaultPackagesState();
    for (const slot of PACKAGE_SLOTS) {
      const m = (meta.get(slot) || {}) as Record<string, unknown>;
      const selling = Number(s[priceKey(slot)]) || 0;
      const regular = Number(m.regularPrice) || selling;
      out[slot] = {
        slot,
        regularPrice: regular,
        offerPrice: regular > selling && selling > 0 ? selling : 0,
        cogs: Number(f[cogsKey(slot)]) || 0,
        stock: Number(s[stockKey(slot)]) || 0,
        badge: ((m.badge as string) || '') as PackagesState[PackageSlot]['badge'],
        enabled: m.enabled !== false,
        isDefault: m.isDefault === true || (!anyDefault && slot === '500g'),
        description: String(m.description || ''),
      };
    }
    return out;
  });
}

const PACKAGES_CACHE_TTL_MS = 30_000;
let cachedBestEffortPackages: { value: PackagesState; expiresAt: number } | null = null;
let cachedBestEffortEnabledSlots: { value: Record<PackageSlot, boolean>; expiresAt: number } | null = null;

/** Public subset without secrets; safe defaults when the database is unreachable. */
export async function readPackagesBestEffort(): Promise<PackagesState | null> {
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return null;
  if (cachedBestEffortPackages && Date.now() < cachedBestEffortPackages.expiresAt) {
    return cachedBestEffortPackages.value;
  }
  try {
    const state = await withAdminSdkTimeout(readPackages(), 1200);
    markAdminSdkAvailability(true);
    const now = Date.now();
    cachedBestEffortPackages = { value: state, expiresAt: now + PACKAGES_CACHE_TTL_MS };
    cachedBestEffortEnabledSlots = {
      value: {
        '500g': state['500g'].enabled,
        '1kg': state['1kg'].enabled,
      },
      expiresAt: now + PACKAGES_CACHE_TTL_MS,
    };
    return state;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return null;
  }
}

/** `openedStock` is the stock each size showed when the admin loaded the form. */
export async function savePackages(
  next: PackagesState,
  openedStock: Record<PackageSlot, number>,
  actor: Actor
): Promise<PackagesState> {
  return wrap(async (db) => {
    const nowIso = new Date().toISOString();

    return db.runTransaction(async (tx) => {
      const storeRef = db.collection('store_settings').doc('main');
      const finRef = db.collection('finance_settings').doc('main');
      const pkgsRef = db.collection('packages');
      const [storeSnap, finSnap, pkgSnaps] = await Promise.all([
        tx.get(storeRef),
        tx.get(finRef),
        tx.get(pkgsRef),
      ]);
      const sBefore = storeSnap.exists ? storeSnap.data() || {} : {};
      const fBefore = finSnap.exists ? finSnap.data() || {} : {};
      const metaBefore = new Map(pkgSnaps.docs.map((d) => [d.id, d.data()]));
      const anyDefaultBefore = pkgSnaps.docs.some((d) => d.data().isDefault === true);
      const before = defaultPackagesState();
      for (const slot of PACKAGE_SLOTS) {
        const m = (metaBefore.get(slot) || {}) as Record<string, unknown>;
        const selling = Number(sBefore[priceKey(slot)]) || 0;
        const regular = Number(m.regularPrice) || selling;
        before[slot] = {
          slot,
          regularPrice: regular,
          offerPrice: regular > selling && selling > 0 ? selling : 0,
          cogs: Number(fBefore[cogsKey(slot)]) || 0,
          stock: Number(sBefore[stockKey(slot)]) || 0,
          badge: ((m.badge as string) || '') as PackagesState[PackageSlot]['badge'],
          enabled: m.enabled !== false,
          isDefault: m.isDefault === true || (!anyDefaultBefore && slot === '500g'),
          description: String(m.description || ''),
        };
      }
      const confirmed = { ...((storeSnap.data()?.ownerConfirmedFields as Record<string, boolean>) || {}) };

      const storeUpdate: Record<string, unknown> = {};
      const finUpdate: Record<string, unknown> = { updatedAtIso: nowIso, updatedBy: actor.email };
      const written = { ...next };
      for (const slot of PACKAGE_SLOTS) {
        const entered = next[slot];
        const liveStock = Number(storeSnap.data()?.[stockKey(slot)]) || 0;
        const stockWrite = resolveStockWrite(openedStock[slot], entered.stock, liveStock);
        if (!stockWrite.ok) {
          throw new StockConflictError(
            `Nothing was saved: ${slot} stock changed from ${openedStock[slot]} to ${stockWrite.live} while this page was open. Check the latest numbers and save again.`
          );
        }
        const p = { ...entered, stock: stockWrite.stock };
        written[slot] = p;
        storeUpdate[priceKey(slot)] = sellingPrice(p);
        storeUpdate[stockKey(slot)] = p.stock;
        confirmed[priceKey(slot)] = true;
        confirmed[stockKey(slot)] = true;
        finUpdate[cogsKey(slot)] = p.cogs;
        tx.set(db.collection('packages').doc(slot), {
          slot,
          regularPrice: p.regularPrice,
          badge: p.badge,
          enabled: p.enabled,
          isDefault: p.isDefault,
          description: p.description,
          updatedAtIso: nowIso,
        });
      }
      storeUpdate.ownerConfirmedFields = confirmed;
      storeUpdate.updatedAt = FieldValue.serverTimestamp();

      if (storeSnap.exists) tx.update(storeRef, storeUpdate);
      else tx.set(storeRef, storeUpdate, { merge: true });
      tx.set(finRef, finUpdate, { merge: true });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'packages.update',
        resource: 'packages',
        actorEmail: actor.email,
        actorUid: actor.uid,
        before,
        after: written,
        atIso: nowIso,
      });
      return written;
    }).then((written) => {
      const now = Date.now();
      cachedBestEffortPackages = { value: written, expiresAt: now + PACKAGES_CACHE_TTL_MS };
      cachedBestEffortEnabledSlots = {
        value: {
          '500g': written['500g'].enabled,
          '1kg': written['1kg'].enabled,
        },
        expiresAt: now + PACKAGES_CACHE_TTL_MS,
      };
      clearServerStoreSettingsCache();
      return written;
    });
  });
}

/**
 * Which package slots can currently be ordered. Defaults to all enabled if the data cannot be read.
 * Queries ONLY the `packages` collection when cold (reusing `readPackagesBestEffort` cache if warm)
 * so order placement never re-reads `store_settings` or `finance_settings`.
 */
export async function getEnabledSlotsBestEffort(): Promise<Record<PackageSlot, boolean>> {
  const all: Record<PackageSlot, boolean> = { '500g': true, '1kg': true };
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return all;
  const now = Date.now();
  if (cachedBestEffortEnabledSlots && now < cachedBestEffortEnabledSlots.expiresAt) {
    return { ...cachedBestEffortEnabledSlots.value };
  }
  if (cachedBestEffortPackages && now < cachedBestEffortPackages.expiresAt) {
    const fromPkgs: Record<PackageSlot, boolean> = {
      '500g': cachedBestEffortPackages.value['500g'].enabled,
      '1kg': cachedBestEffortPackages.value['1kg'].enabled,
    };
    cachedBestEffortEnabledSlots = { value: fromPkgs, expiresAt: cachedBestEffortPackages.expiresAt };
    return { ...fromPkgs };
  }
  try {
    const snap = await withAdminSdkTimeout(getAdminDb().collection('packages').get(), 1200);
    markAdminSdkAvailability(true);
    const meta = new Map(snap.docs.map((d) => [d.id, d.data()]));
    for (const slot of PACKAGE_SLOTS) {
      const m = meta.get(slot);
      if (m && m.enabled === false) {
        all[slot] = false;
      }
    }
    cachedBestEffortEnabledSlots = { value: { ...all }, expiresAt: Date.now() + PACKAGES_CACHE_TTL_MS };
    return all;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return all;
  }
}
