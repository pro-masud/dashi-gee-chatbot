import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  STOREFRONT_BOOTSTRAP_SQL,
  assembleStorefrontBootstrap,
  buildDefaultStorefrontBootstrap,
  hydrateChatbotConfigFromBootstrap,
  type RawAppDocumentRow,
} from '../src/lib/server/storefrontBootstrap';
import { hasConfiguredTrackingIds } from '../src/lib/storefrontBootstrapTypes';
import { SCHEMA_READY_CHECK_SQL, buildBatchSchemaSql } from '../src/lib/db/postgres';

describe('Performance Bootstrap & Schema Fast-Path', () => {
  it('SCHEMA_READY_CHECK_SQL verifies all required tables and password_changed_at column in one read query', () => {
    assert.match(SCHEMA_READY_CHECK_SQL, /to_regclass\('public\.admin_users'\)/);
    assert.match(SCHEMA_READY_CHECK_SQL, /to_regclass\('public\.orders'\)/);
    assert.match(SCHEMA_READY_CHECK_SQL, /to_regclass\('public\.app_documents'\)/);
    assert.match(SCHEMA_READY_CHECK_SQL, /column_name\s*=\s*'password_changed_at'/);
  });

  it('buildBatchSchemaSql batches all idempotent DDL statements together', () => {
    const sql = buildBatchSchemaSql();
    assert.match(sql, /CREATE TABLE IF NOT EXISTS admin_users/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS orders/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS app_documents/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS password_changed_at/);
  });

  it('STOREFRONT_BOOTSTRAP_SQL fetches all public storefront collections in a single SQL query', () => {
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /collection = 'store_settings'/);
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /collection = 'cms'/);
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /collection = 'packages'/);
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /collection = 'chatbot_config'/);
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /collection = 'integrations'/);
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /collection = 'reviews'/);
    assert.match(STOREFRONT_BOOTSTRAP_SQL, /data->>'status' = 'approved'/);
  });

  it('assembleStorefrontBootstrap projects public-safe data and strips secrets/COGS/unapproved reviews', () => {
    const rows: RawAppDocumentRow[] = [
      {
        collection: 'store_settings',
        doc_id: 'main',
        data: {
          productNameEn: 'Deshi Gee Pure Cow Ghee',
          price500g: 700,
          price1kg: 1350,
          stock500g: 45,
          stock1kg: 22,
          insideDhakaFee: 60,
          outsideDhakaFee: 120,
        },
      },
      {
        collection: 'packages',
        doc_id: '1kg',
        data: {
          regularPrice: 1500,
          cogs: 920,
          stock: 22,
          badge: 'Best Seller',
          enabled: true,
          isDefault: true,
          description: 'Family jar',
        },
      },
      {
        collection: 'packages',
        doc_id: '500g',
        data: {
          regularPrice: 750,
          cogs: 460,
          stock: 45,
          enabled: true,
        },
      },
      {
        collection: 'integrations',
        doc_id: 'marketing',
        data: {
          pixelId: '123456789012345',
          ga4Id: 'G-TEST12345',
          gtmId: '',
          googleAdsId: '',
          capiEnabled: true,
          capiTokenEnc: 'SUPER_SECRET_ENCRYPTED_TOKEN',
          testEventCode: 'TEST9999',
        },
      },
      {
        collection: 'chatbot_config',
        doc_id: 'published',
        data: {
          enabled: true,
          botName: 'Surmi',
          welcomeMessageBn: 'স্বাগতম Deshi Gee তে!',
          systemPrompt: 'INTERNAL_SECRET_SYSTEM_PROMPT',
          defaultLanguage: 'bn',
          quickQuestionsBn: ['দাম কত?', 'ডেলিভারি চার্জ কত?'],
        },
      },
      {
        collection: 'reviews',
        doc_id: 'rev_older',
        data: {
          status: 'approved',
          customerName: 'Older Buyer',
          district: 'Dhaka',
          rating: 5,
          comment: 'Very good ghee',
          createdAt: '2026-01-01T10:00:00.000Z',
        },
      },
      {
        collection: 'reviews',
        doc_id: 'rev_newer',
        data: {
          status: 'approved',
          customerName: 'Newer Buyer',
          district: 'Pabna',
          rating: 5,
          comment: 'Authentic aroma',
          createdAt: '2026-06-15T10:00:00.000Z',
        },
      },
      {
        collection: 'reviews',
        doc_id: 'rev_pending',
        data: {
          status: 'pending',
          customerName: 'Unapproved User',
          district: 'Dhaka',
          rating: 1,
          comment: 'Should not appear',
          createdAt: '2026-07-01T10:00:00.000Z',
        },
      },
    ];

    const boot = assembleStorefrontBootstrap(rows);
    assert.equal(boot.source, 'postgres');
    assert.equal(boot.confirmedFromDb, true);
    assert.equal(boot.settings.productNameEn, 'Desi Ghee Pure Cow Ghee');
    assert.equal(boot.settings.price1kg, 1350);
    assert.equal(boot.settings.ownerConfirmedFields?.price1kg, true);

    // Reviews: only approved, sorted newest first
    assert.equal(boot.reviews.length, 2);
    assert.equal(boot.reviews[0]?.id, 'rev_newer');
    assert.equal(boot.reviews[1]?.id, 'rev_older');

    // Packages: public pricing projected without leaking COGS or stock
    assert.ok(boot.packages);
    assert.equal(boot.packages['1kg'].regularPrice, 1500);
    assert.equal(boot.packages['1kg'].sellingPrice, 1350);
    assert.equal('cogs' in (boot.packages['1kg'] as unknown as Record<string, unknown>), false);
    assert.equal('stock' in (boot.packages['1kg'] as unknown as Record<string, unknown>), false);

    // Tracking: public IDs preserved, secrets stripped
    assert.ok(boot.tracking);
    assert.equal(boot.tracking.pixelId, '123456789012345');
    assert.equal(boot.tracking.ga4Id, 'G-TEST12345');
    assert.equal('capiTokenEnc' in (boot.tracking as unknown as Record<string, unknown>), false);
    assert.equal('testEventCode' in (boot.tracking as unknown as Record<string, unknown>), false);
    assert.equal(hasConfiguredTrackingIds(boot.tracking), true);

    // Chatbot: legacy brand normalized and internal prompt never exposed
    assert.equal(boot.chatbot.botName, 'Surmi');
    assert.match(boot.chatbot.welcomeMessage, /Desi Ghee/);
    assert.equal('systemPrompt' in (boot.chatbot as unknown as Record<string, unknown>), false);

    const hydratedBot = hydrateChatbotConfigFromBootstrap(boot.chatbot);
    assert.equal(hydratedBot.botName, 'Surmi');
    assert.deepEqual(hydratedBot.quickQuestionsBn, ['দাম কত?', 'ডেলিভারি চার্জ কত?']);
  });

  it('buildDefaultStorefrontBootstrap returns safe unconfirmed defaults and detects unconfigured tracking', () => {
    const def = buildDefaultStorefrontBootstrap();
    assert.equal(def.source, 'default_fallback');
    assert.equal(def.confirmedFromDb, false);
    assert.equal(def.reviews.length, 0);
    assert.equal(hasConfiguredTrackingIds(def.tracking), false);
    assert.equal(
      hasConfiguredTrackingIds({
        pixelId: '',
        ga4Id: '',
        gtmId: '',
        googleAdsId: '',
      }),
      false
    );
  });
});
