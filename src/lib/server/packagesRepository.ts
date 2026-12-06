import { FieldValue, type PgDocDb } from '../db/pgDocDb';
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

function wrap<T>(fn: (db: PgDocDb) => Promise<T>): Promise<T> {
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

const PACKAGES_CACHE_TTL_MS = 60_000;
const PACKAGES_CACHE_STALE_MS = 10 * 60_000;

interface PackagesCacheState {
  packages: { value: PackagesState; freshUntil: number; staleUntil: number } | null;
  enabledSlots: { value: Record<PackageSlot, boolean>; freshUntil: number; staleUntil: number } | null;
  slotsRefreshInFlight: Promise<Record<PackageSlot, boolean>> | null;
}

const globalPackagesCache = globalThis as unknown as {
  __deshiGeePackagesCache?: PackagesCacheState;
};

function getPackagesCacheState(): PackagesCacheState {
  if (!globalPackagesCache.__deshiGeePackagesCache) {
    globalPackagesCache.__deshiGeePackagesCache = {
      packages: null,
      enabledSlots: null,
      slotsRefreshInFlight: null,
    };
  }
  return globalPackagesCache.__deshiGeePackagesCache;
}

/** Public subset without secrets; safe defaults when the database is unreachable. */
export async function readPackagesBestEffort(): Promise<PackagesState | null> {
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return null;
  const cache = getPackagesCacheState();
  const now = Date.now();
  if (cache.packages && now < cache.packages.freshUntil) {
    return cache.packages.value;
  }
  try {
    const state = await withAdminSdkTimeout(readPackages(), 1500);
    markAdminSdkAvailability(true);
    const ts = Date.now();
    cache.packages = {
      value: state,
      freshUntil: ts + PACKAGES_CACHE_TTL_MS,
      staleUntil: ts + PACKAGES_CACHE_STALE_MS,
    };
    cache.enabledSlots = {
      value: {
        '500g': state['500g'].enabled,
        '1kg': state['1kg'].enabled,
      },
      freshUntil: ts + PACKAGES_CACHE_TTL_MS,
      staleUntil: ts + PACKAGES_CACHE_STALE_MS,
    };
    return state;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return cache.packages && now < cache.packages.staleUntil ? cache.packages.value : null;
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
      const cache = getPackagesCacheState();
      const now = Date.now();
      cache.packages = {
        value: written,
        freshUntil: now + PACKAGES_CACHE_TTL_MS,
        staleUntil: now + PACKAGES_CACHE_STALE_MS,
      };
      cache.enabledSlots = {
        value: {
          '500g': written['500g'].enabled,
          '1kg': written['1kg'].enabled,
        },
        freshUntil: now + PACKAGES_CACHE_TTL_MS,
        staleUntil: now + PACKAGES_CACHE_STALE_MS,
      };
      clearServerStoreSettingsCache();
      return written;
    });
  });
}

async function refreshEnabledSlotsBestEffort(): Promise<Record<PackageSlot, boolean>> {
  const all: Record<PackageSlot, boolean> = { '500g': true, '1kg': true };
  const cache = getPackagesCacheState();
  if (cache.slotsRefreshInFlight) return cache.slotsRefreshInFlight;
  cache.slotsRefreshInFlight = (async () => {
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
      const ts = Date.now();
      cache.enabledSlots = {
        value: { ...all },
        freshUntil: ts + PACKAGES_CACHE_TTL_MS,
        staleUntil: ts + PACKAGES_CACHE_STALE_MS,
      };
      return { ...all };
    } catch (err) {
      if (isAdminSdkCredentialOrIamError(err)) {
        markAdminSdkAvailability(false);
      }
      return cache.enabledSlots ? { ...cache.enabledSlots.value } : all;
    } finally {
      cache.slotsRefreshInFlight = null;
    }
  })();
  return cache.slotsRefreshInFlight;
}

/**
 * Which package slots can currently be ordered. Defaults to all enabled if the data cannot be read.
 * Queries ONLY the `packages` collection when cold (reusing `readPackagesBestEffort` cache if warm)
 * so order placement never re-reads `store_settings` or `finance_settings`.
 */
export async function getEnabledSlotsBestEffort(): Promise<Record<PackageSlot, boolean>> {
  const all: Record<PackageSlot, boolean> = { '500g': true, '1kg': true };
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return all;
  const cache = getPackagesCacheState();
  const now = Date.now();
  if (cache.enabledSlots && now < cache.enabledSlots.freshUntil) {
    return { ...cache.enabledSlots.value };
  }
  if (cache.packages && now < cache.packages.freshUntil) {
    const fromPkgs: Record<PackageSlot, boolean> = {
      '500g': cache.packages.value['500g'].enabled,
      '1kg': cache.packages.value['1kg'].enabled,
    };
    cache.enabledSlots = {
      value: fromPkgs,
      freshUntil: cache.packages.freshUntil,
      staleUntil: cache.packages.staleUntil,
    };
    return { ...fromPkgs };
  }
  if (cache.enabledSlots && now < cache.enabledSlots.staleUntil) {
    void refreshEnabledSlotsBestEffort();
    return { ...cache.enabledSlots.value };
  }
  return refreshEnabledSlotsBestEffort();
}
