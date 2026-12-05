import {
  createAdminUserAccount,
  deleteAdminUserAccount,
  listAllAdminUsers,
  updateAdminUserAccount,
  type AdminUserRecord,
} from '../auth/customAuth';
import { runAdminDbTask } from '../firebaseAdmin';
import type { Role } from '../auth/permissions';

export type StaffRecord = AdminUserRecord;

export interface ActivityLogRow {
  id: string;
  action: string;
  resource: string;
  actorEmail: string;
  before: unknown;
  after: unknown;
  atIso: string;
}

type Actor = { email: string; uid: string };

async function appendActivityLog(entry: {
  action: string;
  resource: string;
  actorEmail: string;
  actorUid: string;
  before: unknown;
  after: unknown;
}): Promise<void> {
  try {
    await runAdminDbTask(async (db) => {
      await db.collection('activity_logs').doc().set({
        ...entry,
        atIso: new Date().toISOString(),
      });
    });
  } catch {
    // Non-blocking audit log
  }
}

export async function listStaff(): Promise<StaffRecord[]> {
  return listAllAdminUsers();
}

export type AddStaffResult =
  | { ok: true; staff: StaffRecord }
  | { ok: false; status: 400 | 404 | 409; error: string };

export async function addStaff(
  input: { name: string; email: string; password: string; role: Role },
  actor: Actor
): Promise<AddStaffResult> {
  const created = await createAdminUserAccount(input, actor);
  if (!created.ok) {
    return { ok: false, status: created.status, error: created.error };
  }
  await appendActivityLog({
    action: 'staff.add',
    resource: `admin_users/${created.user.uid}`,
    actorEmail: actor.email,
    actorUid: actor.uid,
    before: null,
    after: { name: created.user.name, email: created.user.email, role: created.user.role },
  });
  return { ok: true, staff: created.user };
}

export async function updateStaff(
  uid: string,
  patch: { name?: string; role?: Role; active?: boolean; password?: string },
  actor: Actor
): Promise<
  | { ok: true; staff: StaffRecord }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  const updated = await updateAdminUserAccount(uid, patch, actor);
  if (!updated.ok) {
    return { ok: false, status: updated.status, error: updated.error };
  }
  await appendActivityLog({
    action: patch.password ? 'staff.password_reset' : 'staff.update',
    resource: `admin_users/${uid}`,
    actorEmail: actor.email,
    actorUid: actor.uid,
    before: { name: updated.before.name, role: updated.before.role, active: updated.before.active },
    after: {
      name: updated.user.name,
      role: updated.user.role,
      active: updated.user.active,
      passwordChanged: Boolean(patch.password),
    },
  });
  return { ok: true, staff: updated.user };
}

export async function deleteStaff(
  uid: string,
  actor: Actor
): Promise<{ ok: true } | { ok: false; status: 404 | 409; error: string }> {
  const deleted = await deleteAdminUserAccount(uid, actor);
  if (!deleted.ok) {
    return { ok: false, status: deleted.status, error: deleted.error };
  }
  await appendActivityLog({
    action: 'staff.delete',
    resource: `admin_users/${uid}`,
    actorEmail: actor.email,
    actorUid: actor.uid,
    before: {
      name: deleted.deleted.name,
      email: deleted.deleted.email,
      role: deleted.deleted.role,
    },
    after: null,
  });
  return { ok: true };
}

export async function listActivity(limit = 200): Promise<ActivityLogRow[]> {
  return runAdminDbTask(async (db) => {
    const snap = await db
      .collection('activity_logs')
      .orderBy('atIso', 'desc')
      .limit(Math.min(Math.max(limit, 1), 500))
      .get();
    return snap.docs.map((d) => {
      const x = d.data() || {};
      return {
        id: d.id,
        action: String(x.action || ''),
        resource: String(x.resource || ''),
        actorEmail: String(x.actorEmail || ''),
        before: x.before ?? null,
        after: x.after ?? null,
        atIso: String(x.atIso || ''),
      };
    });
  });
}
