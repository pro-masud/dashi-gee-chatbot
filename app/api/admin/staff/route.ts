import { isRole, type Role } from '../../../../src/lib/auth/permissions';
import {
  handleAdminError,
  jsonError,
  jsonOk,
  requireAdmin,
} from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';
import {
  addStaff,
  deleteStaff,
  listStaff,
  updateStaff,
} from '../../../../src/lib/server/staffRepository';

export const dynamic = 'force-dynamic';

/** GET /api/admin/staff — list all users/staff (owner only). */
export async function GET(request: Request) {
  const auth = await requireAdmin(request, { permission: 'staff.manage' });
  if ('response' in auth) return auth.response;
  try {
    return jsonOk({ staff: await listStaff(), currentUid: auth.actor.uid });
  } catch (err) {
    return handleAdminError(err);
  }
}

/** POST /api/admin/staff — create a new user with name, email, password, and role (owner only). */
export async function POST(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'staff.manage' });
  if ('response' in auth) return auth.response;

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);

  const b = parsedBody.body;
  const name = String(b.name || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  const role = b.role;

  if (!isRole(role)) {
    return jsonError('Choose a valid role: owner, call_agent, delivery_manager or accountant.', 400);
  }

  try {
    const result = await addStaff({ name, email, password, role }, auth.actor);
    if (!result.ok) return jsonError(result.error, result.status);
    return jsonOk({ staff: result.staff }, 201);
  } catch (err) {
    return handleAdminError(err);
  }
}

/** PATCH /api/admin/staff — update name, role, active status, or reset password (owner only). */
export async function PATCH(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'staff.manage' });
  if ('response' in auth) return auth.response;

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) return jsonError(parsedBody.error, parsedBody.status, parsedBody.code);
  const body = parsedBody.body;
  const uid = String(body?.uid || '').trim();
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) return jsonError('Invalid user id.', 400);

  const patch: { name?: string; role?: Role; active?: boolean; password?: string } = {};
  if (body?.name !== undefined) {
    patch.name = String(body.name || '').trim();
  }
  if (body?.role !== undefined) {
    if (!isRole(body.role)) return jsonError('Invalid role.', 400);
    patch.role = body.role;
  }
  if (body?.active !== undefined) {
    if (typeof body.active !== 'boolean') return jsonError('active must be true or false.', 400);
    patch.active = body.active;
  }
  if (body?.password !== undefined && String(body.password).length > 0) {
    patch.password = String(body.password);
  }

  if (
    patch.name === undefined &&
    patch.role === undefined &&
    patch.active === undefined &&
    patch.password === undefined
  ) {
    return jsonError('Nothing to update.', 400);
  }

  try {
    const result = await updateStaff(uid, patch, auth.actor);
    if (!result.ok) return jsonError(result.error, result.status);
    return jsonOk({ staff: result.staff });
  } catch (err) {
    return handleAdminError(err);
  }
}

/** DELETE /api/admin/staff — permanently remove a user account (owner only, cannot delete self). */
export async function DELETE(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'staff.manage' });
  if ('response' in auth) return auth.response;

  const url = new URL(request.url);
  let uid = String(url.searchParams.get('uid') || '').trim();
  if (!uid) {
    const parsedBody = await readJsonObjectBody(request, { allowEmpty: true });
    if (parsedBody.ok) {
      uid = String(parsedBody.body.uid || '').trim();
    }
  }
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) return jsonError('Invalid user id.', 400);

  try {
    const result = await deleteStaff(uid, auth.actor);
    if (!result.ok) return jsonError(result.error, result.status);
    return jsonOk({ deletedUid: uid });
  } catch (err) {
    return handleAdminError(err);
  }
}
