import { changeOwnPassword } from '../../../../../src/lib/auth/customAuth';
import {
  handleAdminError,
  jsonError,
  jsonOk,
  requireAdmin,
} from '../../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = await requireAdmin(request, { mutation: true });
  if ('response' in auth) return auth.response;

  const parsed = await readJsonObjectBody(request);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status, parsed.code);

  const currentPassword = String(parsed.body.currentPassword || '');
  const newPassword = String(parsed.body.newPassword || '');

  try {
    const res = await changeOwnPassword(auth.actor.uid, currentPassword, newPassword);
    if (!res.ok) return jsonError(res.error, res.status);
    return jsonOk({ message: 'Password updated successfully.' });
  } catch (err) {
    return handleAdminError(err);
  }
}
