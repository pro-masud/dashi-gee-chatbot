'use client';

import dynamic from 'next/dynamic';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Loader2, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import type { Permission } from '../../lib/auth/permissions';
import type { StoreSettingsDoc } from '../../lib/storeTypes';
import {
  clearAdminSession,
  fetchAdminAuthStatus,
  loginAdminWithPassword,
  setupFirstOwnerAccount,
  subscribeToAdminSession,
  verifyAdminSessionWithPermissions,
  type AdminAuthStatusResponse,
  type AdminSessionUser,
} from '../../lib/clientAuth';
import { WorkspaceShellSkeleton } from './ui';

/**
 * Lazy-loaded ONLY after the user passes server-verified authentication.
 * Unauthenticated visitors to /admin never download the dashboard JS bundles or sub-panels.
 */
const LazyAdminDashboardView = dynamic(
  () => import('../AdminDashboardView').then((mod) => mod.AdminDashboardView),
  {
    ssr: false,
    loading: () => <WorkspaceShellSkeleton />,
  }
);

interface AdminAuthGateProps {
  settings: StoreSettingsDoc;
  onSettingsUpdated: (next: StoreSettingsDoc) => void;
  onBackHome: () => void;
}

const INPUT_CLASS =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15';

export function AdminAuthGate({
  settings,
  onSettingsUpdated,
  onBackHome,
}: AdminAuthGateProps) {
  const [verifiedUser, setVerifiedUser] = useState<AdminSessionUser | null>(null);
  const [verifiedPermissions, setVerifiedPermissions] = useState<Permission[] | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authStatus, setAuthStatus] = useState<AdminAuthStatusResponse | null>(null);

  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginAccessCode, setLoginAccessCode] = useState('');

  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');
  const [setupKey, setSetupKey] = useState('');

  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState('');

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await fetchAdminAuthStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({
        ok: false,
        databaseConfigured: false,
        databaseReachable: false,
        needsSetup: false,
        accessCodeRequired: false,
        setupKeyRequired: false,
      });
    }
  }, []);

  useEffect(() => {
    let active = true;
    void refreshAuthStatus();
    const unsub = subscribeToAdminSession(async (candidate) => {
      if (!active) return;
      if (!candidate) {
        setVerifiedUser(null);
        setVerifiedPermissions(null);
        setAuthReady(true);
        return;
      }
      // Freshly logged-in or newly created owner sessions already carry server-issued permissions.
      if (candidate.permissions.length > 0) {
        setVerifiedUser(candidate);
        setVerifiedPermissions(candidate.permissions);
        setAuthReady(true);
        return;
      }
      const { ok, permissions } = await verifyAdminSessionWithPermissions(candidate);
      if (!active) return;
      if (!ok) {
        clearAdminSession();
        setVerifiedUser(null);
        setVerifiedPermissions(null);
        setAuthReady(true);
        return;
      }
      setVerifiedUser(candidate);
      setVerifiedPermissions(permissions);
      setAuthReady(true);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [refreshAuthStatus]);

  const handlePasswordLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError('');
    setAuthSubmitting(true);
    try {
      const user = await loginAdminWithPassword({
        email: loginEmail.trim(),
        password: loginPassword,
        ...(authStatus?.accessCodeRequired ? { accessCode: loginAccessCode } : {}),
      });
      setLoginPassword('');
      setLoginAccessCode('');
      setVerifiedPermissions(user.permissions.length > 0 ? user.permissions : null);
      setVerifiedUser(user);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Login failed. Check your credentials.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleFirstOwnerSetup = async (e: FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError('');
    if (setupPassword.length < 8) {
      setAuthError('Password must be at least 8 characters long.');
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const user = await setupFirstOwnerAccount({
        name: setupName.trim(),
        email: setupEmail.trim(),
        password: setupPassword,
        ...(authStatus?.setupKeyRequired ? { setupKey } : {}),
      });
      setSetupPassword('');
      setSetupConfirmPassword('');
      setSetupKey('');
      setAuthStatus({
        ok: true,
        databaseConfigured: true,
        databaseReachable: true,
        needsSetup: false,
        accessCodeRequired: authStatus?.accessCodeRequired === true,
        setupKeyRequired: false,
      });
      setVerifiedPermissions(user.permissions.length > 0 ? user.permissions : null);
      setVerifiedUser(user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not create owner account.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  if (verifiedUser) {
    return (
      <LazyAdminDashboardView
        settings={settings}
        onSettingsUpdated={onSettingsUpdated}
        onBackHome={onBackHome}
        initialUser={verifiedUser}
        initialPermissions={verifiedPermissions}
      />
    );
  }

  if (!authReady || authStatus === null) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600/10 text-emerald-700">
              <Loader2 className="h-5 w-5 animate-spin" aria-label="Checking session" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">Desi Ghee Admin</p>
              <p className="text-xs text-slate-500">Verifying workspace status…</p>
            </div>
          </div>
          <div className="mt-6 space-y-3">
            <div className="h-9 w-full rounded-lg bg-slate-100" />
            <div className="h-9 w-full rounded-lg bg-slate-100" />
            <div className="h-10 w-full rounded-lg bg-emerald-600/15" />
          </div>
        </div>
      </main>
    );
  }

  const dbMissing = !authStatus.databaseConfigured;
  const dbUnreachable = authStatus.databaseConfigured && !authStatus.databaseReachable;
  const needsFirstSetup = authStatus.databaseReachable && authStatus.needsSetup;

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-slate-50 px-4 py-12 text-slate-900">
      <div className="w-full max-w-[420px]">
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 font-mono text-xs font-semibold text-white">
              DG
            </span>
            <div>
              <p className="text-sm font-semibold leading-tight text-slate-900">Desi Ghee</p>
              <p className="text-xs text-slate-500">Operations Console</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Storefront</span>
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-7">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <h1 className="text-lg font-semibold tracking-tight text-slate-900">
              {dbMissing || dbUnreachable
                ? 'PostgreSQL Setup Required'
                : needsFirstSetup
                  ? 'Create Owner Account'
                  : 'Sign in to Admin'}
            </h1>
          </div>

          {dbMissing ? (
            <div className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
              <p>
                Connect your PostgreSQL database to enable owner sign-in, staff roles, and live
                order storage.
              </p>
              <ol className="list-decimal space-y-2 pl-5 text-xs text-slate-600">
                <li>
                  Create a free PostgreSQL database on <strong>neon.tech</strong> or{' '}
                  <strong>supabase.com</strong> and copy your connection string.
                </li>
                <li>
                  Open AI Studio <strong>Settings → Secrets</strong> and add{' '}
                  <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">
                    DATABASE_URL
                  </code>
                  .
                </li>
                <li>Click Refresh Connection Status below — tables are created automatically.</li>
              </ol>
              <button
                type="button"
                onClick={() => void refreshAuthStatus()}
                className="mt-4 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-700"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Refresh Connection Status</span>
              </button>
            </div>
          ) : dbUnreachable ? (
            <div className="mt-4 space-y-3 text-sm text-slate-600">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                Could not reach PostgreSQL. Verify your <code className="font-mono">DATABASE_URL</code>{' '}
                secret in Settings → Secrets and try again.
              </div>
              <button
                type="button"
                onClick={() => void refreshAuthStatus()}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-700"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Retry Connection</span>
              </button>
            </div>
          ) : needsFirstSetup ? (
            <>
              <p className="mt-3 text-xs leading-relaxed text-slate-500">
                PostgreSQL is connected. Create your primary <strong>Owner</strong> account once.
                Public registration locks permanently immediately after setup.
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                >
                  {authError}
                </div>
              )}

              <form onSubmit={handleFirstOwnerSetup} className="mt-5 space-y-3.5">
                <label className="block">
                  <span className="block text-xs font-medium text-slate-700">Full Name</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    placeholder="Store Owner"
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-slate-700">Email Address</span>
                  <input
                    type="email"
                    required
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                    placeholder="owner@example.com"
                    autoComplete="email"
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-slate-700">
                    Password (min 8 characters)
                  </span>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    autoComplete="new-password"
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-slate-700">Confirm Password</span>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={setupConfirmPassword}
                    onChange={(e) => setSetupConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    className={INPUT_CLASS}
                  />
                </label>
                {authStatus.setupKeyRequired && (
                  <label className="block">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                      <KeyRound className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Owner Setup Key</span>
                    </span>
                    <input
                      type="password"
                      required
                      value={setupKey}
                      onChange={(e) => setSetupKey(e.target.value)}
                      autoComplete="off"
                      placeholder="Enter ADMIN_SETUP_KEY"
                      className={INPUT_CLASS}
                    />
                  </label>
                )}
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                >
                  {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Create Owner Account &amp; Enter Dashboard</span>
                </button>
              </form>
            </>
          ) : (
            <>
              <p className="mt-3 text-xs leading-relaxed text-slate-500">
                Authorized staff only. Sign in with your verified account to manage orders,
                inventory, and storefront settings.
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                >
                  {authError}
                </div>
              )}

              <form onSubmit={handlePasswordLogin} className="mt-5 space-y-3.5">
                <label className="block">
                  <span className="block text-xs font-medium text-slate-700">Email Address</span>
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="admin@desighee.com"
                    autoComplete="email"
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-slate-700">Password</span>
                  <input
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    autoComplete="current-password"
                    className={INPUT_CLASS}
                  />
                </label>
                {authStatus.accessCodeRequired && (
                  <label className="block">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                      <KeyRound className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Admin Access Passcode</span>
                    </span>
                    <input
                      type="password"
                      required
                      value={loginAccessCode}
                      onChange={(e) => setLoginAccessCode(e.target.value)}
                      autoComplete="off"
                      placeholder="Enter secret access code"
                      className={INPUT_CLASS}
                    />
                  </label>
                )}
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                >
                  {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Sign In to Admin Panel</span>
                </button>
              </form>

              <div className="mt-5 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span>
                  Public signup is closed. Dashboard tools load only after server-verified sign-in.
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
