import type { PgDocDb } from '../db/pgDocDb';
import {
  ensureAdminSdkAdcReady,
  getAdminDb,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  runAdminDbTask,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  EMPTY_TRACKING,
  type MarketingLogRow,
  type TrackingSettings,
} from '../marketing/marketing';
import { decryptSecret, encryptSecret, isSecretsKeyConfigured, maskSecret } from './secrets';
import { isTestProcessRuntime } from './runtimeGuards';
import { clearStorefrontBootstrapCache } from './storefrontBootstrap';

type Actor = { email: string; uid: string };

function wrap<T>(fn: (db: PgDocDb) => Promise<T>): Promise<T> {
  return runAdminDbTask(fn);
}

export interface TrackingState {
  settings: TrackingSettings;
  hasToken: boolean;
  tokenHint: string;
  encryptionConfigured: boolean;
}

function docToTrackingState(d: Record<string, unknown>): TrackingState {
  return {
    settings: {
      ...EMPTY_TRACKING,
      pixelId: String(d.pixelId || ''),
      ga4Id: String(d.ga4Id || ''),
      gtmId: String(d.gtmId || ''),
      googleAdsId: String(d.googleAdsId || ''),
      capiEnabled: d.capiEnabled === true,
      testEventCode: String(d.testEventCode || ''),
    },
    hasToken: typeof d.capiTokenEnc === 'string' && d.capiTokenEnc.length > 0,
    tokenHint: String(d.capiTokenHint || ''),
    encryptionConfigured: isSecretsKeyConfigured(),
  };
}

export async function readTrackingState(): Promise<TrackingState> {
  return wrap(async (db) => {
    const snap = await db.collection('integrations').doc('marketing').get();
    return docToTrackingState((snap.data() || {}) as Record<string, unknown>);
  });
}

const TRACKING_CACHE_TTL_MS = 30_000;
let cachedPublicTracking: { value: TrackingSettings; expiresAt: number } | null = null;

/** Public ids for the storefront. Empty (no tracking) when unreachable or not configured. */
export async function readPublicTrackingBestEffort(): Promise<TrackingSettings | null> {
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return null;
  if (cachedPublicTracking && Date.now() < cachedPublicTracking.expiresAt) {
    return cachedPublicTracking.value;
  }
  try {
    const state = await withAdminSdkTimeout(readTrackingState(), 1200);
    markAdminSdkAvailability(true);
    cachedPublicTracking = { value: state.settings, expiresAt: Date.now() + TRACKING_CACHE_TTL_MS };
    return state.settings;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return null;
  }
}

export async function saveTrackingState(
  settings: TrackingSettings,
  token: { set?: string; clear?: boolean },
  actor: Actor
): Promise<TrackingState> {
  return wrap(async (db) => {
    const ref = db.collection('integrations').doc('marketing');
    const nowIso = new Date().toISOString();
    const update: Record<string, unknown> = { ...settings, updatedAtIso: nowIso, updatedBy: actor.email };
    if (token.clear) {
      update.capiTokenEnc = '';
      update.capiTokenHint = '';
    } else if (token.set) {
      update.capiTokenEnc = encryptSecret(token.set); // throws SecretsKeyMissingError if no key
      update.capiTokenHint = maskSecret(token.set);
    }
    const updated = await db.runTransaction(async (tx) => {
      const beforeSnap = await tx.get(ref);
      const beforeRaw = (beforeSnap.data() || {}) as Record<string, unknown>;
      const before = docToTrackingState(beforeRaw);
      tx.set(ref, update, { merge: true });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'marketing.update',
        resource: 'integrations/marketing',
        actorEmail: actor.email,
        actorUid: actor.uid,
        // secrets are never written to the audit trail
        before: { ...before.settings, hasToken: before.hasToken },
        after: { ...settings, tokenChanged: Boolean(token.set || token.clear) },
        atIso: nowIso,
      });
      return docToTrackingState({ ...beforeRaw, ...update });
    });
    cachedPublicTracking = { value: updated.settings, expiresAt: Date.now() + TRACKING_CACHE_TTL_MS };
    clearStorefrontBootstrapCache();
    return updated;
  });
}

/** Decrypted CAPI token for server-side sending only. Null when not configured or undecryptable. */
export async function readCapiTokenServerOnly(): Promise<string | null> {
  if (!(await ensureAdminSdkAdcReady())) return null;
  try {
    const snap = await withAdminSdkTimeout(
      getAdminDb().collection('integrations').doc('marketing').get(),
      1200
    );
    const enc = snap.data()?.capiTokenEnc;
    if (typeof enc !== 'string' || !enc) return null;
    return decryptSecret(enc);
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return null;
  }
}

export async function hasSentEvent(eventId: string): Promise<boolean> {
  return wrap(async (db) => {
    const snap = await db.collection('marketing_event_logs').doc(eventId).get();
    return snap.exists && snap.data()?.ok === true;
  });
}

export async function writeEventLog(row: MarketingLogRow): Promise<void> {
  return wrap(async (db) => {
    await db.collection('marketing_event_logs').doc(row.id).set(row);
  });
}

/** Atomically claims a CAPI event slot so concurrent callers never dispatch duplicate Purchase events. */
export async function tryClaimCapiEvent(eventId: string, eventName: string, orderNumber: string): Promise<boolean> {
  return wrap(async (db) => {
    const ref = db.collection('marketing_event_logs').doc(eventId);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data();
      if (snap.exists && (data?.ok === true || data?.pending === true)) {
        return false;
      }
      tx.set(ref, {
        id: eventId,
        eventName,
        eventId,
        orderNumber,
        pending: true,
        ok: false,
        atIso: new Date().toISOString(),
      });
      return true;
    });
  });
}

export async function listEventLogs(limit = 50): Promise<MarketingLogRow[]> {
  return wrap(async (db) => {
    const snap = await db
      .collection('marketing_event_logs')
      .orderBy('atIso', 'desc')
      .limit(limit)
      .get();
    return snap.docs.map((d) => d.data() as MarketingLogRow);
  });
}
