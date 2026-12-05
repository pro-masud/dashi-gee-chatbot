'use client';

import { useRouter } from 'next/navigation';
import { AdminAuthGate } from '../../src/components/admin/AdminAuthGate';
import { useStorefront } from '../../src/components/StorefrontProvider';

export default function AdminPage() {
  const { settings, setSettings } = useStorefront();
  const router = useRouter();

  return (
    <AdminAuthGate
      settings={settings}
      onSettingsUpdated={(next) => setSettings(next)}
      onBackHome={() => router.push('/')}
    />
  );
}
