import { ensurePgSchema, getPgPool, isDatabaseConfigured } from '../db/postgres';
import {
  ensureAdminSdkAdcReady,
  isAdminSdkCredentialOrIamError,
  markAdminSdkAvailability,
  withAdminSdkTimeout,
} from '../firebaseAdmin';
import {
  DEFAULT_STORE_SETTINGS,
  type ReviewRecord,
  type StoreSettingsDoc,
} from '../storeTypes';
import { sanitizeCms, type CmsContent } from '../cms/cms';
import {
  PACKAGE_SLOTS,
  defaultPackagesState,
  toPublicPackages,
  type PackageSlot,
  type PublicPackages,
} from '../packages/packages';
import {
  EMPTY_TRACKING,
  toPublicTracking,
  type PublicTracking,
} from '../marketing/marketing';
import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatbotConfigDoc,
} from '../chatbot/types';
import {
  projectPublicChatbotConfig,
  projectPublicChatbotUiConfig,
} from './adminRepository';
import { isTestProcessRuntime } from './runtimeGuards';
import {
  hydrateChatbotConfigFromBootstrap,
  type StorefrontBootstrapPayload,
  type StorefrontPublicChatbotBootstrap,
} from '../storefrontBootstrapTypes';

export {
  hydrateChatbotConfigFromBootstrap,
  type StorefrontBootstrapPayload,
  type StorefrontPublicChatbotBootstrap,
};

export interface RawAppDocumentRow {
  collection: string;
  doc_id: string;
  data: Record<string, unknown> | null;
  updated_at?: Date | string | null;
}

export const STOREFRONT_BOOTSTRAP_SQL = `SELECT collection, doc_id, data, updated_at
FROM app_documents
WHERE (collection = 'store_settings' AND doc_id = 'main')
   OR (collection = 'cms' AND doc_id = 'published')
   OR (collection = 'packages')
   OR (collection = 'chatbot_config' AND doc_id = 'published')
   OR (collection = 'integrations' AND doc_id = 'marketing')
   OR (collection = 'reviews' AND data->>'status' = 'approved')`;

function normalizeDateIso(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val !== null) {
    const rec = val as Record<string, unknown>;
    if (typeof rec.seconds === 'number') {
      return new Date(rec.seconds * 1000).toISOString();
    }
  }
  return '';
}

function normalizeStoreSettingsRow(raw: Record<string, unknown> | null): {
  settings: StoreSettingsDoc;
  confirmedFromDb: boolean;
} {
  if (!raw) {
    return { settings: { ...DEFAULT_STORE_SETTINGS }, confirmedFromDb: false };
  }
  const loaded: StoreSettingsDoc = {
    ...DEFAULT_STORE_SETTINGS,
    ...(raw as Partial<StoreSettingsDoc>),
  };
  if (
    typeof loaded.productNameEn === 'string' &&
    /\b(?:deshi\s+gee|desi\s+ghe)\b/i.test(loaded.productNameEn)
  ) {
    loaded.productNameEn = loaded.productNameEn.replace(
      /\b(?:Deshi\s+Gee|Desi\s+Ghe)\b/gi,
      'Desi Ghee'
    );
  }
  delete (loaded as unknown as Record<string, unknown>).id;
  delete (loaded as unknown as Record<string, unknown>).updatedAt;
  if (!raw.ownerConfirmedFields && (loaded.price500g > 0 || loaded.price1kg > 0)) {
    loaded.ownerConfirmedFields = {
      price500g: loaded.price500g > 0,
      price1kg: loaded.price1kg > 0,
      insideDhakaFee: loaded.insideDhakaFee > 0,
      dhakaSuburbanFee: (loaded.dhakaSuburbanFee ?? 0) > 0,
      outsideDhakaFee: loaded.outsideDhakaFee > 0,
      remoteDistrictFee: (loaded.remoteDistrictFee ?? 0) > 0,
    };
  }
  return { settings: loaded, confirmedFromDb: true };
}

function normalizeLegacyChatbotRow(raw: Record<string, unknown> | null): ChatbotConfigDoc {
  const merged: ChatbotConfigDoc = {
    ...DEFAULT_CHATBOT_CONFIG,
    ...((raw || {}) as Partial<ChatbotConfigDoc>),
  };
  const legacyBrandRx = /\b(?:Deshi\s+Gee|Desi\s+Ghe)\b/gi;
  if (!merged.botName || /^(deshi\s+gee|desi\s+ghee?)\s+assistant$/i.test(merged.botName.trim())) {
    merged.botName = DEFAULT_CHATBOT_CONFIG.botName;
  }
  if (typeof merged.brandName === 'string' && legacyBrandRx.test(merged.brandName)) {
    merged.brandName = merged.brandName.replace(legacyBrandRx, 'Desi Ghee');
  }
  if (typeof merged.welcomeMessageBn === 'string') {
    if (/আমি আপনার (?:Deshi Gee|Desi Ghee?) Assistant/i.test(merged.welcomeMessageBn)) {
      merged.welcomeMessageBn = DEFAULT_CHATBOT_CONFIG.welcomeMessageBn;
    } else if (legacyBrandRx.test(merged.welcomeMessageBn)) {
      merged.welcomeMessageBn = merged.welcomeMessageBn.replace(legacyBrandRx, 'Desi Ghee');
    }
  }
  if (typeof merged.welcomeMessageEn === 'string') {
    if (merged.welcomeMessageEn.includes("I'm your virtual assistant.")) {
      merged.welcomeMessageEn = DEFAULT_CHATBOT_CONFIG.welcomeMessageEn;
    } else if (legacyBrandRx.test(merged.welcomeMessageEn)) {
      merged.welcomeMessageEn = merged.welcomeMessageEn.replace(legacyBrandRx, 'Desi Ghee');
    }
  }
  return merged;
}

export function buildDefaultStorefrontBootstrap(): StorefrontBootstrapPayload {
  const minimalBot = projectPublicChatbotConfig(null);
  return {
    settings: { ...DEFAULT_STORE_SETTINGS },
    confirmedFromDb: false,
    source: 'default_fallback',
    reviews: [],
    cms: null,
    packages: null,
    chatbot: {
      ...minimalBot,
      ui: projectPublicChatbotUiConfig(null),
    },
    tracking: null,
  };
}

/**
 * Pure, deterministic assembly of all public-safe storefront bootstrap fields
 * from a single batched PostgreSQL `app_documents` read.
 * Never exposes secrets (CAPI token, COGS, stock in packages, prompts, or unapproved reviews).
 */
export function assembleStorefrontBootstrap(
  rows: RawAppDocumentRow[]
): StorefrontBootstrapPayload {
  let settingsRow: Record<string, unknown> | null = null;
  let cmsRow: Record<string, unknown> | null = null;
  let chatbotRow: Record<string, unknown> | null = null;
  let marketingRow: Record<string, unknown> | null = null;
  const packageMetaMap = new Map<string, Record<string, unknown>>();
  const approvedReviews: Array<{ rec: ReviewRecord; sortTs: number }> = [];

  for (const row of rows) {
    const data = row.data && typeof row.data === 'object' ? row.data : null;
    if (!data) continue;
    switch (row.collection) {
      case 'store_settings':
        if (row.doc_id === 'main') settingsRow = data;
        break;
      case 'cms':
        if (row.doc_id === 'published') cmsRow = data;
        break;
      case 'packages':
        packageMetaMap.set(row.doc_id, data);
        break;
      case 'chatbot_config':
        if (row.doc_id === 'published') chatbotRow = data;
        break;
      case 'integrations':
        if (row.doc_id === 'marketing') marketingRow = data;
        break;
      case 'reviews': {
        if (data.status !== 'approved') break;
        const createdIso = normalizeDateIso(data.createdAt) || normalizeDateIso(row.updated_at);
        const sortTs = createdIso ? Date.parse(createdIso) || 0 : 0;
        const rec: ReviewRecord = {
          ...(data as unknown as Omit<ReviewRecord, 'id'>),
          id: row.doc_id,
          // Never publish the order number: with a customer phone it is a credential for cancel/edit flows.
          orderNumber: '',
          createdAt: createdIso || undefined,
        };
        approvedReviews.push({ rec, sortTs });
        break;
      }
      default:
        break;
    }
  }

  const { settings, confirmedFromDb } = normalizeStoreSettingsRow(settingsRow);

  // Reviews sorted newest-first, capped at 100
  approvedReviews.sort((a, b) => b.sortTs - a.sortTs);
  const reviews = approvedReviews.slice(0, 100).map((item) => item.rec);

  // CMS published content (sanitized plain text only)
  let cms: CmsContent | null = null;
  if (cmsRow && cmsRow.content) {
    const parsed = sanitizeCms(cmsRow.content);
    cms = parsed.ok ? parsed.value : null;
  }

  // Public packages (never exposes COGS or stock counts)
  let packages: PublicPackages | null = null;
  if (settingsRow || packageMetaMap.size > 0) {
    const state = defaultPackagesState();
    const anyDefault = Array.from(packageMetaMap.values()).some((m) => m.isDefault === true);
    const priceKey = (s: PackageSlot) => `price${s}` as const;
    for (const slot of PACKAGE_SLOTS) {
      const m = packageMetaMap.get(slot) || {};
      const selling = Number(settingsRow?.[priceKey(slot)]) || 0;
      const regular = Number(m.regularPrice) || selling;
      state[slot] = {
        slot,
        regularPrice: regular,
        offerPrice: regular > selling && selling > 0 ? selling : 0,
        cogs: 0,
        stock: 0,
        badge: ((m.badge as string) || '') as (typeof state)[PackageSlot]['badge'],
        enabled: m.enabled !== false,
        isDefault: m.isDefault === true || (!anyDefault && slot === '500g'),
        description: String(m.description || ''),
      };
    }
    packages = toPublicPackages(state);
  }

  // Public-safe chatbot config + UI settings
  const normalizedBot = normalizeLegacyChatbotRow(chatbotRow);
  const chatbot: StorefrontPublicChatbotBootstrap = {
    ...projectPublicChatbotConfig(normalizedBot),
    ui: projectPublicChatbotUiConfig(normalizedBot),
  };

  // Public-safe tracking IDs only (never CAPI token or test code)
  let tracking: PublicTracking | null = null;
  if (marketingRow) {
    tracking = toPublicTracking({
      ...EMPTY_TRACKING,
      pixelId: String(marketingRow.pixelId || ''),
      ga4Id: String(marketingRow.ga4Id || ''),
      gtmId: String(marketingRow.gtmId || ''),
      googleAdsId: String(marketingRow.googleAdsId || ''),
      capiEnabled: marketingRow.capiEnabled === true,
      testEventCode: '',
    });
  }

  return {
    settings,
    confirmedFromDb,
    source: 'postgres',
    reviews,
    cms,
    packages,
    chatbot,
    tracking,
  };
}

const BOOTSTRAP_FRESH_TTL_MS = 45_000;
const BOOTSTRAP_STALE_TTL_MS = 10 * 60_000;

interface BootstrapCacheEntry {
  value: StorefrontBootstrapPayload;
  freshUntil: number;
  staleUntil: number;
}

const globalBootstrap = globalThis as unknown as {
  __dgStorefrontBootstrapCache?: BootstrapCacheEntry | null;
  __dgStorefrontBootstrapInFlight?: Promise<StorefrontBootstrapPayload> | null;
};

export function clearStorefrontBootstrapCache(): void {
  globalBootstrap.__dgStorefrontBootstrapCache = null;
}

async function queryBootstrapFromPostgres(
  timeoutMs: number
): Promise<StorefrontBootstrapPayload> {
  if (isTestProcessRuntime() || !isDatabaseConfigured()) {
    return buildDefaultStorefrontBootstrap();
  }
  if (!(await ensureAdminSdkAdcReady())) {
    return buildDefaultStorefrontBootstrap();
  }
  try {
    const pool = getPgPool();
    let res;
    try {
      res = await withAdminSdkTimeout(
        pool.query<RawAppDocumentRow>(STOREFRONT_BOOTSTRAP_SQL),
        timeoutMs
      );
    } catch (queryErr) {
      const code = (queryErr as { code?: string } | null)?.code;
      if (code === '42P01') {
        await withAdminSdkTimeout(ensurePgSchema(), timeoutMs);
        res = await withAdminSdkTimeout(
          pool.query<RawAppDocumentRow>(STOREFRONT_BOOTSTRAP_SQL),
          timeoutMs
        );
      } else {
        throw queryErr;
      }
    }
    markAdminSdkAvailability(true);
    const payload = assembleStorefrontBootstrap(res.rows || []);
    const now = Date.now();
    globalBootstrap.__dgStorefrontBootstrapCache = {
      value: payload,
      freshUntil: now + BOOTSTRAP_FRESH_TTL_MS,
      staleUntil: now + BOOTSTRAP_STALE_TTL_MS,
    };
    return payload;
  } catch (err) {
    if (isAdminSdkCredentialOrIamError(err)) {
      markAdminSdkAvailability(false);
    }
    const stale = globalBootstrap.__dgStorefrontBootstrapCache;
    if (stale && Date.now() < stale.staleUntil) {
      return stale.value;
    }
    return buildDefaultStorefrontBootstrap();
  }
}

function triggerSingleFlightBootstrap(timeoutMs: number): Promise<StorefrontBootstrapPayload> {
  if (globalBootstrap.__dgStorefrontBootstrapInFlight) {
    return globalBootstrap.__dgStorefrontBootstrapInFlight;
  }
  const p = queryBootstrapFromPostgres(timeoutMs).finally(() => {
    if (globalBootstrap.__dgStorefrontBootstrapInFlight === p) {
      globalBootstrap.__dgStorefrontBootstrapInFlight = null;
    }
  });
  globalBootstrap.__dgStorefrontBootstrapInFlight = p;
  return p;
}

/**
 * Fetches all public storefront data in ONE single SQL query with in-memory SWR caching.
 * Warm hits resolve in <1ms; stale hits resolve immediately and refresh in background.
 */
export async function fetchStorefrontBootstrap(options?: {
  timeoutMs?: number;
}): Promise<StorefrontBootstrapPayload> {
  if (isTestProcessRuntime()) {
    return buildDefaultStorefrontBootstrap();
  }
  const timeoutMs = options?.timeoutMs ?? 2500;
  const hit = globalBootstrap.__dgStorefrontBootstrapCache;
  const now = Date.now();
  if (hit) {
    if (now < hit.freshUntil) {
      return hit.value;
    }
    if (now < hit.staleUntil) {
      void triggerSingleFlightBootstrap(timeoutMs).catch(() => {});
      return hit.value;
    }
  }
  return triggerSingleFlightBootstrap(timeoutMs);
}
