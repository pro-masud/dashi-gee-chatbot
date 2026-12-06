import { NextResponse } from 'next/server';
import { isDatabaseConfigured } from '../../../../src/lib/db/postgres';
import { runAdminDbTask } from '../../../../src/lib/firebaseAdmin';
import {
  DEFAULT_STORE_SETTINGS,
  type ReviewRecord,
  type StoreSettingsDoc,
} from '../../../../src/lib/storeTypes';

export const dynamic = 'force-dynamic';

/**
 * GET /api/store/public — public storefront settings & approved reviews from PostgreSQL.
 * Gracefully falls back to defaults when DATABASE_URL is not configured yet so the storefront
 * remains usable during initial setup.
 */
export async function GET() {
  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      {
        ok: true,
        source: 'default_fallback',
        settings: DEFAULT_STORE_SETTINGS,
        reviews: [],
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const result = await runAdminDbTask(async (db) => {
      const [settingsSnap, reviewsSnap] = await Promise.all([
        db.collection('store_settings').doc('main').get(),
        db
          .collection('reviews')
          .where('status', '==', 'approved')
          .orderBy('createdAt', 'desc')
          .limit(100)
          .get(),
      ]);

      const settings: StoreSettingsDoc = settingsSnap.exists
        ? { ...DEFAULT_STORE_SETTINGS, ...(settingsSnap.data() as Partial<StoreSettingsDoc>) }
        : DEFAULT_STORE_SETTINGS;
      if (
        typeof settings.productNameEn === 'string' &&
        /\b(?:deshi\s+gee|desi\s+ghe)\b/i.test(settings.productNameEn)
      ) {
        settings.productNameEn = settings.productNameEn.replace(
          /\b(?:Deshi\s+Gee|Desi\s+Ghe)\b/gi,
          'Desi Ghee'
        );
      }

      const reviews: ReviewRecord[] = reviewsSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<ReviewRecord, 'id'>),
      }));

      return { settings, reviews };
    }, 4500);

    return NextResponse.json(
      {
        ok: true,
        source: 'postgres',
        ...result,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      {
        ok: true,
        source: 'default_fallback',
        settings: DEFAULT_STORE_SETTINGS,
        reviews: [],
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
