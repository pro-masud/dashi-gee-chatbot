import { FieldValue } from '../db/pgDocDb';
import {
  AdminSdkUnavailableError,
  ensureAdminSdkAdcReady,
  getAdminDb,
  getAdminSdkTestAvailabilityOverride,
  isAdminSdkCredentialOrIamError,
  isAdminSdkKnownUnavailable,
  markAdminSdkAvailability,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  assertNoTestModeInProduction,
  isTestProcessRuntime,
  LiveFirestoreWriteBlockedInTestError,
} from '../server/runtimeGuards';
import {
  DEFAULT_INTEGRATION_SETTINGS,
  DEFAULT_NOTIFICATION_RULES,
  mergeIntegrationSettings,
  mergeNotificationRules,
  sanitizeNotificationError,
  type BusinessEventType,
  type IntegrationSettingsDoc,
  type NotificationChannel,
  type NotificationEventDoc,
  type NotificationJobDoc,
  type NotificationJobStatus,
  type NotificationLogDoc,
  type NotificationRulesDoc,
} from './types';

const COL_INTEGRATION_SETTINGS = 'integration_settings';
const COL_NOTIFICATION_RULES = 'notification_rules';
const COL_NOTIFICATION_EVENTS = 'notification_events';
const COL_NOTIFICATION_JOBS = 'notification_jobs';
const COL_NOTIFICATION_LOGS = 'notification_logs';

interface NotificationMemoryStore {
  settings: IntegrationSettingsDoc;
  rules: NotificationRulesDoc;
  events: Map<string, NotificationEventDoc>;
  eventsByIdempotencyKey: Map<string, string>;
  jobs: Map<string, NotificationJobDoc>;
  jobsByIdempotencyKey: Map<string, string>;
  logs: NotificationLogDoc[];
}

const g = globalThis as unknown as {
  __deshiGeeNotificationMemoryMode?: boolean;
  __deshiGeeNotificationMemoryStore?: NotificationMemoryStore;
};

function createFreshMemoryStore(): NotificationMemoryStore {
  return {
    settings: mergeIntegrationSettings(DEFAULT_INTEGRATION_SETTINGS),
    rules: mergeNotificationRules(DEFAULT_NOTIFICATION_RULES),
    events: new Map(),
    eventsByIdempotencyKey: new Map(),
    jobs: new Map(),
    jobsByIdempotencyKey: new Map(),
    logs: [],
  };
}

function getMemoryStore(): NotificationMemoryStore {
  if (!g.__deshiGeeNotificationMemoryStore) {
    g.__deshiGeeNotificationMemoryStore = createFreshMemoryStore();
  }
  return g.__deshiGeeNotificationMemoryStore;
}

export function isNotificationStoreMemoryModeActive(): boolean {
  assertNoTestModeInProduction();
  return isTestProcessRuntime() && Boolean(g.__deshiGeeNotificationMemoryMode);
}

export function setNotificationStoreMemoryModeForTests(enabled: boolean): void {
  assertNoTestModeInProduction();
  if (!isTestProcessRuntime()) return;
  g.__deshiGeeNotificationMemoryMode = enabled;
  if (enabled) {
    g.__deshiGeeNotificationMemoryStore = createFreshMemoryStore();
  }
}

export function getNotificationMemoryStateForTests(): NotificationMemoryStore {
  assertNoTestModeInProduction();
  return getMemoryStore();
}

function ensureAdminAvailable(): void {
  if (getAdminSdkTestAvailabilityOverride() === false) {
    throw new AdminSdkUnavailableError('PostgreSQL database unavailable (fail-closed test override).');
  }
  if (isAdminSdkKnownUnavailable()) {
    throw new AdminSdkUnavailableError('PostgreSQL database unavailable (DATABASE_URL not configured).');
  }
}

function ensureWriteAllowed(operation: string): void {
  if (isNotificationStoreMemoryModeActive()) return;
  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    throw new LiveFirestoreWriteBlockedInTestError(
      `[SECURITY_GUARD] Blocked live Firestore write in test mode (${operation}) — enable notification memory store or FIRESTORE_EMULATOR_HOST.`
    );
  }
  ensureAdminAvailable();
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function wrapAdminError(err: unknown): never {
  if (
    err instanceof AdminSdkUnavailableError ||
    err instanceof LiveFirestoreWriteBlockedInTestError
  ) {
    throw err;
  }
  if (isAdminSdkCredentialOrIamError(err)) {
    markAdminSdkAvailability(false);
    throw new AdminSdkUnavailableError(
      sanitizeNotificationError(err instanceof Error ? err.message : 'Admin SDK unavailable')
    );
  }
  throw err;
}

async function runNotificationAdminTask<T>(
  fn: (db: ReturnType<typeof getAdminDb>) => Promise<T>,
  timeoutMs = 2500
): Promise<T> {
  ensureAdminAvailable();
  if (!(await ensureAdminSdkAdcReady())) {
    throw new AdminSdkUnavailableError('PostgreSQL database unavailable (DATABASE_URL not configured).');
  }
  try {
    const result = await withAdminSdkTimeout(fn(getAdminDb()), timeoutMs);
    markAdminSdkAvailability(true);
    return result;
  } catch (err) {
    wrapAdminError(err);
  }
}

export async function fetchIntegrationSettings(): Promise<IntegrationSettingsDoc> {
  if (isNotificationStoreMemoryModeActive()) {
    return mergeIntegrationSettings(getMemoryStore().settings);
  }
  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return mergeIntegrationSettings(DEFAULT_INTEGRATION_SETTINGS);
  }
  return runNotificationAdminTask(async (db) => {
    const snap = await db.collection(COL_INTEGRATION_SETTINGS).doc('main').get();
    if (!snap.exists) {
      return mergeIntegrationSettings(DEFAULT_INTEGRATION_SETTINGS);
    }
    return mergeIntegrationSettings(snap.data() as Partial<IntegrationSettingsDoc>);
  }, 1500);
}

function applyIntegrationSettingsPatch(
  current: IntegrationSettingsDoc,
  patch: Partial<IntegrationSettingsDoc>,
  updatedBy?: string
): IntegrationSettingsDoc {
  return mergeIntegrationSettings({
    ...current,
    ...patch,
    telegram: { ...current.telegram, ...(patch.telegram || {}) },
    discord: {
      ...current.discord,
      ...(patch.discord || {}),
      enabledChannels: {
        ...current.discord.enabledChannels,
        ...(patch.discord?.enabledChannels || {}),
      },
    },
    whatsapp: { ...current.whatsapp, ...(patch.whatsapp || {}) },
    aiSupport: { ...current.aiSupport, ...(patch.aiSupport || {}) },
    updatedAtIso: new Date().toISOString(),
    updatedBy: updatedBy || current.updatedBy,
  });
}

export async function saveIntegrationSettings(
  patch: Partial<IntegrationSettingsDoc>,
  updatedBy?: string
): Promise<IntegrationSettingsDoc> {
  ensureWriteAllowed('saveIntegrationSettings');

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const next = applyIntegrationSettingsPatch(
      mergeIntegrationSettings(store.settings),
      patch,
      updatedBy
    );
    store.settings = next;
    return next;
  }

  return runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_INTEGRATION_SETTINGS).doc('main');
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const current = snap.exists
        ? mergeIntegrationSettings(snap.data() as Partial<IntegrationSettingsDoc>)
        : mergeIntegrationSettings(DEFAULT_INTEGRATION_SETTINGS);
      const next = applyIntegrationSettingsPatch(current, patch, updatedBy);
      tx.set(docRef, stripUndefined(next as unknown as Record<string, unknown>), { merge: true });
      return next;
    });
  }, 3000);
}

export async function updateChannelConnectionStatus(
  channel: 'telegram' | 'discord' | 'whatsapp' | 'aiSupport',
  update: {
    lastConnectedAtIso?: string;
    lastError?: string;
    lastTestedAtIso?: string;
  }
): Promise<void> {
  ensureWriteAllowed(`updateChannelConnectionStatus:${channel}`);
  const buildMetaPatch = (current: IntegrationSettingsDoc) => {
    const prevMeta = current[channel];
    return {
      ...prevMeta,
      ...(update.lastConnectedAtIso !== undefined
        ? { lastConnectedAtIso: update.lastConnectedAtIso }
        : {}),
      ...(update.lastTestedAtIso !== undefined ? { lastTestedAtIso: update.lastTestedAtIso } : {}),
      lastError:
        update.lastError !== undefined
          ? sanitizeNotificationError(update.lastError)
          : update.lastConnectedAtIso !== undefined
            ? ''
            : prevMeta.lastError || '',
    };
  };

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const current = mergeIntegrationSettings(store.settings);
    store.settings = applyIntegrationSettingsPatch(current, {
      [channel]: buildMetaPatch(current),
    } as Partial<IntegrationSettingsDoc>);
    return;
  }

  await runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_INTEGRATION_SETTINGS).doc('main');
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const current = snap.exists
        ? mergeIntegrationSettings(snap.data() as Partial<IntegrationSettingsDoc>)
        : mergeIntegrationSettings(DEFAULT_INTEGRATION_SETTINGS);
      const next = applyIntegrationSettingsPatch(current, {
        [channel]: buildMetaPatch(current),
      } as Partial<IntegrationSettingsDoc>);
      tx.set(docRef, stripUndefined(next as unknown as Record<string, unknown>), { merge: true });
    });
  }, 3000);
}

export async function fetchNotificationRules(): Promise<NotificationRulesDoc> {
  if (isNotificationStoreMemoryModeActive()) {
    return mergeNotificationRules(getMemoryStore().rules);
  }
  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return mergeNotificationRules(DEFAULT_NOTIFICATION_RULES);
  }
  return runNotificationAdminTask(async (db) => {
    const snap = await db.collection(COL_NOTIFICATION_RULES).doc('main').get();
    if (!snap.exists) {
      return mergeNotificationRules(DEFAULT_NOTIFICATION_RULES);
    }
    return mergeNotificationRules(snap.data() as Partial<NotificationRulesDoc>);
  }, 1500);
}

export async function saveNotificationRules(
  patch: Partial<NotificationRulesDoc>,
  updatedBy?: string
): Promise<NotificationRulesDoc> {
  ensureWriteAllowed('saveNotificationRules');

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const current = mergeNotificationRules(store.rules);
    const next = mergeNotificationRules({
      ...current,
      ...patch,
      events: {
        ...current.events,
        ...(patch.events || {}),
      },
      updatedAtIso: new Date().toISOString(),
      updatedBy: updatedBy || current.updatedBy,
    });
    store.rules = next;
    return next;
  }

  return runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_NOTIFICATION_RULES).doc('main');
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const current = snap.exists
        ? mergeNotificationRules(snap.data() as Partial<NotificationRulesDoc>)
        : mergeNotificationRules(DEFAULT_NOTIFICATION_RULES);
      const next = mergeNotificationRules({
        ...current,
        ...patch,
        events: {
          ...current.events,
          ...(patch.events || {}),
        },
        updatedAtIso: new Date().toISOString(),
        updatedBy: updatedBy || current.updatedBy,
      });
      tx.set(docRef, stripUndefined(next as unknown as Record<string, unknown>), { merge: true });
      return next;
    });
  }, 3000);
}

export async function createEventIfNotDuplicate(
  eventDoc: NotificationEventDoc
): Promise<{ created: boolean; event: NotificationEventDoc }> {
  ensureWriteAllowed('createEventIfNotDuplicate');

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const existingId = store.eventsByIdempotencyKey.get(eventDoc.idempotencyKey);
    if (existingId) {
      const existing = store.events.get(existingId);
      if (existing) {
        return { created: false, event: existing };
      }
    }
    store.events.set(eventDoc.eventId, eventDoc);
    store.eventsByIdempotencyKey.set(eventDoc.idempotencyKey, eventDoc.eventId);
    return { created: true, event: eventDoc };
  }

  return runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_NOTIFICATION_EVENTS).doc(eventDoc.idempotencyKey);
    const created = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (snap.exists) {
        return false;
      }
      tx.set(docRef, stripUndefined(eventDoc as unknown as Record<string, unknown>));
      return true;
    });
    if (!created) {
      const existingSnap = await docRef.get();
      return {
        created: false,
        event: (existingSnap.data() as NotificationEventDoc) || eventDoc,
      };
    }
    return { created: true, event: eventDoc };
  }, 3000);
}

export async function enqueueNotificationJob(
  job: NotificationJobDoc
): Promise<{ created: boolean; job: NotificationJobDoc }> {
  ensureWriteAllowed('enqueueNotificationJob');

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const existingId = store.jobsByIdempotencyKey.get(job.idempotencyKey);
    if (existingId) {
      const existing = store.jobs.get(existingId);
      if (existing) return { created: false, job: existing };
    }
    store.jobs.set(job.jobId, job);
    store.jobsByIdempotencyKey.set(job.idempotencyKey, job.jobId);
    return { created: true, job };
  }

  return runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_NOTIFICATION_JOBS).doc(job.jobId);
    const created = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (snap.exists) return false;
      tx.set(docRef, stripUndefined(job as unknown as Record<string, unknown>));
      return true;
    });
    if (!created) {
      const existing = await docRef.get();
      return { created: false, job: (existing.data() as NotificationJobDoc) || job };
    }
    return { created: true, job };
  }, 3000);
}

export async function getNotificationJob(jobId: string): Promise<NotificationJobDoc | null> {
  if (isNotificationStoreMemoryModeActive()) {
    return getMemoryStore().jobs.get(jobId) || null;
  }
  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return null;
  }
  return runNotificationAdminTask(async (db) => {
    const snap = await db.collection(COL_NOTIFICATION_JOBS).doc(jobId).get();
    if (!snap.exists) return null;
    return snap.data() as NotificationJobDoc;
  }, 2000);
}

export async function updateNotificationJob(
  jobId: string,
  patch: Partial<NotificationJobDoc>
): Promise<NotificationJobDoc | null> {
  ensureWriteAllowed('updateNotificationJob');
  const nowMs = Date.now();
  const clearDeadLetter =
    'deadLetteredAtIso' in patch && patch.deadLetteredAtIso === undefined;
  const enriched: Partial<NotificationJobDoc> = {
    ...patch,
    updatedAtMs: patch.updatedAtMs ?? nowMs,
    updatedAtIso: patch.updatedAtIso ?? new Date(nowMs).toISOString(),
  };

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const existing = store.jobs.get(jobId);
    if (!existing) return null;
    const updated = { ...existing, ...enriched };
    if (clearDeadLetter) {
      delete updated.deadLetteredAtIso;
    }
    store.jobs.set(jobId, updated);
    return updated;
  }

  return runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_NOTIFICATION_JOBS).doc(jobId);
    const writePayload = stripUndefined(enriched as unknown as Record<string, unknown>);
    if (clearDeadLetter) {
      writePayload.deadLetteredAtIso = FieldValue.delete();
    }
    await docRef.set(writePayload, { merge: true });
    const snap = await docRef.get();
    return snap.exists ? (snap.data() as NotificationJobDoc) : null;
  }, 2500);
}

const DEFAULT_STALE_PROCESSING_MS = 120_000;

function isJobDueOrStale(
  job: NotificationJobDoc,
  nowMs: number,
  staleProcessingMs = DEFAULT_STALE_PROCESSING_MS
): boolean {
  if (job.status === 'queued' || job.status === 'failed_retrying') {
    return job.nextRetryAtMs <= nowMs;
  }
  if (job.status === 'processing') {
    return job.updatedAtMs <= nowMs - staleProcessingMs;
  }
  return false;
}

export async function claimNotificationJobForProcessing(
  jobId: string,
  nowMs: number,
  staleProcessingMs = DEFAULT_STALE_PROCESSING_MS
): Promise<NotificationJobDoc | null> {
  ensureWriteAllowed('claimNotificationJobForProcessing');
  const nowIso = new Date(nowMs).toISOString();

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const current = store.jobs.get(jobId);
    if (!current) return null;
    const claimable =
      current.status === 'queued' ||
      current.status === 'failed_retrying' ||
      (current.status === 'processing' && current.updatedAtMs <= nowMs - staleProcessingMs);
    if (!claimable) return null;
    const updated: NotificationJobDoc = {
      ...current,
      status: 'processing',
      attemptCount: current.attemptCount + 1,
      updatedAtMs: nowMs,
      updatedAtIso: nowIso,
    };
    store.jobs.set(jobId, updated);
    return updated;
  }

  return runNotificationAdminTask(async (db) => {
    const docRef = db.collection(COL_NOTIFICATION_JOBS).doc(jobId);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) return null;
      const current = snap.data() as NotificationJobDoc;
      const claimable =
        current.status === 'queued' ||
        current.status === 'failed_retrying' ||
        (current.status === 'processing' && current.updatedAtMs <= nowMs - staleProcessingMs);
      if (!claimable) return null;
      const updated: NotificationJobDoc = {
        ...current,
        status: 'processing',
        attemptCount: (Number(current.attemptCount) || 0) + 1,
        updatedAtMs: nowMs,
        updatedAtIso: nowIso,
      };
      tx.set(docRef, stripUndefined(updated as unknown as Record<string, unknown>), { merge: true });
      return updated;
    });
  }, 2500);
}

export async function listDueNotificationJobs(
  nowMs: number,
  limit = 25
): Promise<NotificationJobDoc[]> {
  if (isNotificationStoreMemoryModeActive()) {
    return Array.from(getMemoryStore().jobs.values())
      .filter((j) => isJobDueOrStale(j, nowMs))
      .sort((a, b) => a.nextRetryAtMs - b.nextRetryAtMs)
      .slice(0, limit);
  }
  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return [];
  }
  return runNotificationAdminTask(async (db) => {
    const jobsCol = db.collection(COL_NOTIFICATION_JOBS);
    const perBucketLimit = Math.max(limit * 3, 75);
    const [queuedSnap, retryingSnap] = await Promise.all([
      jobsCol.where('status', '==', 'queued').limit(perBucketLimit).get(),
      jobsCol.where('status', 'in', ['failed_retrying', 'processing']).limit(perBucketLimit).get(),
    ]);
    const byId = new Map<string, NotificationJobDoc>();
    for (const d of [...queuedSnap.docs, ...retryingSnap.docs]) {
      const data = d.data() as NotificationJobDoc;
      byId.set(data.jobId || d.id, data);
    }
    return Array.from(byId.values())
      .filter((j) => isJobDueOrStale(j, nowMs))
      .sort((a, b) => a.nextRetryAtMs - b.nextRetryAtMs)
      .slice(0, limit);
  }, 2500);
}

export interface NotificationListFilter {
  channel?: NotificationChannel;
  status?: string;
  eventType?: BusinessEventType;
  limit?: number;
  offset?: number;
}

async function listAllRecentNotificationJobs(scanLimit = 250): Promise<NotificationJobDoc[]> {
  if (isNotificationStoreMemoryModeActive()) {
    return Array.from(getMemoryStore().jobs.values()).sort(
      (a, b) => b.createdAtMs - a.createdAtMs
    );
  }
  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return [];
  }
  return runNotificationAdminTask(async (db) => {
    const snap = await db
      .collection(COL_NOTIFICATION_JOBS)
      .orderBy('createdAtMs', 'desc')
      .limit(scanLimit)
      .get();
    return snap.docs.map((d) => d.data() as NotificationJobDoc);
  }, 2500);
}

export async function listNotificationJobs(filter?: NotificationListFilter): Promise<{
  jobs: NotificationJobDoc[];
  total: number;
}> {
  const rawLimit = Number(filter?.limit);
  const rawOffset = Number(filter?.offset);
  const limit = Math.min(100, Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 30));
  const offset = Math.max(0, Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0);

  const all = await listAllRecentNotificationJobs(250);

  const filtered = all.filter((j) => {
    if (filter?.channel && j.channel !== filter.channel) return false;
    if (filter?.status && j.status !== filter.status) return false;
    if (filter?.eventType && j.eventType !== filter.eventType) return false;
    return true;
  });

  return {
    jobs: filtered.slice(offset, offset + limit),
    total: filtered.length,
  };
}

export async function appendNotificationLog(log: NotificationLogDoc): Promise<void> {
  ensureWriteAllowed('appendNotificationLog');
  const sanitizedLog: NotificationLogDoc = {
    ...log,
    errorDetail: log.errorDetail ? sanitizeNotificationError(log.errorDetail) : undefined,
  };

  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    store.logs.unshift(sanitizedLog);
    if (store.logs.length > 500) store.logs.pop();
    return;
  }

  await runNotificationAdminTask(async (db) => {
    await db
      .collection(COL_NOTIFICATION_LOGS)
      .doc(sanitizedLog.logId)
      .set(stripUndefined(sanitizedLog as unknown as Record<string, unknown>));
  }, 2500);
}

export async function listNotificationLogs(filter?: NotificationListFilter): Promise<{
  logs: NotificationLogDoc[];
  total: number;
}> {
  const rawLimit = Number(filter?.limit);
  const rawOffset = Number(filter?.offset);
  const limit = Math.min(100, Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 30));
  const offset = Math.max(0, Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0);

  let all: NotificationLogDoc[] = [];
  if (isNotificationStoreMemoryModeActive()) {
    all = [...getMemoryStore().logs].sort((a, b) => b.createdAtMs - a.createdAtMs);
  } else if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    all = [];
  } else {
    all = await runNotificationAdminTask(async (db) => {
      const snap = await db
        .collection(COL_NOTIFICATION_LOGS)
        .orderBy('createdAtMs', 'desc')
        .limit(300)
        .get();
      return snap.docs.map((d) => d.data() as NotificationLogDoc);
    }, 2500);
  }

  const filtered = all.filter((l) => {
    if (filter?.channel && l.channel !== filter.channel) return false;
    if (filter?.status && l.status !== filter.status) return false;
    if (filter?.eventType && l.eventType !== filter.eventType) return false;
    return true;
  });

  return {
    logs: filtered.slice(offset, offset + limit),
    total: filtered.length,
  };
}

export interface NotificationQueueStats {
  queued: number;
  processing: number;
  sent: number;
  failedRetrying: number;
  deadLetter: number;
  skippedDisabled: number;
  totalJobs: number;
  totalLogs: number;
}

export async function getNotificationQueueStats(): Promise<NotificationQueueStats> {
  if (isNotificationStoreMemoryModeActive()) {
    const store = getMemoryStore();
    const counts: Record<NotificationJobStatus, number> = {
      queued: 0,
      processing: 0,
      sent: 0,
      failed_retrying: 0,
      dead_letter: 0,
      skipped_disabled: 0,
    };
    for (const job of store.jobs.values()) {
      counts[job.status] = (counts[job.status] || 0) + 1;
    }
    return {
      queued: counts.queued,
      processing: counts.processing,
      sent: counts.sent,
      failedRetrying: counts.failed_retrying,
      deadLetter: counts.dead_letter,
      skippedDisabled: counts.skipped_disabled,
      totalJobs: store.jobs.size,
      totalLogs: store.logs.length,
    };
  }

  if (isTestProcessRuntime() && !process.env.FIRESTORE_EMULATOR_HOST) {
    return {
      queued: 0,
      processing: 0,
      sent: 0,
      failedRetrying: 0,
      deadLetter: 0,
      skippedDisabled: 0,
      totalJobs: 0,
      totalLogs: 0,
    };
  }

  return runNotificationAdminTask(async (db) => {
    const jobsCol = db.collection(COL_NOTIFICATION_JOBS);
    const logsCol = db.collection(COL_NOTIFICATION_LOGS);
    const [queued, processing, sent, failedRetrying, deadLetter, skippedDisabled, totalJobs, totalLogs] =
      await Promise.all([
        jobsCol.where('status', '==', 'queued').count().get(),
        jobsCol.where('status', '==', 'processing').count().get(),
        jobsCol.where('status', '==', 'sent').count().get(),
        jobsCol.where('status', '==', 'failed_retrying').count().get(),
        jobsCol.where('status', '==', 'dead_letter').count().get(),
        jobsCol.where('status', '==', 'skipped_disabled').count().get(),
        jobsCol.count().get(),
        logsCol.count().get(),
      ]);

    return {
      queued: queued.data().count,
      processing: processing.data().count,
      sent: sent.data().count,
      failedRetrying: failedRetrying.data().count,
      deadLetter: deadLetter.data().count,
      skippedDisabled: skippedDisabled.data().count,
      totalJobs: totalJobs.data().count,
      totalLogs: totalLogs.data().count,
    };
  }, 2500);
}
