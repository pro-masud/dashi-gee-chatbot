'use client';

import dynamic from 'next/dynamic';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Loader2, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import type { StoreSettingsDoc } from '../../lib/storeTypes';
import {
  clearAdminSession,
  fetchAdminAuthStatus,
  loginAdminWithPassword,
  setupFirstOwnerAccount,
  subscribeToAdminSession,
  verifyAdminSessionWithServer,
  type AdminAuthStatusResponse,
  type AdminSessionUser,
} from '../../lib/clientAuth';

/**
 * Lazy-loaded ONLY after the user passes server-verified authentication.
 * Unauthenticated visitors to /admin never download the dashboard JS bundles or sub-panels.
 */
const LazyAdminDashboardView = dynamic(
  () => import('../AdminDashboardView').then((mod) => mod.AdminDashboardView),
  {
    ssr: false,
    loading: () => (
      <main className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-[#B47B2B]" />
          <p className="text-sm font-medium text-[#4C4034]">Loading secure workspace…</p>
        </div>
      </main>
    ),
  }
);

interface AdminAuthGateProps {
  settings: StoreSettingsDoc;
  onSettingsUpdated: (next: StoreSettingsDoc) => void;
  onBackHome: () => void;
}

export function AdminAuthGate({
  settings,
  onSettingsUpdated,
  onBackHome,
}: AdminAuthGateProps) {
  const [verifiedUser, setVerifiedUser] = useState<AdminSessionUser | null>(null);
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
        setAuthReady(true);
        return;
      }
      const ok = await verifyAdminSessionWithServer(candidate);
      if (!active) return;
      if (!ok) {
        clearAdminSession();
        setVerifiedUser(null);
        setAuthReady(true);
        return;
      }
      setVerifiedUser(candidate);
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
      />
    );
  }

  if (!authReady || authStatus === null) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-4">
        <Loader2 className="h-7 w-7 animate-spin text-[#B47B2B]" aria-label="Checking session" />
      </main>
    );
  }

  const dbMissing = !authStatus.databaseConfigured;
  const dbUnreachable = authStatus.databaseConfigured && !authStatus.databaseReachable;
  const needsFirstSetup = authStatus.databaseReachable && authStatus.needsSetup;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-[rgba(30,23,16,0.12)] bg-white p-8 shadow-sm">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#1E1710] text-[#E6B86A]">
          <ShieldCheck className="h-6 w-6" />
        </div>

        <h1 className="font-display mt-4 text-2xl font-semibold text-[#1E1710]">
          {dbMissing || dbUnreachable
            ? 'PostgreSQL Setup Required'
            : needsFirstSetup
              ? 'Create Owner Account'
              : 'Deshi Gee Admin Login'}
        </h1>

        {dbMissing ? (
          <div className="mt-4 space-y-3 text-sm leading-relaxed text-[#4C4034]">
            <p>
              Connect your PostgreSQL database to enable owner sign-in, staff roles, and live
              order storage.
            </p>
            <ol className="list-decimal space-y-2 pl-5 text-xs text-[#635647]">
              <li>
                Create a free PostgreSQL database on <strong>neon.tech</strong> or{' '}
                <strong>supabase.com</strong> and copy your connection string.
              </li>
              <li>
                Open AI Studio <strong>Settings → Secrets</strong> and add{' '}
                <code className="rounded bg-[#F2ECE1] px-1.5 py-0.5 font-mono text-[#1E1710]">
                  DATABASE_URL
                </code>
                .
              </li>
              <li>Click Refresh Connection Status below — tables are created automatically.</li>
            </ol>
            <button
              type="button"
              onClick={() => void refreshAuthStatus()}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E]"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Refresh Connection Status</span>
            </button>
          </div>
        ) : dbUnreachable ? (
          <div className="mt-4 space-y-3 text-sm text-[#4C4034]">
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              Could not reach PostgreSQL. Verify your <code className="font-mono">DATABASE_URL</code>{' '}
              secret in Settings → Secrets and try again.
            </div>
            <button
              type="button"
              onClick={() => void refreshAuthStatus()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E]"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry Connection</span>
            </button>
          </div>
        ) : needsFirstSetup ? (
          <>
            <p className="mt-2 text-sm leading-relaxed text-[#635647]">
              PostgreSQL is connected. Create your primary <strong>Owner</strong> account once.
              Public registration locks permanently immediately after setup.
            </p>

            {authError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800"
              >
                {authError}
              </div>
            )}

            <form onSubmit={handleFirstOwnerSetup} className="mt-5 space-y-4">
              <label className="block">
                <span className="block text-xs font-medium text-[#3F3328]">Full Name</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="Store Owner"
                  className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                />
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-[#3F3328]">Email Address</span>
                <input
                  type="email"
                  required
                  value={setupEmail}
                  onChange={(e) => setSetupEmail(e.target.value)}
                  placeholder="owner@example.com"
                  autoComplete="email"
                  className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                />
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-[#3F3328]">
                  Password (min 8 characters)
                </span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  autoComplete="new-password"
                  className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                />
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-[#3F3328]">Confirm Password</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={setupConfirmPassword}
                  onChange={(e) => setSetupConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                />
              </label>
              {authStatus.setupKeyRequired && (
                <label className="block">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[#3F3328]">
                    <KeyRound className="h-3.5 w-3.5 text-[#B47B2B]" />
                    <span>Owner Setup Key</span>
                  </span>
                  <input
                    type="password"
                    required
                    value={setupKey}
                    onChange={(e) => setSetupKey(e.target.value)}
                    autoComplete="off"
                    placeholder="Enter ADMIN_SETUP_KEY"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
              )}
              <button
                type="submit"
                disabled={authSubmitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E] disabled:opacity-50"
              >
                {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Create Owner Account &amp; Enter Dashboard</span>
              </button>
            </form>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-[#635647]">
              Authorized staff only. Sign in with your verified account to access the dashboard.
            </p>

            {authError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800"
              >
                {authError}
              </div>
            )}

            <form onSubmit={handlePasswordLogin} className="mt-5 space-y-4">
              <label className="block">
                <span className="block text-xs font-medium text-[#3F3328]">Email Address</span>
                <input
                  type="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="admin@deshigee.com"
                  autoComplete="email"
                  className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                />
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-[#3F3328]">Password</span>
                <input
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  autoComplete="current-password"
                  className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                />
              </label>
              {authStatus.accessCodeRequired && (
                <label className="block">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[#3F3328]">
                    <KeyRound className="h-3.5 w-3.5 text-[#B47B2B]" />
                    <span>Admin Access Passcode</span>
                  </span>
                  <input
                    type="password"
                    required
                    value={loginAccessCode}
                    onChange={(e) => setLoginAccessCode(e.target.value)}
                    autoComplete="off"
                    placeholder="Enter secret access code"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
              )}
              <button
                type="submit"
                disabled={authSubmitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E] disabled:opacity-50"
              >
                {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Sign In to Admin Panel</span>
              </button>
            </form>

            <div className="mt-5 flex items-start gap-2 rounded-lg border border-[rgba(30,23,16,0.08)] bg-[#FAF7F2] px-3 py-2.5 text-xs text-[#635647]">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B47B2B]" />
              <span>
                Public signup is closed. Dashboard tools load only after server-verified sign-in.
              </span>
            </div>
          </>
        )}

        <button
          type="button"
          onClick={onBackHome}
          className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.14)] px-4 py-2.5 text-xs font-medium text-[#4C4034] hover:bg-[#FAF7F2]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Storefront</span>
        </button>
      </div>
    </main>
  );
}
