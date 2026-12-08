'use client';

import type { Permission, Role } from './auth/permissions';

export interface AdminSessionUser {
  uid: string;
  email: string;
  displayName: string;
  role: Role;
  permissions: Permission[];
  emailVerified: boolean;
  getIdToken: () => Promise<string>;
}

export interface AdminAuthStatusResponse {
  ok: boolean;
  databaseConfigured: boolean;
  databaseReachable: boolean;
  needsSetup: boolean;
  accessCodeRequired: boolean;
  setupKeyRequired: boolean;
}

interface StoredSessionState {
  token: string;
  user: AdminSessionUser;
}

// Held strictly in JS/React memory (never persisted in localStorage or sessionStorage).
let activeSession: StoredSessionState | null = null;
const listeners = new Set<(user: AdminSessionUser | null) => void>();

function notifyListeners(): void {
  const current = activeSession ? activeSession.user : null;
  for (const listener of listeners) {
    try {
      listener(current);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getAdminSessionToken(): string {
  return activeSession?.token || '';
}

export function getAdminSessionUser(): AdminSessionUser | null {
  return activeSession?.user || null;
}

export function setAdminSession(input: {
  token: string;
  user: {
    uid: string;
    email: string;
    name?: string;
    role: Role;
    permissions?: Permission[];
  };
}): AdminSessionUser {
  const token = String(input.token || '').trim();
  const sessionUser: AdminSessionUser = {
    uid: input.user.uid,
    email: input.user.email,
    displayName: input.user.name || input.user.email.split('@')[0] || 'Admin',
    role: input.user.role,
    permissions: Array.isArray(input.user.permissions) ? input.user.permissions : [],
    emailVerified: true,
    getIdToken: async () => activeSession?.token || token,
  };
  activeSession = { token, user: sessionUser };
  notifyListeners();
  return sessionUser;
}

export function clearAdminSession(): void {
  activeSession = null;
  notifyListeners();
}

export function subscribeToAdminSession(
  cb: (user: AdminSessionUser | null) => void
): () => void {
  listeners.add(cb);
  cb(activeSession ? activeSession.user : null);
  return () => {
    listeners.delete(cb);
  };
}

export async function fetchAdminAuthStatus(): Promise<AdminAuthStatusResponse> {
  const res = await fetch('/api/admin/auth/status', {
    method: 'GET',
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as Partial<AdminAuthStatusResponse>;
  return {
    ok: res.ok && data.ok === true,
    databaseConfigured: data.databaseConfigured === true,
    databaseReachable: data.databaseReachable === true,
    needsSetup: data.needsSetup === true,
    accessCodeRequired: data.accessCodeRequired === true,
    setupKeyRequired: data.setupKeyRequired === true,
  };
}

export async function verifyAdminSessionWithPermissions(
  user: AdminSessionUser | null
): Promise<{ ok: boolean; permissions: Permission[] | null }> {
  if (!user) return { ok: false, permissions: null };
  try {
    const token = await user.getIdToken();
    if (!token) return { ok: false, permissions: null };
    const res = await fetch('/api/admin/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) return { ok: false, permissions: null };
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      permissions?: Permission[];
    };
    if (data.ok !== true) return { ok: false, permissions: null };
    const permissions = Array.isArray(data.permissions)
      ? data.permissions
      : user.permissions.length > 0
        ? user.permissions
        : null;
    return { ok: true, permissions };
  } catch {
    return { ok: false, permissions: null };
  }
}

export async function verifyAdminSessionWithServer(
  user: AdminSessionUser | null
): Promise<boolean> {
  const result = await verifyAdminSessionWithPermissions(user);
  return result.ok;
}

export async function setupFirstOwnerAccount(input: {
  name: string;
  email: string;
  password: string;
  setupKey?: string;
}): Promise<AdminSessionUser> {
  const res = await fetch('/api/admin/auth/setup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
    },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    token?: string;
    user?: { uid: string; email: string; name?: string; role: Role };
    permissions?: Permission[];
  };
  if (!res.ok || !data.ok || !data.token || !data.user) {
    throw new Error(data.error || 'Could not create owner account.');
  }
  return setAdminSession({
    token: data.token,
    user: { ...data.user, permissions: data.permissions || [] },
  });
}

export async function loginAdminWithPassword(input: {
  email: string;
  password: string;
  accessCode?: string;
}): Promise<AdminSessionUser> {
  const res = await fetch('/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
    },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    token?: string;
    user?: { uid: string; email: string; name?: string; role: Role };
    permissions?: Permission[];
  };
  if (!res.ok || !data.ok || !data.token || !data.user) {
    throw new Error(data.error || 'Invalid email or password.');
  }
  return setAdminSession({
    token: data.token,
    user: { ...data.user, permissions: data.permissions || [] },
  });
}

export async function changeOwnAdminPassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  const token = getAdminSessionToken();
  if (!token) throw new Error('You must be signed in to change your password.');
  const res = await fetch('/api/admin/auth/change-password', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'DeshiGeeStorefront',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not update password.');
  }
}

export async function authedAdminFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = getAdminSessionToken();
  const headers: Record<string, string> = {
    'x-requested-with': 'DeshiGeeStorefront',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(url, {
    ...init,
    headers,
    cache: 'no-store',
  });
}
