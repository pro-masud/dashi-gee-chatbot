import { NextResponse } from 'next/server';
import { getAuthSystemStatus } from '../../../../../src/lib/auth/customAuth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const status = await getAuthSystemStatus();
  return NextResponse.json(
    {
      ok: true,
      ...status,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
