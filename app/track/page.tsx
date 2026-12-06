import type { Metadata } from 'next';
import { TrackRouteClient } from '../../src/components/TrackRouteClient';

export const metadata: Metadata = {
  title: 'Track Your Order | Desi Ghee',
  description: 'Track your Desi Ghee delivery status using your Order Number and phone number.',
  robots: {
    index: false,
    follow: false,
  },
};

export default async function TrackPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; phone?: string }>;
}) {
  const resolved = await searchParams;
  return (
    <TrackRouteClient
      queryOrder={resolved.order || ''}
      queryPhone={resolved.phone || ''}
    />
  );
}
