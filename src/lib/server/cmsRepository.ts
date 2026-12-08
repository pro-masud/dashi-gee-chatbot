import {
  AdminSdkUnavailableError,
  ensureAdminSdkAdcReady,
  getAdminDb,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  runAdminDbTask,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import { emptyCms, sanitizeCms, type CmsContent, type CmsVersionMeta } from '../cms/cms';
import { isTestProcessRuntime } from './runtimeGuards';
import { clearStorefrontBootstrapCache } from './storefrontBootstrap';

type Actor = { email: string; uid: string };

function readContent(raw: unknown): CmsContent {
  const parsed = sanitizeCms(raw);
  return parsed.ok ? parsed.value : emptyCms();
}

export interface CmsState {
  draft: CmsContent;
  published: CmsContent;
  /** true when the draft differs from what is live */
  hasUnpublishedChanges: boolean;
  publishedAtIso: string;
  versions: CmsVersionMeta[];
}

export async function readCmsState(): Promise<CmsState> {
  return runAdminDbTask(async (db) => {
    const [draftSnap, pubSnap, versionSnap] = await Promise.all([
      db.collection('cms').doc('draft').get(),
      db.collection('cms').doc('published').get(),
      db.collection('cms_versions').orderBy('createdAtIso', 'desc').limit(20).get(),
    ]);
    const published = readContent(pubSnap.data()?.content);
    const draft = draftSnap.exists ? readContent(draftSnap.data()?.content) : published;
    return {
      draft,
      published,
      hasUnpublishedChanges: JSON.stringify(draft) !== JSON.stringify(published),
      publishedAtIso: String(pubSnap.data()?.publishedAtIso || ''),
      versions: versionSnap.docs.map((d) => {
        const x = d.data();
        return {
          id: d.id,
          label: String(x.label || ''),
          createdAtIso: String(x.createdAtIso || ''),
          createdByEmail: String(x.createdByEmail || ''),
        };
      }),
    };
  });
}

export async function saveDraft(content: CmsContent, actor: Actor): Promise<void> {
  return runAdminDbTask(async (db) => {
    const nowIso = new Date().toISOString();
    await db.collection('cms').doc('draft').set({ content, updatedAtIso: nowIso, updatedBy: actor.email });
  });
}

/** Publish = copy draft to published + keep a restorable version, in one transaction. */
export async function publishDraft(label: string, actor: Actor): Promise<{ versionId: string } | null> {
  return runAdminDbTask(async (db) => {
    const draftRef = db.collection('cms').doc('draft');
    const pubRef = db.collection('cms').doc('published');
    const versionRef = db.collection('cms_versions').doc();
    const nowIso = new Date().toISOString();
    const result = await db.runTransaction(async (tx) => {
      const [draftSnap, pubSnap] = await Promise.all([tx.get(draftRef), tx.get(pubRef)]);
      if (!draftSnap.exists) return null;
      const content = readContent(draftSnap.data()?.content);
      tx.set(pubRef, { content, publishedAtIso: nowIso, publishedBy: actor.email });
      tx.set(versionRef, {
        label: label.slice(0, 80) || 'Published',
        content,
        createdAtIso: nowIso,
        createdByEmail: actor.email,
      });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'cms.publish',
        resource: 'cms/published',
        actorEmail: actor.email,
        actorUid: actor.uid,
        before: { hadPublished: pubSnap.exists },
        after: { versionId: versionRef.id, label },
        atIso: nowIso,
      });
      return { versionId: versionRef.id };
    });
    cachedPublishedCms = null;
    clearStorefrontBootstrapCache();
    return result;
  });
}

/** Restore copies a saved version into the DRAFT only; the owner reviews and publishes it again. */
export async function restoreVersionToDraft(versionId: string, actor: Actor): Promise<boolean> {
  return runAdminDbTask(async (db) => {
    const verRef = db.collection('cms_versions').doc(versionId);
    const draftRef = db.collection('cms').doc('draft');
    const nowIso = new Date().toISOString();
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(verRef);
      if (!snap.exists) return false;
      tx.set(draftRef, { content: readContent(snap.data()?.content), updatedAtIso: nowIso, updatedBy: actor.email });
      tx.set(db.collection('activity_logs').doc(), {
        action: 'cms.restore_to_draft',
        resource: `cms_versions/${versionId}`,
        actorEmail: actor.email,
        actorUid: actor.uid,
        before: null,
        after: { versionId },
        atIso: nowIso,
      });
      return true;
    });
  });
}

const CMS_CACHE_TTL_MS = 30_000;
let cachedPublishedCms: { value: CmsContent | null; expiresAt: number } | null = null;

/** Published content for the public storefront. Null when nothing is published or the DB is unreachable. */
export async function readPublishedBestEffort(): Promise<CmsContent | null> {
  if (isTestProcessRuntime() || !(await ensureAdminSdkAdcReady())) return null;
  if (cachedPublishedCms && Date.now() < cachedPublishedCms.expiresAt) {
    return cachedPublishedCms.value;
  }
  try {
    const snap = await withAdminSdkTimeout(
      getAdminDb().collection('cms').doc('published').get(),
      1200
    );
    markAdminSdkAvailability(true);
    const content = snap.exists ? readContent(snap.data()?.content) : null;
    cachedPublishedCms = { value: content, expiresAt: Date.now() + CMS_CACHE_TTL_MS };
    return content;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    return null;
  }
}
