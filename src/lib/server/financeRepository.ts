import { Timestamp, type PgDocDb } from '../db/pgDocDb';
import {
  ensureAdminSdkAdcReady,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  runAdminDbTask,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  DEFAULT_FINANCE_SETTINGS,
  type ExpenseRecord,
  type ExpenseType,
  type FinanceSettings,
  type ProfitOrderInput,
} from '../finance/profit';
import { readAllDocs } from './readPages';
import { isTestProcessRuntime } from './runtimeGuards';

/** Safety ceilings of one report; reaching one is reported to the admin, never hidden. */
export const EXPENSE_MAX = 10_000;
export const PROFIT_ORDER_MAX = 20_000;

/**
 * Server-only persistence for finance data (Admin SDK). These collections are not reachable from
 * browsers: firestore.rules denies everything outside explicitly allowed paths.
 */

function wrap<T>(fn: (db: PgDocDb) => Promise<T>): Promise<T> {
  return runAdminDbTask(fn);
}

const DHAKA_OFFSET = '+06:00';

export function dhakaRangeToDates(from: string, to: string): { start: Date; endExclusive: Date } {
  const start = new Date(`${from}T00:00:00${DHAKA_OFFSET}`);
  const endExclusive = new Date(new Date(`${to}T00:00:00${DHAKA_OFFSET}`).getTime() + 24 * 3600 * 1000);
  return { start, endExclusive };
}

export async function getFinanceSettings(): Promise<FinanceSettings> {
  return wrap(async (db) => {
    const snap = await db.collection('finance_settings').doc('main').get();
    if (!snap.exists) return { ...DEFAULT_FINANCE_SETTINGS };
    const d = snap.data() || {};
    return {
      cogs500g: Number(d.cogs500g) || 0,
      cogs1kg: Number(d.cogs1kg) || 0,
    };
  });
}

export async function saveFinanceSettings(
  next: FinanceSettings,
  actor: { email: string; uid: string }
): Promise<FinanceSettings> {
  return wrap(async (db) => {
    const ref = db.collection('finance_settings').doc('main');
    await db.runTransaction(async (tx) => {
      const beforeSnap = await tx.get(ref);
      const d = beforeSnap.data() || {};
      const before: FinanceSettings = beforeSnap.exists
        ? {
            cogs500g: Number(d.cogs500g) || 0,
            cogs1kg: Number(d.cogs1kg) || 0,
          }
        : { ...DEFAULT_FINANCE_SETTINGS };
      tx.set(ref, { ...next, updatedAtIso: new Date().toISOString(), updatedBy: actor.email });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'finance_settings.update',
        resource: 'finance_settings/main',
        actorEmail: actor.email,
        actorUid: actor.uid,
        before,
        after: next,
        atIso: new Date().toISOString(),
      });
    });
    const ts = Date.now();
    getFinanceCacheState().entry = {
      value: next,
      freshUntil: ts + FINANCE_CACHE_TTL_MS,
      staleUntil: ts + FINANCE_CACHE_STALE_MS,
    };
    return next;
  });
}

export async function listExpenses(
  from: string,
  to: string,
  max = EXPENSE_MAX
): Promise<{ expenses: ExpenseRecord[]; truncated: boolean }> {
  return wrap(async (db) => {
    const query = db
      .collection('expenses')
      .where('date', '>=', from)
      .where('date', '<=', to)
      .orderBy('date', 'desc');
    const { docs, truncated } = await readAllDocs(query, max);
    const expenses: ExpenseRecord[] = docs.map((doc) => {
      const d = doc.data();
      return {
        id: doc.id,
        date: String(d.date || ''),
        type: String(d.type || 'other') as ExpenseType,
        amountBdt: Number(d.amountBdt) || 0,
        description: String(d.description || ''),
        createdByEmail: String(d.createdByEmail || ''),
        createdAtIso: String(d.createdAtIso || ''),
      };
    });
    return { expenses, truncated };
  });
}

export async function createExpense(
  input: { date: string; type: ExpenseType; amountBdt: number; description: string },
  actor: { email: string; uid: string }
): Promise<ExpenseRecord> {
  return wrap(async (db) => {
    const ref = db.collection('expenses').doc();
    const record: ExpenseRecord = {
      id: ref.id,
      ...input,
      createdByEmail: actor.email,
      createdAtIso: new Date().toISOString(),
    };
    await db.runTransaction(async (tx) => {
      tx.set(ref, record);
      tx.set(db.collection('activity_logs').doc(), {
        action: 'expense.create',
        resource: `expenses/${ref.id}`,
        actorEmail: actor.email,
        actorUid: actor.uid,
        before: null,
        after: record,
        atIso: record.createdAtIso,
      });
    });
    return record;
  });
}

export async function deleteExpense(
  id: string,
  actor: { email: string; uid: string }
): Promise<boolean> {
  return wrap(async (db) => {
    const ref = db.collection('expenses').doc(id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      tx.delete(ref);
      tx.set(db.collection('activity_logs').doc(), {
        action: 'expense.delete',
        resource: `expenses/${id}`,
        actorEmail: actor.email,
        actorUid: actor.uid,
        before: snap.data(),
        after: null,
        atIso: new Date().toISOString(),
      });
      return true;
    });
  });
}

export async function listOrdersForProfit(
  from: string,
  to: string,
  max = PROFIT_ORDER_MAX
): Promise<{ orders: ProfitOrderInput[]; truncated: boolean }> {
  return wrap(async (db) => {
    const { start, endExclusive } = dhakaRangeToDates(from, to);
    // Only the fields the profit maths needs: payment screenshots are large.
    const query = db
      .collection('orders')
      .where('createdAt', '>=', Timestamp.fromDate(start))
      .where('createdAt', '<', Timestamp.fromDate(endExclusive))
      .orderBy('createdAt', 'asc')
      .select('orderNumber', 'status', 'totalBdt', 'cogsBdt', 'createdAt');
    const { docs, truncated } = await readAllDocs(query, max);
    const orders: ProfitOrderInput[] = docs.map((doc) => {
      const d = doc.data();
      const created = d.createdAt && typeof d.createdAt.toDate === 'function' ? d.createdAt.toDate() : null;
      return {
        orderNumber: String(d.orderNumber || doc.id),
        status: String(d.status || ''),
        totalBdt: Number(d.totalBdt) || 0,
        cogsBdt: typeof d.cogsBdt === 'number' ? d.cogsBdt : undefined,
        createdAtIso: created ? created.toISOString() : '',
      };
    });
    return { orders, truncated };
  });
}

const FINANCE_CACHE_TTL_MS = 60_000;
const FINANCE_CACHE_STALE_MS = 10 * 60_000;

interface FinanceCacheState {
  entry: { value: FinanceSettings; freshUntil: number; staleUntil: number } | null;
  refreshInFlight: Promise<FinanceSettings> | null;
}

const globalFinanceCache = globalThis as unknown as {
  __deshiGeeFinanceCache?: FinanceCacheState;
};

function getFinanceCacheState(): FinanceCacheState {
  if (!globalFinanceCache.__deshiGeeFinanceCache) {
    globalFinanceCache.__deshiGeeFinanceCache = { entry: null, refreshInFlight: null };
  }
  return globalFinanceCache.__deshiGeeFinanceCache;
}

async function refreshFinanceSettingsBestEffort(): Promise<FinanceSettings> {
  const cache = getFinanceCacheState();
  if (cache.refreshInFlight) return cache.refreshInFlight;
  cache.refreshInFlight = (async () => {
    try {
      const value = await withAdminSdkTimeout(getFinanceSettings(), 1200);
      markAdminSdkAvailability(true);
      const ts = Date.now();
      cache.entry = {
        value,
        freshUntil: ts + FINANCE_CACHE_TTL_MS,
        staleUntil: ts + FINANCE_CACHE_STALE_MS,
      };
      return { ...value };
    } catch (err) {
      if (isAdminSdkCredentialOrIamError(err)) {
        markAdminSdkAvailability(false);
      }
      return cache.entry ? { ...cache.entry.value } : { ...DEFAULT_FINANCE_SETTINGS };
    } finally {
      cache.refreshInFlight = null;
    }
  })();
  return cache.refreshInFlight;
}

/**
 * Best-effort cost settings for the order path. Never blocks or fails an order:
 * returns defaults in test runtimes or when the settings cannot be read.
 */
export async function getFinanceSettingsBestEffort(): Promise<FinanceSettings> {
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) {
    return { ...DEFAULT_FINANCE_SETTINGS };
  }
  const cache = getFinanceCacheState();
  const now = Date.now();
  if (cache.entry && now < cache.entry.freshUntil) {
    return { ...cache.entry.value };
  }
  if (cache.entry && now < cache.entry.staleUntil) {
    void refreshFinanceSettingsBestEffort();
    return { ...cache.entry.value };
  }
  return refreshFinanceSettingsBestEffort();
}
