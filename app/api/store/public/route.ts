import { NextResponse } from 'next/server';
import { fetchStorefrontBootstrap } from '../../../../src/lib/server/storefrontBootstrap';

export const dynamic = 'force-dynamic';

/**
 * GET /api/store/public — public storefront settings & approved reviews from PostgreSQL.
 * Backed by single-query SWR cache so storefront visitors never wait on uncached DB hits.
 */
export async function GET() {
  const payload = await fetchStorefrontBootstrap({ timeoutMs: 2500 });
  return NextResponse.json(
    {
      ok: true,
      source: payload.source,
      settings: payload.settings,
      reviews: payload.reviews,
    },
    {
      headers: {
        'Cache-Control':
          payload.source === 'postgres'
            ? 'public, max-age=15, s-maxage=30, stale-while-revalidate=120'
            : 'no-store',
      },
    }
  );
}
