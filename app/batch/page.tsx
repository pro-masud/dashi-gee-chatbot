import type { Metadata } from 'next';
import { BatchRouteClient } from '../../src/components/BatchRouteClient';

export const metadata: Metadata = {
  title: 'Batch Verification | Desi Ghee',
  description:
    'Verify your Desi Ghee jar batch code, production date, and Pabna bilona craft transparency.',
  alternates: {
    canonical: '/batch',
  },
};

export default async function BatchPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  const resolved = await searchParams;
  return <BatchRouteClient queryCode={resolved.code || ''} />;
}
