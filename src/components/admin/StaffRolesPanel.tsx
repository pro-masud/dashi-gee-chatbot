'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, KeyRound, Loader2, Trash2, UserPlus } from 'lucide-react';
import { ROLE_LABELS, ROLES, type Role } from '../../lib/auth/permissions';
import { changeOwnAdminPassword } from '../../lib/clientAuth';
import { Card, EmptyState, PageHeader, StatusBadge } from './ui';

interface StaffRow {
  uid: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  createdByEmail: string;
  createdAtIso: string;
  lastLoginAtIso?: string | null;
}

export function StaffRolesPanel({ getIdToken }: { getIdToken: () => Promise<string> }) {
  const tokenRef = useRef(getIdToken);
  tokenRef.current = getIdToken;

  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [currentUid, setCurrentUid] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Add user form
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('call_agent');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  // Reset password inline modal/row
  const [resetTargetUid, setResetTargetUid] = useState<string | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resetBusy, setResetBusy] = useState(false);

  // Change own password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  const authedFetch = useCallback(async (url: string, init: RequestInit = {}) => {
    const token = await tokenRef.current();
    return fetch(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${token}`,
        'x-requested-with': 'DeshiGeeStorefront',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await authedFetch('/api/admin/staff');
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        staff?: StaffRow[];
        currentUid?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Could not load users (HTTP ${res.status}).`);
        return;
      }
      setStaff(data.staff || []);
      if (data.currentUid) setCurrentUid(data.currentUid);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error.');
    } finally {
      setLoading(false);
    }
  }, [authedFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setMsg('');
    try {
      const res = await authedFetch('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, role }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setMsg(data.error || 'Could not create user.');
        return;
      }
      setName('');
      setEmail('');
      setPassword('');
      setRole('call_agent');
      setMsg('User created! They can now sign in at /admin with this email & password.');
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not create user.');
    } finally {
      setSaving(false);
    }
  };

  const patch = async (uid: string, body: { role?: Role; active?: boolean; password?: string }) => {
    setMsg('');
    try {
      const res = await authedFetch('/api/admin/staff', {
        method: 'PATCH',
        body: JSON.stringify({ uid, ...body }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setMsg(data.error || 'Could not update user.');
        return false;
      }
      await load();
      return true;
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not update user.');
      return false;
    }
  };

  const handleResetPassword = async (e: FormEvent, uid: string) => {
    e.preventDefault();
    if (resetBusy) return;
    setResetBusy(true);
    try {
      const ok = await patch(uid, { password: resetPasswordVal });
      if (ok) {
        setResetTargetUid(null);
        setResetPasswordVal('');
        setMsg('Password updated successfully.');
      }
    } finally {
      setResetBusy(false);
    }
  };

  const handleDeleteUser = async (row: StaffRow) => {
    setMsg('');
    try {
      const res = await authedFetch(`/api/admin/staff?uid=${encodeURIComponent(row.uid)}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setMsg(data.error || 'Could not delete user.');
        return;
      }
      setMsg(`Deleted user ${row.email}.`);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not delete user.');
    }
  };

  const handleChangeOwnPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (pwBusy) return;
    setPwBusy(true);
    setPwMsg('');
    try {
      await changeOwnAdminPassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPwMsg('Your password has been updated.');
    } catch (err) {
      setPwMsg(err instanceof Error ? err.message : 'Could not update password.');
    } finally {
      setPwBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users & Roles"
        description="Create custom login accounts for your team, reset passwords, or adjust role permissions. All checks are enforced on the server."
      />

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card
          title="Add New User"
          description="Create an email + password login for any team member."
          className="lg:col-span-1"
        >
          <form onSubmit={add} className="space-y-4">
            <label className="block">
              <span className="block text-xs font-medium text-[#3F3328]">Full Name</span>
              <input
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rahim Uddin"
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-2 text-base sm:text-sm"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-[#3F3328]">Login Email</span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="off"
                placeholder="staff@deshigee.com"
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-2 text-base sm:text-sm"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-[#3F3328]">
                Initial Password (min 8 characters)
              </span>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-2 text-base sm:text-sm"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-[#3F3328]">Role</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-2 text-base sm:text-sm"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r].label}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-[11px] text-[#635647]">
                {ROLE_LABELS[role].description}
              </span>
            </label>
            <div className="flex flex-col gap-2">
              {msg && (
                <span role="status" className="text-xs font-medium text-[#8A5A17]">
                  {msg}
                </span>
              )}
              <button
                type="submit"
                disabled={saving || !email || !name || password.length < 8}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg bg-[#B47B2B] px-5 text-sm font-medium text-white hover:bg-[#96621B] disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UserPlus className="h-4 w-4" />
                )}
                <span>Create User</span>
              </button>
            </div>
          </form>
        </Card>

        <Card
          title="All Accounts"
          description={`${staff.length} registered account${staff.length === 1 ? '' : 's'}`}
          className="lg:col-span-2"
          bodyClassName="p-0"
        >
          {loading && staff.length === 0 ? (
            <div className="flex items-center gap-2 p-5 text-sm text-[#635647]">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : staff.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No users yet"
                description="Add a call agent, delivery manager, accountant, or co-owner."
              />
            </div>
          ) : (
            <ul className="divide-y divide-[rgba(30,23,16,0.06)]">
              {staff.map((s) => {
                const isSelf = s.uid === currentUid;
                return (
                  <li key={s.uid} className="space-y-3 px-5 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#1E1710]">
                          {s.name}{' '}
                          {isSelf && (
                            <span className="ml-1 rounded bg-[#F2ECE1] px-1.5 py-0.5 text-[10px] font-medium text-[#8A5A17]">
                              You
                            </span>
                          )}
                        </p>
                        <p className="truncate text-xs text-[#635647]">{s.email}</p>
                        <p className="text-[11px] text-[#8B7E6F]">
                          Added by {s.createdByEmail || 'setup'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge
                          status={s.active ? 'verified' : 'cancelled'}
                          label={s.active ? 'Active' : 'Disabled'}
                        />
                        <select
                          value={s.role}
                          disabled={isSelf}
                          onChange={(e) => void patch(s.uid, { role: e.target.value as Role })}
                          aria-label={`Role for ${s.email}`}
                          className="rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-2.5 py-1.5 text-xs disabled:opacity-60"
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r].label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            setResetTargetUid(resetTargetUid === s.uid ? null : s.uid);
                            setResetPasswordVal('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[rgba(30,23,16,0.16)] px-2.5 py-1.5 text-xs font-medium hover:bg-[#F4EFE6]"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          <span>Reset PW</span>
                        </button>
                        {!isSelf && (
                          <>
                            <button
                              type="button"
                              onClick={() => void patch(s.uid, { active: !s.active })}
                              className="rounded-lg border border-[rgba(30,23,16,0.16)] px-3 py-1.5 text-xs font-medium hover:bg-[#F4EFE6]"
                            >
                              {s.active ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteUser(s)}
                              aria-label={`Delete ${s.email}`}
                              className="inline-flex items-center rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {resetTargetUid === s.uid && (
                      <form
                        onSubmit={(e) => void handleResetPassword(e, s.uid)}
                        className="flex flex-wrap items-center gap-2 rounded-lg bg-[#FAF7F2] p-3"
                      >
                        <input
                          type="password"
                          required
                          minLength={8}
                          value={resetPasswordVal}
                          onChange={(e) => setResetPasswordVal(e.target.value)}
                          placeholder="New password (min 8 chars)"
                          autoComplete="new-password"
                          className="min-w-[200px] flex-1 rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={resetBusy || resetPasswordVal.length < 8}
                          className="rounded-lg bg-[#1E1710] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#35291E] disabled:opacity-50"
                        >
                          {resetBusy ? 'Saving…' : 'Set Password'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setResetTargetUid(null)}
                          className="rounded-lg border border-[rgba(30,23,16,0.16)] px-3 py-1.5 text-xs text-[#635647]"
                        >
                          Cancel
                        </button>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Change Your Password" description="Update the password for your current session account.">
          <form onSubmit={handleChangeOwnPassword} className="space-y-3">
            <label className="block">
              <span className="block text-xs font-medium text-[#3F3328]">Current Password</span>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-2 text-sm"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-[#3F3328]">New Password (min 8 characters)</span>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 py-2 text-sm"
              />
            </label>
            <div className="flex items-center justify-between gap-3 pt-1">
              <span role="status" className="text-xs font-medium text-[#8A5A17]">
                {pwMsg}
              </span>
              <button
                type="submit"
                disabled={pwBusy || !currentPassword || newPassword.length < 8}
                className="rounded-lg bg-[#1E1710] px-4 py-2 text-xs font-medium text-white hover:bg-[#35291E] disabled:opacity-50"
              >
                {pwBusy ? 'Updating…' : 'Update Password'}
              </button>
            </div>
          </form>
        </Card>

        <Card title="What each role can do">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {ROLES.map((r) => (
              <div
                key={r}
                className="rounded-xl border border-[rgba(30,23,16,0.08)] bg-[#FAF7F2] p-3.5"
              >
                <p className="text-sm font-semibold text-[#1E1710]">{ROLE_LABELS[r].label}</p>
                <p className="mt-1 text-xs leading-relaxed text-[#635647]">
                  {ROLE_LABELS[r].description}
                </p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
