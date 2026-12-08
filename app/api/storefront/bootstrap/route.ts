import { NextResponse } from 'next/server';
import { fetchStorefrontBootstrap } from '../../../../src/lib/server/storefrontBootstrap';

export const dynamic = 'force-dynamic';

/**
 * GET /api/storefront/bootstrap
 * Consolidated public storefront payload (settings, approved reviews, CMS, packages,
 * chatbot UI config, public tracking IDs) served from a single SWR-cached SQL query.
 */
export async function GET() {
  const payload = await fetchStorefrontBootstrap({ timeoutMs: 2500 });
  return NextResponse.json(
    {
      ok: true,
      ...payload,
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
