import crypto from 'crypto';
import {
  isDatabaseConfigured,
  pgQuery,
  withPgTransaction,
} from '../db/postgres';
import {
  ASSIGNABLE_ROLES,
  isRole,
  permissionsForRole,
  type Permission,
  type Role,
} from './permissions';

export interface AdminUserRecord {
  uid: string;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  createdByEmail: string;
  createdAtIso: string;
  updatedAtIso: string;
  lastLoginAtIso?: string | null;
}

export interface SessionTokenPayload {
  uid: string;
  email: string;
  role: Role;
  iat: number;
  exp: number;
}

const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const SCRYPT_KEYLEN = 64;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 128;

const globalForAuth = globalThis as unknown as {
  __deshiGeeSessionFallbackSecret?: string;
  __deshiGeeLoginRateMap?: Map<string, { count: number; resetAt: number }>;
};

function getSessionSigningSecret(): string {
  const envSecret = String(
    process.env.SESSION_SECRET ||
      process.env.SESSION_COOKIE_SECRET ||
      process.env.ORDER_TOKEN_SECRET ||
      ''
  ).trim();
  if (envSecret.length >= 16) return envSecret;
  if (!globalForAuth.__deshiGeeSessionFallbackSecret) {
    globalForAuth.__deshiGeeSessionFallbackSecret = crypto.randomBytes(32).toString('hex');
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[auth] SESSION_SECRET is not set (min 16 chars): admin sessions use a temporary per-process secret and will be invalidated on restart or across instances.'
      );
    }
  }
  return globalForAuth.__deshiGeeSessionFallbackSecret;
}

function timingSafeValueEqual(provided: string, expected: string): boolean {
  const a = String(provided || '');
  const b = String(expected || '');
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function isAdminAccessCodeRequired(): boolean {
  return String(process.env.ADMIN_ACCESS_CODE || '').trim().length > 0;
}

export function verifyAdminAccessCode(provided: string): boolean {
  const expected = String(process.env.ADMIN_ACCESS_CODE || '').trim();
  if (!expected) return true;
  return timingSafeValueEqual(String(provided || '').trim(), expected);
}

export function isAdminSetupKeyRequired(): boolean {
  return String(process.env.ADMIN_SETUP_KEY || '').trim().length > 0;
}

export function verifyAdminSetupKey(provided: string): boolean {
  const expected = String(process.env.ADMIN_SETUP_KEY || '').trim();
  if (!expected) return true;
  return timingSafeValueEqual(String(provided || '').trim(), expected);
}

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 120;
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string') return 'Password is required.';
  if (password.length < MIN_PASSWORD_LEN) {
    return `Password must be at least ${MIN_PASSWORD_LEN} characters.`;
  }
  if (password.length > MAX_PASSWORD_LEN) {
    return `Password must be at most ${MAX_PASSWORD_LEN} characters.`;
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length !== SCRYPT_KEYLEN * 2) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signAdminSessionToken(
  user: { uid: string; email: string; role: Role },
  ttlSeconds = SESSION_TTL_SECONDS
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    uid: user.uid,
    email: normalizeEmail(user.email),
    role: user.role,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'DG-ADMIN' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${sig}`;
}

export function verifySessionTokenSignature(
  token: string
): { ok: true; payload: SessionTokenPayload } | { ok: false; reason: string } {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) return { ok: false, reason: 'invalid_token_format' };
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return { ok: false, reason: 'invalid_token_format' };

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');

  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(payloadB64)) as Partial<SessionTokenPayload>;
    if (!parsed.uid || !parsed.email || !isRole(parsed.role)) {
      return { ok: false, reason: 'invalid_claims' };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof parsed.exp !== 'number' || parsed.exp <= nowSec) {
      return { ok: false, reason: 'token_expired' };
    }
    return {
      ok: true,
      payload: {
        uid: String(parsed.uid),
        email: normalizeEmail(parsed.email),
        role: parsed.role,
        iat: Number(parsed.iat || 0),
        exp: parsed.exp,
      },
    };
  } catch {
    return { ok: false, reason: 'invalid_payload' };
  }
}

export function checkLoginRateLimit(key: string, maxAttempts = 12, windowMs = 15 * 60_000): boolean {
  if (!globalForAuth.__deshiGeeLoginRateMap) {
    globalForAuth.__deshiGeeLoginRateMap = new Map();
  }
  const map = globalForAuth.__deshiGeeLoginRateMap;
  const now = Date.now();
  const cur = map.get(key);
  if (!cur || cur.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= maxAttempts) {
    return false;
  }
  cur.count += 1;
  return true;
}

export function clearLoginRateLimit(key: string): void {
  globalForAuth.__deshiGeeLoginRateMap?.delete(key);
}

interface DbAdminUserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  password_hash: string;
  active: boolean;
  created_by_email: string;
  created_at: Date;
  updated_at: Date;
  last_login_at: Date | null;
  password_changed_at?: Date | null;
}

function rowToAdminUser(row: DbAdminUserRow): AdminUserRecord {
  return {
    uid: row.id,
    email: normalizeEmail(row.email),
    name: String(row.name || '').trim() || row.email.split('@')[0] || 'Admin',
    role: isRole(row.role) ? row.role : 'call_agent',
    active: row.active === true,
    createdByEmail: String(row.created_by_email || ''),
    createdAtIso: new Date(row.created_at).toISOString(),
    updatedAtIso: new Date(row.updated_at).toISOString(),
    lastLoginAtIso: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
  };
}

export async function getAuthSystemStatus(): Promise<{
  databaseConfigured: boolean;
  databaseReachable: boolean;
  needsSetup: boolean;
  accessCodeRequired: boolean;
  setupKeyRequired: boolean;
}> {
  const accessCodeRequired = isAdminAccessCodeRequired();
  const setupKeyRequired = isAdminSetupKeyRequired();
  if (!isDatabaseConfigured()) {
    return {
      databaseConfigured: false,
      databaseReachable: false,
      needsSetup: false,
      accessCodeRequired,
      setupKeyRequired,
    };
  }
  try {
    const res = await pgQuery<{ total: string }>('SELECT COUNT(*)::text AS total FROM admin_users');
    const count = Number(res.rows[0]?.total || 0);
    return {
      databaseConfigured: true,
      databaseReachable: true,
      needsSetup: count === 0,
      accessCodeRequired,
      setupKeyRequired,
    };
  } catch (err) {
    console.error('[admin/auth/status] database probe failed:', err instanceof Error ? err.message : err);
    return {
      databaseConfigured: true,
      databaseReachable: false,
      needsSetup: false,
      accessCodeRequired,
      setupKeyRequired,
    };
  }
}

/**
 * Atomic one-time Owner bootstrap. Locks `admin_users` inside a transaction so only the very first
 * call can create the initial Owner account; every subsequent call fails with 409.
 */
export async function bootstrapFirstOwner(input: {
  name: string;
  email: string;
  password: string;
}): Promise<
  | { ok: true; user: AdminUserRecord; token: string; permissions: Permission[] }
  | { ok: false; status: number; code: string; error: string }
> {
  const name = String(input.name || '').trim().slice(0, 80);
  const email = normalizeEmail(input.email);
  const password = String(input.password || '');

  if (name.length < 2) {
    return { ok: false, status: 400, code: 'invalid_name', error: 'Enter your full name (at least 2 characters).' };
  }
  if (!validateEmail(email)) {
    return { ok: false, status: 400, code: 'invalid_email', error: 'Enter a valid email address.' };
  }
  const allowedOwnerEmail = normalizeEmail(String(process.env.ADMIN_OWNER_EMAIL || ''));
  if (allowedOwnerEmail && email !== allowedOwnerEmail) {
    return {
      ok: false,
      status: 403,
      code: 'owner_email_restricted',
      error: 'Initial owner setup is restricted to the configured store owner email.',
    };
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) {
    return { ok: false, status: 400, code: 'weak_password', error: pwErr };
  }

  const uid = `usr_${crypto.randomBytes(10).toString('hex')}`;
  const passwordHash = hashPassword(password);

  return withPgTransaction(async (client) => {
    await client.query('LOCK TABLE admin_users IN EXCLUSIVE MODE');
    const countRes = await client.query<{ total: string }>('SELECT COUNT(*)::text AS total FROM admin_users');
    if (Number(countRes.rows[0]?.total || 0) > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'setup_already_completed',
        error: 'An owner account already exists. Please log in with your email and password.',
      };
    }

    const inserted = await client.query<DbAdminUserRow>(
      `INSERT INTO admin_users (id, email, name, role, password_hash, active, created_by_email, last_login_at)
       VALUES ($1, $2, $3, 'owner', $4, TRUE, 'first-run-setup', NOW())
       RETURNING *`,
      [uid, email, name, passwordHash]
    );
    const user = rowToAdminUser(inserted.rows[0]);
    const token = signAdminSessionToken({ uid: user.uid, email: user.email, role: user.role });
    return {
      ok: true as const,
      user,
      token,
      permissions: permissionsForRole(user.role),
    };
  });
}

export async function authenticateAdminWithPassword(input: {
  email: string;
  password: string;
}): Promise<
  | { ok: true; user: AdminUserRecord; token: string; permissions: Permission[] }
  | { ok: false; status: number; code: string; error: string }
> {
  const email = normalizeEmail(input.email);
  const password = String(input.password || '');
  if (!validateEmail(email) || !password) {
    return { ok: false, status: 401, code: 'invalid_credentials', error: 'Invalid email or password.' };
  }

  const res = await pgQuery<DbAdminUserRow>(
    'SELECT * FROM admin_users WHERE LOWER(email) = LOWER($1) LIMIT 1',
    [email]
  );
  const row = res.rows[0];
  if (!row || !verifyPassword(password, row.password_hash)) {
    return { ok: false, status: 401, code: 'invalid_credentials', error: 'Invalid email or password.' };
  }
  if (!row.active) {
    return {
      ok: false,
      status: 403,
      code: 'account_disabled',
      error: 'This account has been disabled by the store owner.',
    };
  }

  await pgQuery('UPDATE admin_users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [row.id]);
  const user = rowToAdminUser({ ...row, last_login_at: new Date() });
  const token = signAdminSessionToken({ uid: user.uid, email: user.email, role: user.role });
  return {
    ok: true,
    user,
    token,
    permissions: permissionsForRole(user.role),
  };
}

export async function verifyAdminSessionBearer(authHeader: string | null): Promise<{
  ok: boolean;
  uid: string;
  email: string;
  name?: string;
  role?: Role;
  emailVerified: boolean;
  reason?: string;
}> {
  const raw = String(authHeader || '').trim();
  if (!raw.startsWith('Bearer ')) {
    return { ok: false, uid: '', email: '', emailVerified: false, reason: 'missing_bearer_token' };
  }
  const token = raw.slice('Bearer '.length).trim();
  const sig = verifySessionTokenSignature(token);
  if (!sig.ok) {
    return { ok: false, uid: '', email: '', emailVerified: false, reason: sig.reason };
  }

  if (!isDatabaseConfigured()) {
    return { ok: false, uid: '', email: '', emailVerified: false, reason: 'admin_sdk_unavailable' };
  }

  try {
    const res = await pgQuery<DbAdminUserRow>('SELECT * FROM admin_users WHERE id = $1 LIMIT 1', [
      sig.payload.uid,
    ]);
    const row = res.rows[0];
    if (!row) {
      return { ok: false, uid: '', email: '', emailVerified: false, reason: 'user_not_found' };
    }
    if (!row.active) {
      return { ok: false, uid: row.id, email: row.email, emailVerified: true, reason: 'account_disabled' };
    }
    if (row.password_changed_at) {
      const changedAtSec = Math.floor(new Date(row.password_changed_at).getTime() / 1000);
      if (Number.isFinite(changedAtSec) && sig.payload.iat < changedAtSec) {
        return { ok: false, uid: row.id, email: row.email, emailVerified: true, reason: 'session_revoked' };
      }
    }
    if (!isRole(row.role)) {
      return { ok: false, uid: row.id, email: row.email, emailVerified: true, reason: 'invalid_role' };
    }
    return {
      ok: true,
      uid: row.id,
      email: normalizeEmail(row.email),
      name: row.name,
      role: row.role,
      emailVerified: true,
    };
  } catch {
    return { ok: false, uid: '', email: '', emailVerified: false, reason: 'admin_sdk_unavailable' };
  }
}

export async function listAllAdminUsers(): Promise<AdminUserRecord[]> {
  const res = await pgQuery<DbAdminUserRow>(
    'SELECT * FROM admin_users ORDER BY CASE WHEN role = \'owner\' THEN 0 ELSE 1 END, created_at ASC'
  );
  return res.rows.map(rowToAdminUser);
}

export async function createAdminUserAccount(
  input: { name: string; email: string; password: string; role: Role },
  actor: { uid: string; email: string }
): Promise<
  | { ok: true; user: AdminUserRecord }
  | { ok: false; status: 400 | 409; error: string }
> {
  const name = String(input.name || '').trim().slice(0, 80);
  const email = normalizeEmail(input.email);
  const password = String(input.password || '');
  const role = input.role;

  if (name.length < 2) {
    return { ok: false, status: 400, error: 'Enter a name (at least 2 characters).' };
  }
  if (!validateEmail(email)) {
    return { ok: false, status: 400, error: 'Enter a valid email address.' };
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) {
    return { ok: false, status: 400, error: pwErr };
  }
  if (!isRole(role)) {
    return { ok: false, status: 400, error: 'Choose a valid role.' };
  }

  const uid = `usr_${crypto.randomBytes(10).toString('hex')}`;
  const passwordHash = hashPassword(password);

  try {
    const res = await pgQuery<DbAdminUserRow>(
      `INSERT INTO admin_users (id, email, name, role, password_hash, active, created_by_email)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6)
       RETURNING *`,
      [uid, email, name, role, passwordHash, actor.email]
    );
    return { ok: true, user: rowToAdminUser(res.rows[0]) };
  } catch (err) {
    const pgCode = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (pgCode === '23505') {
      return { ok: false, status: 409, error: 'A user with this email already exists.' };
    }
    throw err;
  }
}

export async function updateAdminUserAccount(
  uid: string,
  patch: { name?: string; role?: Role; active?: boolean; password?: string },
  actor: { uid: string; email: string }
): Promise<
  | { ok: true; user: AdminUserRecord; before: AdminUserRecord }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  const existingRes = await pgQuery<DbAdminUserRow>('SELECT * FROM admin_users WHERE id = $1 LIMIT 1', [uid]);
  const existingRow = existingRes.rows[0];
  if (!existingRow) {
    return { ok: false, status: 404, error: 'User not found.' };
  }
  const before = rowToAdminUser(existingRow);

  if (uid === actor.uid && patch.active === false) {
    return { ok: false, status: 409, error: 'You cannot disable your own account.' };
  }
  if (uid === actor.uid && patch.role && patch.role !== 'owner') {
    return { ok: false, status: 409, error: 'You cannot remove your own Owner role.' };
  }

  let nextName = before.name;
  if (patch.name !== undefined) {
    const clean = String(patch.name).trim().slice(0, 80);
    if (clean.length < 2) return { ok: false, status: 400, error: 'Name must be at least 2 characters.' };
    nextName = clean;
  }

  let nextRole = before.role;
  if (patch.role !== undefined) {
    if (!isRole(patch.role)) return { ok: false, status: 400, error: 'Invalid role.' };
    nextRole = patch.role;
  }

  const nextActive = typeof patch.active === 'boolean' ? patch.active : before.active;

  let nextPasswordHash = existingRow.password_hash;
  let passwordWasUpdated = false;
  if (patch.password !== undefined) {
    const pwErr = validatePasswordStrength(patch.password);
    if (pwErr) return { ok: false, status: 400, error: pwErr };
    nextPasswordHash = hashPassword(patch.password);
    passwordWasUpdated = true;
  }

  // Prevent disabling/demoting the last active owner
  if (before.role === 'owner' && (nextRole !== 'owner' || !nextActive)) {
    const ownersRes = await pgQuery<{ total: string }>(
      "SELECT COUNT(*)::text AS total FROM admin_users WHERE role = 'owner' AND active = TRUE AND id <> $1",
      [uid]
    );
    if (Number(ownersRes.rows[0]?.total || 0) === 0) {
      return { ok: false, status: 409, error: 'At least one active Owner account must remain.' };
    }
  }

  const updatedRes = await pgQuery<DbAdminUserRow>(
    `UPDATE admin_users
     SET name = $2,
         role = $3,
         active = $4,
         password_hash = $5,
         password_changed_at = CASE WHEN $6::boolean THEN NOW() ELSE password_changed_at END,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [uid, nextName, nextRole, nextActive, nextPasswordHash, passwordWasUpdated]
  );

  return { ok: true, user: rowToAdminUser(updatedRes.rows[0]), before };
}

export async function deleteAdminUserAccount(
  uid: string,
  actor: { uid: string; email: string }
): Promise<
  | { ok: true; deleted: AdminUserRecord }
  | { ok: false; status: 404 | 409; error: string }
> {
  if (uid === actor.uid) {
    return { ok: false, status: 409, error: 'You cannot delete your own account.' };
  }
  const existingRes = await pgQuery<DbAdminUserRow>('SELECT * FROM admin_users WHERE id = $1 LIMIT 1', [uid]);
  const existingRow = existingRes.rows[0];
  if (!existingRow) {
    return { ok: false, status: 404, error: 'User not found.' };
  }
  const deleted = rowToAdminUser(existingRow);

  if (deleted.role === 'owner') {
    const ownersRes = await pgQuery<{ total: string }>(
      "SELECT COUNT(*)::text AS total FROM admin_users WHERE role = 'owner' AND active = TRUE AND id <> $1",
      [uid]
    );
    if (Number(ownersRes.rows[0]?.total || 0) === 0) {
      return { ok: false, status: 409, error: 'Cannot delete the only active Owner account.' };
    }
  }

  await pgQuery('DELETE FROM admin_users WHERE id = $1', [uid]);
  return { ok: true, deleted };
}

export async function changeOwnPassword(
  uid: string,
  currentPassword: string,
  newPassword: string
): Promise<{ ok: true } | { ok: false; status: 400 | 401 | 404; error: string }> {
  const pwErr = validatePasswordStrength(newPassword);
  if (pwErr) return { ok: false, status: 400, error: pwErr };

  const res = await pgQuery<DbAdminUserRow>('SELECT * FROM admin_users WHERE id = $1 LIMIT 1', [uid]);
  const row = res.rows[0];
  if (!row) return { ok: false, status: 404, error: 'Account not found.' };
  if (!verifyPassword(currentPassword, row.password_hash)) {
    return { ok: false, status: 401, error: 'Current password is incorrect.' };
  }

  const nextHash = hashPassword(newPassword);
  await pgQuery(
    'UPDATE admin_users SET password_hash = $2, password_changed_at = NOW(), updated_at = NOW() WHERE id = $1',
    [uid, nextHash]
  );
  return { ok: true };
}

export { ASSIGNABLE_ROLES };
