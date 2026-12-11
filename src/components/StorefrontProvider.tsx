'use client';

import {
  Dispatch,
  ReactNode,
  SetStateAction,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import {
  Menu,
  MessageCircle,
  ShoppingBag,
  X,
} from 'lucide-react';
import { useScrollLock } from '../lib/useScrollLock';
import { tabTitle } from '../lib/siteTitle';
import {
  DEFAULT_STORE_SETTINGS,
  OrderRecord,
  ReviewRecord,
  StoreSettingsDoc,
  WeightKey,
  getEffectiveMaxJarsPerOrder,
  hasValidRealContact,
  hasValidRealPhone,
  hasValidRealUrl,
  isStoreFieldConfirmed,
} from '../lib/storeTypes';
import { Lang } from '../data/deshiGeeData';
import type { PublicPackages } from '../lib/packages/packages';
import {
  isAnnouncementActive,
  isAnnouncementHidden,
  isSafeLink,
  type CmsContent,
} from '../lib/cms/cms';
import { trackStoreEvent } from '../lib/analytics';
import {
  DEFAULT_CHATBOT_CONFIG,
  type ChatbotConfigDoc,
} from '../lib/chatbot/types';
import {
  hasConfiguredTrackingIds,
  hydrateChatbotConfigFromBootstrap,
  type StorefrontBootstrapPayload,
} from '../lib/storefrontBootstrapTypes';
import type { PublicTracking } from '../lib/marketing/marketing';
import type { CartJarItem } from './BagCheckoutDrawer';

const BagCheckoutDrawer = dynamic(
  () => import('./BagCheckoutDrawer').then((m) => m.BagCheckoutDrawer),
  { ssr: false }
);

const ChatWidget = dynamic(
  () => import('./chatbot/ChatWidget').then((m) => m.ChatWidget),
  { ssr: false }
);

let clientBootstrapPromise: Promise<StorefrontBootstrapPayload | null> | null = null;

function fetchClientStorefrontBootstrapOnce(): Promise<StorefrontBootstrapPayload | null> {
  if (!clientBootstrapPromise) {
    clientBootstrapPromise = fetch('/api/storefront/bootstrap')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => (data?.ok && data.bootstrap ? (data.bootstrap as StorefrontBootstrapPayload) : null))
      .catch(() => null)
      .finally(() => {
        window.setTimeout(() => {
          clientBootstrapPromise = null;
        }, 15_000);
      });
  }
  return clientBootstrapPromise;
}

function scheduleIdleTask(cb: () => void, fallbackDelayMs: number): () => void {
  if (typeof window === 'undefined') return () => {};
  const ric = (
    window as unknown as {
      requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }
  ).requestIdleCallback;
  const cic = (
    window as unknown as {
      cancelIdleCallback?: (id: number) => void;
    }
  ).cancelIdleCallback;

  if (typeof ric === 'function') {
    const id = ric(cb, { timeout: Math.max(fallbackDelayMs, 2000) });
    return () => {
      if (typeof cic === 'function') cic(id);
    };
  }
  const timer = window.setTimeout(cb, fallbackDelayMs);
  return () => window.clearTimeout(timer);
}

const STORAGE_CART_KEY = 'deshi_gee_single_cart_v1';

/** Validates a cart read from localStorage so a corrupt value can never crash render. */
function sanitizeStoredCart(raw: unknown): CartJarItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CartJarItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { weight, qty } = item as { weight?: unknown; qty?: unknown };
    if (weight !== '500g' && weight !== '1kg') continue;
    if (seen.has(weight)) continue;
    const n = typeof qty === 'number' ? Math.floor(qty) : NaN;
    if (!Number.isFinite(n) || n < 1) continue;
    seen.add(weight);
    out.push({ weight, qty: Math.min(n, 99) });
  }
  return out;
}
const STORAGE_LANG_KEY = 'deshi_gee_lang_v2';
const STORAGE_LAST_ORDER_KEY = 'deshi_gee_last_confirmed_v1';
const ENABLE_POLICY_DRAFTS = process.env.NEXT_PUBLIC_ENABLE_POLICY_DRAFTS === 'true';

type PolicyKey = 'delivery' | 'return' | 'privacy' | 'terms' | null;

interface StorefrontContextValue {
  lang: Lang;
  setLang: Dispatch<SetStateAction<Lang>>;
  settings: StoreSettingsDoc;
  setSettings: Dispatch<SetStateAction<StoreSettingsDoc>>;
  reviews: ReviewRecord[];
  setReviews: Dispatch<SetStateAction<ReviewRecord[]>>;
  cart: CartJarItem[];
  setCart: Dispatch<SetStateAction<CartJarItem[]>>;
  lastConfirmedOrder: OrderRecord | null;
  setLastConfirmedOrder: Dispatch<SetStateAction<OrderRecord | null>>;
  drawerOpen: boolean;
  setDrawerOpen: Dispatch<SetStateAction<boolean>>;
  trackPrefill: { order: string; phone: string };
  setTrackPrefill: Dispatch<SetStateAction<{ order: string; phone: string }>>;
  handleUpdateCartQty: (weight: WeightKey, delta: number) => void;
  handleRemoveCartItem: (weight: WeightKey) => void;
  chatbotConfig: ChatbotConfigDoc;
  setChatbotConfig: Dispatch<SetStateAction<ChatbotConfigDoc>>;
  openChatAssistant: () => void;
  openCallbackRequest: () => void;
  packageMeta: PublicPackages | null;
  cms: CmsContent | null;
}

const StorefrontContext = createContext<StorefrontContextValue | null>(null);

export function useStorefront(): StorefrontContextValue {
  const ctx = useContext(StorefrontContext);
  if (!ctx) {
    throw new Error('useStorefront must be used inside StorefrontProvider');
  }
  return ctx;
}

export function StorefrontProvider({
  children,
  initialSettings,
  initialBootstrap,
}: {
  children: ReactNode;
  initialSettings?: StoreSettingsDoc;
  initialBootstrap?: StorefrontBootstrapPayload;
}) {
  const pathname = usePathname() || '/';
  const router = useRouter();
  const isAdminRoute = pathname.startsWith('/admin');

  const resolvedInitialSettings = initialBootstrap?.settings
    ? { ...DEFAULT_STORE_SETTINGS, ...initialBootstrap.settings }
    : initialSettings
      ? { ...DEFAULT_STORE_SETTINGS, ...initialSettings }
      : DEFAULT_STORE_SETTINGS;

  const resolvedInitialChatbot = initialBootstrap?.chatbot
    ? hydrateChatbotConfigFromBootstrap(initialBootstrap.chatbot)
    : DEFAULT_CHATBOT_CONFIG;

  const initialDefaultLang: Lang =
    resolvedInitialChatbot.defaultLanguage === 'en' ? 'en' : 'bn';

  const [lang, setLangState] = useState<Lang>(initialDefaultLang);
  const explicitLangRef = useRef(false);
  const setLang: Dispatch<SetStateAction<Lang>> = useCallback((next) => {
    explicitLangRef.current = true;
    setLangState(next);
  }, []);
  const [hydratedStorage, setHydratedStorage] = useState(false);
  const [packageMeta, setPackageMeta] = useState<PublicPackages | null>(
    initialBootstrap?.packages ?? null
  );
  const [cms, setCms] = useState<CmsContent | null>(initialBootstrap?.cms ?? null);
  const [trackingConfig, setTrackingConfig] = useState<PublicTracking | null>(
    initialBootstrap?.tracking ?? null
  );

  const [chatWidgetMounted, setChatWidgetMounted] = useState(false);

  // Lazily load third-party tracking scripts during browser idle time only when IDs are configured
  useEffect(() => {
    if (isAdminRoute || !hasConfiguredTrackingIds(trackingConfig)) return;
    let cancelled = false;
    const cancelIdle = scheduleIdleTask(() => {
      if (cancelled || !trackingConfig) return;
      import('../lib/marketing/loadTrackers')
        .then(({ loadTrackers }) => {
          if (!cancelled) loadTrackers(trackingConfig);
        })
        .catch(() => {});
    }, 1400);
    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [isAdminRoute, trackingConfig]);

  // Mount floating AI support chatbot during browser idle time so initial paint & hydration stay fast
  useEffect(() => {
    if (isAdminRoute || chatWidgetMounted) return;
    return scheduleIdleTask(() => setChatWidgetMounted(true), 1200);
  }, [isAdminRoute, chatWidgetMounted]);

  const announce = cms && isAnnouncementActive(cms.announcement) ? cms.announcement : null;
  const hideAnnouncement = cms ? isAnnouncementHidden(cms.announcement) : false;

  useEffect(() => {
    document.documentElement.setAttribute('data-sf-theme', 'light');
  }, []);

  const [settings, setSettings] = useState<StoreSettingsDoc>(resolvedInitialSettings);
  const [chatbotConfig, setChatbotConfig] = useState<ChatbotConfigDoc>(
    resolvedInitialChatbot
  );
  const [reviews, setReviews] = useState<ReviewRecord[]>(
    initialBootstrap?.reviews ?? []
  );

  const [headerElevated, setHeaderElevated] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [policyModal, setPolicyModal] = useState<PolicyKey>(null);
  const [callbackModalOpen, setCallbackModalOpen] = useState<boolean>(false);
  const [cbName, setCbName] = useState('');
  const [cbPhone, setCbPhone] = useState('');
  const [cbNote, setCbNote] = useState('');
  const [cbBusy, setCbBusy] = useState(false);
  const [cbResult, setCbResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const [trackPrefill, setTrackPrefill] = useState<{ order: string; phone: string }>({
    order: '',
    phone: '',
  });
  const [cart, setCart] = useState<CartJarItem[]>([]);
  const [lastConfirmedOrder, setLastConfirmedOrder] = useState<OrderRecord | null>(null);
  const [settingsReady, setSettingsReady] = useState<boolean>(
    Boolean(initialBootstrap || initialSettings)
  );

  const policyTriggerRef = useRef<HTMLButtonElement | null>(null);
  const policyCloseBtnRef = useRef<HTMLButtonElement | null>(null);

  const bn = lang === 'bn';

  const openChatAssistant = useCallback(() => {
    setChatWidgetMounted(true);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('deshi-gee-open-chat'));
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('deshi-gee-open-chat'));
      }, 250);
    }
  }, []);

  const openCallbackRequest = useCallback(() => {
    setCbResult(null);
    setCallbackModalOpen(true);
  }, []);

  useEffect(() => {
    try {
      const savedLang = localStorage.getItem(STORAGE_LANG_KEY);
      if (savedLang === 'bn' || savedLang === 'en') {
        explicitLangRef.current = true;
        setLangState(savedLang);
      }
      const savedCart = localStorage.getItem(STORAGE_CART_KEY);
      if (savedCart) {
        setCart(sanitizeStoredCart(JSON.parse(savedCart)));
      }
      const savedOrder = localStorage.getItem(STORAGE_LAST_ORDER_KEY);
      if (savedOrder) {
        const parsedOrder: unknown = JSON.parse(savedOrder);
        if (
          parsedOrder &&
          typeof parsedOrder === 'object' &&
          !Array.isArray(parsedOrder) &&
          typeof (parsedOrder as OrderRecord).orderNumber === 'string'
        ) {
          setLastConfirmedOrder(parsedOrder as OrderRecord);
        }
      }
    } catch {
      // Corrupt or inaccessible storage must never brick the storefront.
      try {
        localStorage.removeItem(STORAGE_CART_KEY);
        localStorage.removeItem(STORAGE_LAST_ORDER_KEY);
      } catch {
        // ignore
      }
    }
    setHydratedStorage(true);
  }, []);

  useEffect(() => {
    if (!hydratedStorage) return;
    document.documentElement.setAttribute('data-lang', lang);
    document.documentElement.setAttribute('lang', lang);
    if (explicitLangRef.current) {
      try {
        localStorage.setItem(STORAGE_LANG_KEY, lang);
      } catch {
        // ignore
      }
    }
    // Only the home page uses the storefront tab title; /track and /batch keep their own metadata titles.
    if (!isAdminRoute && pathname === '/') {
      document.title = tabTitle(lang);
    }
  }, [lang, hydratedStorage, isAdminRoute, pathname]);

  useEffect(() => {
    if (!hydratedStorage) return;
    try {
      localStorage.setItem(STORAGE_CART_KEY, JSON.stringify(cart));
    } catch {
      // ignore
    }
  }, [cart, hydratedStorage]);

  useEffect(() => {
    if (!hydratedStorage || !lastConfirmedOrder) return;
    try {
      localStorage.setItem(
        STORAGE_LAST_ORDER_KEY,
        JSON.stringify(lastConfirmedOrder)
      );
    } catch {
      // ignore
    }
  }, [lastConfirmedOrder, hydratedStorage]);

  // Single-flight fallback hydration ONLY if SSR did not already hydrate live data from Postgres
  useEffect(() => {
    if (isAdminRoute) return;
    let cancelled = false;

    trackStoreEvent('ViewContent', {
      content_name: 'Desi Ghee — Pabna Grass-Fed Cow Ghee',
      currency: 'BDT',
    });

    const hasFreshSsrBootstrap = initialBootstrap?.source === 'postgres';
    if (hasFreshSsrBootstrap) {
      setSettingsReady(true);
      return;
    }

    const cancelIdle = scheduleIdleTask(() => {
      fetchClientStorefrontBootstrapOnce()
        .then((boot) => {
          if (cancelled || !boot) return;
          if (boot.settings) {
            setSettings({ ...DEFAULT_STORE_SETTINGS, ...boot.settings });
          }
          if (Array.isArray(boot.reviews)) {
            setReviews(boot.reviews);
          }
          if (boot.cms !== undefined) {
            setCms(boot.cms);
          }
          if (boot.packages !== undefined) {
            setPackageMeta(boot.packages);
          }
          if (boot.tracking !== undefined) {
            setTrackingConfig(boot.tracking);
          }
          if (boot.chatbot) {
            const hydratedBot = hydrateChatbotConfigFromBootstrap(boot.chatbot);
            setChatbotConfig(hydratedBot);
            if (
              !explicitLangRef.current &&
              (hydratedBot.defaultLanguage === 'en' || hydratedBot.defaultLanguage === 'bn')
            ) {
              setLangState(hydratedBot.defaultLanguage);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setSettingsReady(true);
        });
    }, 150);

    return () => {
      cancelled = true;
      cancelIdle();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdminRoute]);

  useEffect(() => {
    if (!hydratedStorage || !settingsReady || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const rawReorder = params.get('reorder');
    if (!rawReorder) return;

    const stockByWeight: Record<WeightKey, number> = {
      '500g': Math.max(0, Math.round(settings.stock500g)),
      '1kg': Math.max(0, Math.round(settings.stock1kg)),
    };

    const nextCart: CartJarItem[] = [];
    for (const part of rawReorder.split(',')) {
      const [wRaw, qRaw] = part.split(':');
      const w = wRaw?.trim() as WeightKey;
      const requested = Math.round(Number(qRaw || 0));
      if ((w === '500g' || w === '1kg') && requested > 0) {
        const clamped = Math.min(requested, stockByWeight[w]);
        if (clamped > 0 && !nextCart.some((c) => c.weight === w)) {
          nextCart.push({ weight: w, qty: clamped });
        }
      }
    }

    if (nextCart.length > 0) {
      setCart(nextCart);
      setDrawerOpen(true);
    }

    params.delete('reorder');
    const qs = params.toString();
    const cleanedUrl = `${pathname}${qs ? `?${qs}` : ''}`;
    window.history.replaceState({}, '', cleanedUrl);
  }, [hydratedStorage, settingsReady, settings, pathname]);

  useEffect(() => {
    const onScroll = () => setHeaderElevated(window.scrollY > 12);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!policyModal) return;
    policyCloseBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPolicyModal(null);
        policyTriggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [policyModal]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    // The menu and its close button are hidden from 768px up, so rotating must close it.
    const wide = window.matchMedia('(min-width: 768px)');
    const onWidthChange = () => {
      if (wide.matches) setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWidthChange);
    onWidthChange();
    return () => {
      window.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWidthChange);
    };
  }, [mobileMenuOpen]);

  useScrollLock(drawerOpen || mobileMenuOpen || policyModal !== null || callbackModalOpen);

  useEffect(() => {
    if (!callbackModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCallbackModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [callbackModalOpen]);

  const openPolicy = (key: Exclude<PolicyKey, null>, el: HTMLButtonElement | null) => {
    policyTriggerRef.current = el;
    setPolicyModal(key);
  };

  const closePolicy = () => {
    setPolicyModal(null);
    policyTriggerRef.current?.focus();
  };

  const navigateToSection = useCallback(
    (sectionId: string) => {
      setMobileMenuOpen(false);
      if (pathname === '/') {
        const target = document.getElementById(sectionId);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      router.push(`/#${sectionId}`);
    },
    [pathname, router]
  );

  const handleUpdateCartQty = useCallback(
    (weight: WeightKey, delta: number) => {
      setCart((prev) =>
        prev
          .map((item) => {
            if (item.weight !== weight) return item;
            const stock =
              weight === '500g' ? settings.stock500g : settings.stock1kg;
            const targetQty = item.qty + delta;
            // The whole bag, not each size, must stay within the per-order limit.
            const otherJars = prev.reduce((sum, other) => (other.weight === weight ? sum : sum + other.qty), 0);
            const roomInOrder = Math.max(item.qty, getEffectiveMaxJarsPerOrder(settings) - otherJars);
            const cappedQty = delta > 0 ? Math.min(stock, roomInOrder, targetQty) : targetQty;
            return { ...item, qty: cappedQty };
          })
          .filter((item) => item.qty > 0)
      );
    },
    [settings]
  );

  const handleRemoveCartItem = useCallback((weight: WeightKey) => {
    setCart((prev) => prev.filter((item) => item.weight !== weight));
  }, []);

  const totalBagCount = cart.reduce((s, c) => s + c.qty, 0);
  const phoneConfigured = hasValidRealPhone(settings.supportPhone);
  const whatsappConfigured = hasValidRealPhone(settings.whatsappNumber);
  const emailConfigured = hasValidRealContact(settings.supportEmail);
  const addressConfigured = hasValidRealContact(settings.businessAddress);
  const mapsConfigured = hasValidRealUrl(settings.googleMapsUrl);
  const hasAnyDirectContact =
    phoneConfigured || whatsappConfigured || emailConfigured || addressConfigured;
  const freeThresholdConfirmed =
    isStoreFieldConfirmed(settings, 'freeDeliveryThreshold') &&
    settings.freeDeliveryThreshold > 0;

  const rawWhatsappDigits = whatsappConfigured
    ? settings.whatsappNumber.replace(/[^0-9]/g, '')
    : '';
  const whatsappDigits = rawWhatsappDigits.startsWith('01')
    ? `88${rawWhatsappDigits}`
    : rawWhatsappDigits;
  const whatsappChatHref = whatsappDigits
    ? `https://wa.me/${whatsappDigits}?text=${encodeURIComponent(
        bn
          ? 'আসসালামু আলাইকুম, দেশী ঘি সম্পর্কে জানতে চাই।'
          : 'Assalamu Alaikum, I would like to inquire about Desi Ghee.'
      )}`
    : '';

  const handleSubmitCallback = async (e: React.FormEvent) => {
    e.preventDefault();
    setCbBusy(true);
    setCbResult(null);
    try {
      const res = await fetch('/api/support/ticket', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify({
          customerName: cbName.trim(),
          phone: cbPhone.trim(),
          category: 'general',
          issueSummary:
            cbNote.trim() ||
            (bn ? 'স্টোরফ্রন্ট থেকে কলব্যাক অনুরোধ' : 'Storefront callback request'),
          consentGranted: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCbResult({
          ok: false,
          msg: bn ? 'অনুরোধ জমা দেওয়া যায়নি। সঠিক মোবাইল নম্বর (01XXXXXXXXX) দিন।' : data.error || 'Could not submit request. Please enter a valid BD mobile number (01XXXXXXXXX).',
        });
      } else {
        setCbResult({
          ok: true,
          msg: bn
            ? `আপনার কলব্যাক অনুরোধ গৃহীত হয়েছে (${data.ticketNumber || 'Ticket'})। আমাদের টিম যোগাযোগ করবে।`
            : `Callback request received (${data.ticketNumber || 'Ticket'}). Our team will reach out.`,
        });
        setCbName('');
        setCbPhone('');
        setCbNote('');
      }
    } catch {
      setCbResult({
        ok: false,
        msg: bn ? 'নেটওয়ার্ক ত্রুটি হয়েছে, আবার চেষ্টা করুন।' : 'Network error. Please try again.',
      });
    } finally {
      setCbBusy(false);
    }
  };

  return (
    <StorefrontContext.Provider
      value={{
        lang,
        setLang,
        settings,
        setSettings,
        reviews,
        setReviews,
        cart,
        setCart,
        lastConfirmedOrder,
        setLastConfirmedOrder,
        drawerOpen,
        setDrawerOpen,
        trackPrefill,
        setTrackPrefill,
        handleUpdateCartQty,
        handleRemoveCartItem,
        chatbotConfig,
        setChatbotConfig,
        openChatAssistant,
        openCallbackRequest,
        packageMeta,
        cms,
      }}
    >
      {isAdminRoute ? (
        <div id="top" className="min-h-screen bg-[#FAF7F2] text-[#1E1710]">
          {children}
        </div>
      ) : (
        <div id="top" className="min-h-screen bg-[var(--c-bg)] text-[var(--c-ink)]">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-lg focus:bg-white focus:px-4 focus:py-3 focus:text-sm focus:font-bold focus:text-[#0C3F22] focus:shadow-lg"
          >
            {bn ? 'মূল অংশে যান' : 'Skip to main content'}
          </a>
          {/* SLIM DEEP FOREST GREEN ANNOUNCEMENT STRIP */}
          {!hideAnnouncement && (
            <div
              className="no-print bg-[#0C3F22] px-4 py-2 text-center text-xs font-semibold text-white sm:text-[13px]"
              style={
                announce
                  ? {
                      background: announce.bgColor || undefined,
                      color: announce.textColor || undefined,
                    }
                  : undefined
              }
            >
              <div className="mx-auto flex max-w-[1140px] flex-wrap items-center justify-center gap-x-7 gap-y-1">
                {announce ? (
                  announce.linkUrl && isSafeLink(announce.linkUrl) ? (
                    <a
                      href={announce.linkUrl}
                      className="truncate underline-offset-4 hover:underline"
                      {...(announce.linkUrl.startsWith('http')
                        ? { target: '_blank', rel: 'noopener noreferrer' }
                        : {})}
                    >
                      {(bn ? announce.textBn : announce.textEn) ||
                        announce.textEn ||
                        announce.textBn}
                    </a>
                  ) : (
                    <span className="truncate">
                      {(bn ? announce.textBn : announce.textEn) ||
                        announce.textEn ||
                        announce.textBn}
                    </span>
                  )
                ) : (
                  <>
                    <span>
                      {bn ? 'সারা বাংলাদেশে হোম ডেলিভারি' : 'Nationwide Home Delivery'}
                    </span>
                    <span aria-hidden="true" className="hidden text-[#FFD21F] sm:inline">
                      ·
                    </span>
                    <span className="hidden sm:inline">
                      {bn ? 'পণ্য হাতে পেয়ে টাকা পরিশোধ' : 'Pay Cash on Delivery'}
                    </span>
                    <span aria-hidden="true" className="hidden text-[#FFD21F] md:inline">
                      ·
                    </span>
                    <span className="hidden md:inline">
                      {bn ? 'দেখে ও ঘ্রাণ নিয়ে তারপর পেমেন্ট' : 'Inspect & Smell Before Paying'}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* MINIMAL 1-ROW, 3-ZONE UTILITY NAVIGATION BAR */}
          <header
            className={`sticky top-0 z-30 border-b transition-colors duration-200 ${
              headerElevated || mobileMenuOpen
                ? 'border-[#E7E3D3] bg-white/95 backdrop-blur-md'
                : 'border-[#E7E3D3]/70 bg-[#FFFAEB]/95'
            }`}
          >
            <div className="mx-auto flex h-[70px] max-w-[1140px] items-center justify-between gap-6 px-4 sm:h-[74px] sm:gap-8 sm:px-6 lg:px-8">
              {/* Zone 1: Brand Emblem Logo (Option 1 Transparent PNG) */}
              <Link
                href="/"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Desi Ghee"
                className="inline-flex shrink-0 items-center py-1 transition-opacity hover:opacity-90"
              >
                <img
                  src="/assets/images/fresh/desi-ghee-logo-emblem.png"
                  alt="Desi Ghee"
                  width={86}
                  height={54}
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="h-12 w-auto object-contain sm:h-[54px]"
                />
              </Link>

              {/* Zone 2: Clean Single-Line Utility Nav Links */}
              <nav
                aria-label="Primary Navigation"
                className="hidden items-center gap-7 text-sm font-semibold text-[#56645A] md:flex"
              >
                <Link
                  href="/#craft"
                  onClick={(e) => {
                    if (pathname === '/') {
                      e.preventDefault();
                      navigateToSection('craft');
                    }
                  }}
                  className="shrink-0 whitespace-nowrap py-1 transition-colors hover:text-[#0C3F22]"
                >
                  {bn ? 'তৈরির ধাপ' : 'Craft'}
                </Link>
                <Link
                  href="/#faq"
                  onClick={(e) => {
                    if (pathname === '/') {
                      e.preventDefault();
                      navigateToSection('faq');
                    }
                  }}
                  className="shrink-0 whitespace-nowrap py-1 transition-colors hover:text-[#0C3F22]"
                >
                  {bn ? 'প্রশ্ন ও উত্তর' : 'FAQ'}
                </Link>
                <Link
                  href="/track"
                  className="shrink-0 whitespace-nowrap py-1 transition-colors hover:text-[#0C3F22]"
                >
                  {bn ? 'অর্ডার ট্র্যাক' : 'Track Order'}
                </Link>
                <Link
                  href="/batch"
                  className="shrink-0 whitespace-nowrap py-1 transition-colors hover:text-[#0C3F22]"
                >
                  {bn ? 'ব্যাচ যাচাই' : 'Batch Check'}
                </Link>
              </nav>

              {/* Zone 3: Language Switch + Single Primary Order CTA */}
              <div className="flex shrink-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setLang((l) => (l === 'bn' ? 'en' : 'bn'))}
                  aria-label="Switch language between Bangla and English"
                  className="inline-flex min-h-[44px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-[#E7E3D3] bg-white px-3 text-xs font-bold text-[#0C3F22] transition-colors hover:border-[#1F8A4C] hover:bg-[#F4FAF5]"
                >
                  {lang === 'bn' ? 'EN' : 'বাংলা'}
                </button>

                {(totalBagCount > 0 || lastConfirmedOrder) && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setDrawerOpen(true);
                    }}
                    aria-label={
                      bn
                        ? `শপিং ব্যাগ খুলুন (${totalBagCount}টি জার)`
                        : `Open shopping bag (${totalBagCount} jars)`
                    }
                    className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#E7E3D3] bg-white text-[#0C3F22] transition-colors hover:border-[#1F8A4C] hover:bg-[#F4FAF5]"
                  >
                    <ShoppingBag className="h-5 w-5" />
                    {totalBagCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#16673A] px-1 text-[11px] font-bold text-white"
                      >
                        {totalBagCount}
                      </span>
                    )}
                  </button>
                )}

                <Link
                  href="/#order"
                  onClick={(e) => {
                    setMobileMenuOpen(false);
                    if (pathname === '/') {
                      e.preventDefault();
                      navigateToSection('order');
                    }
                  }}
                  className="hidden min-h-[42px] shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-gradient-to-br from-[#1F8A4C] to-[#16673A] px-5 text-xs font-bold text-white shadow-[0_6px_16px_rgba(22,103,58,0.26)] transition-transform hover:-translate-y-0.5 sm:inline-flex"
                >
                  {bn ? 'অর্ডার করুন' : 'Order Now'}
                </Link>

                <button
                  type="button"
                  onClick={() => setMobileMenuOpen((v) => !v)}
                  aria-expanded={mobileMenuOpen}
                  aria-label="Toggle mobile menu"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#E7E3D3] bg-white text-[#0C3F22] transition-colors hover:bg-[#F4FAF5] md:hidden"
                >
                  {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
                </button>
              </div>
            </div>

            {/* Mobile Menu Panel */}
            {mobileMenuOpen && (
              <div className="max-h-[calc(100dvh-110px)] overflow-y-auto overscroll-contain border-t border-[#E7E3D3] bg-white px-4 py-4 md:hidden">
                <div className="flex flex-col gap-1 text-sm font-semibold text-[#14231A]">
                  <Link
                    href="/#order"
                    onClick={(e) => {
                      if (pathname === '/') {
                        e.preventDefault();
                        navigateToSection('order');
                      } else {
                        setMobileMenuOpen(false);
                      }
                    }}
                    className="flex min-h-[44px] items-center rounded-xl px-3 hover:bg-[#F4FAF5]"
                  >
                    {bn ? 'অর্ডার করুন' : 'Order Now'}
                  </Link>
                  <Link
                    href="/#craft"
                    onClick={(e) => {
                      if (pathname === '/') {
                        e.preventDefault();
                        navigateToSection('craft');
                      } else {
                        setMobileMenuOpen(false);
                      }
                    }}
                    className="flex min-h-[44px] items-center rounded-xl px-3 hover:bg-[#F4FAF5]"
                  >
                    {bn ? 'তৈরির ধাপ' : 'Craft Process'}
                  </Link>
                  <Link
                    href="/track"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex min-h-[44px] items-center rounded-xl px-3 hover:bg-[#F4FAF5]"
                  >
                    {bn ? 'অর্ডার ট্র্যাক' : 'Track Order'}
                  </Link>
                  <Link
                    href="/batch"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex min-h-[44px] items-center rounded-xl px-3 hover:bg-[#F4FAF5]"
                  >
                    {bn ? 'ব্যাচ যাচাই' : 'Batch Check'}
                  </Link>
                  <div className="mt-2 border-t border-[#E7E3D3] pt-2">
                    {whatsappConfigured ? (
                      <a
                        href={whatsappChatHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setMobileMenuOpen(false)}
                        className="flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-[#16673A] hover:bg-[#F4FAF5]"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>{bn ? 'হোয়াটসঅ্যাপ সাপোর্ট' : 'WhatsApp Support'}</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          openCallbackRequest();
                        }}
                        className="flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 text-left text-[#16673A] hover:bg-[#F4FAF5]"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>{bn ? 'কলব্যাক অনুরোধ করুন' : 'Request a Callback'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </header>

          {/* ACTIVE PAGE CONTENT */}
          <div id="main-content" tabIndex={-1} className="outline-none">
            {children}
          </div>

          {/* MINIMAL DARK FOREST FOOTER (#08291A) */}
          <footer className="bg-[#08291A] py-12 text-center text-sm text-[#A9C5B2]">
            <div className="mx-auto max-w-[960px] space-y-4 px-4 sm:px-6">
              <div className="flex justify-center">
                <Link
                  href="/"
                  aria-label="Desi Ghee"
                  className="inline-flex items-center justify-center rounded-2xl bg-[#FFFAEB] px-5 py-2.5 shadow-[0_10px_28px_rgba(0,0,0,0.24)] ring-1 ring-[#FFD21F]/35 transition-transform hover:-translate-y-0.5"
                >
                  <img
                    src="/assets/images/fresh/desi-ghee-logo-emblem.png"
                    alt="Desi Ghee"
                    width={89}
                    height={56}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-14 w-auto object-contain"
                  />
                </Link>
              </div>
              <p className="text-[15px] text-[#CBE0D1]">
                {bn
                  ? 'খাঁটি দানাদার গাওয়া ঘির বিশ্বস্ত ঠিকানা'
                  : 'Your trusted home for pure artisanal cow ghee'}
              </p>

              {/* Real Configured Contacts (or Callback Request — D17/D18) */}
              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
                {phoneConfigured && (
                  <a
                    href={`tel:${settings.supportPhone.replace(/[^0-9+]/g, '')}`}
                    className="inline-flex min-h-[44px] items-center font-mono font-semibold text-[#FFD21F] hover:underline"
                  >
                    {settings.supportPhone}
                  </a>
                )}
                {whatsappConfigured && (
                  <a
                    href={whatsappChatHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center font-semibold text-[#FFD21F] hover:underline"
                  >
                    WhatsApp
                  </a>
                )}
                {hasValidRealUrl(settings.facebookUrl) && (
                  <a
                    href={settings.facebookUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center font-semibold text-[#FFD21F] hover:underline"
                  >
                    Facebook
                  </a>
                )}
                {!hasAnyDirectContact && (
                  <button
                    type="button"
                    onClick={openCallbackRequest}
                    className="inline-flex min-h-[44px] items-center font-semibold text-[#FFD21F] underline underline-offset-4 hover:text-white"
                  >
                    {bn ? 'কলব্যাক অনুরোধ করুন' : 'Request a Callback'}
                  </button>
                )}
              </div>

              {/* Subtle Utility Links */}
              <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-white/10 pt-4 text-xs text-[#A9C5B2]">
                <Link href="/track" className="inline-flex min-h-[44px] items-center hover:text-white">
                  {bn ? 'অর্ডার ট্র্যাক' : 'Track Order'}
                </Link>
                <span aria-hidden="true">·</span>
                <Link href="/batch" className="inline-flex min-h-[44px] items-center hover:text-white">
                  {bn ? 'ব্যাচ যাচাই' : 'Verify Batch'}
                </Link>
                {ENABLE_POLICY_DRAFTS && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={(e) => openPolicy('delivery', e.currentTarget)}
                      className="hover:text-white"
                    >
                      {bn ? 'ডেলিভারি নীতিমালা (খসড়া)' : 'Delivery Policy (Draft)'}
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={(e) => openPolicy('return', e.currentTarget)}
                      className="hover:text-white"
                    >
                      {bn ? 'রিটার্ন নীতিমালা (খসড়া)' : 'Return Policy (Draft)'}
                    </button>
                  </>
                )}
              </div>

              <p className="pt-1 text-xs text-[#7E9E89]" suppressHydrationWarning>
                © {new Date().getUTCFullYear()} Desi Ghee ·{' '}
                {bn ? 'সর্বস্বত্ব সংরক্ষিত' : 'All rights reserved'}
              </p>
            </div>
          </footer>

          {/* FLOATING WHATSAPP CUSTOMER SUPPORT — ONLY WHEN REAL NUMBER CONFIGURED (D18) */}
          {whatsappConfigured && (
            <a
              href={whatsappChatHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={bn ? 'হোয়াটসঅ্যাপ সাপোর্ট' : 'WhatsApp Customer Support'}
              className="no-print fixed right-6 bottom-[92px] z-20 hidden h-11 items-center gap-2 rounded-lg border border-[rgb(var(--c-tint)/0.14)] bg-[var(--c-card)] px-4 text-xs font-semibold text-[var(--c-ink)] shadow-sm transition-colors hover:bg-[var(--c-surface)] md:inline-flex"
            >
              <MessageCircle className="h-4 w-4 text-[var(--c-green-text)]" />
              <span>{bn ? 'হোয়াটসঅ্যাপ' : 'WhatsApp'}</span>
            </a>
          )}

          {/* DESI GHEE AI CUSTOMER SUPPORT CHATBOT (lazy-loaded after initial paint) */}
          {chatWidgetMounted && (
            <ChatWidget
              chatbotConfig={chatbotConfig}
              lang={lang}
              setLang={setLang}
              drawerOpen={drawerOpen}
              onNavigateTrack={(orderNum) => {
                setTrackPrefill({ order: orderNum, phone: '' });
                router.push(`/track?order=${encodeURIComponent(orderNum)}`);
              }}
            />
          )}

          {/* REQUEST A CALLBACK TICKET MODAL (D17) */}
          {callbackModalOpen && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="callback-modal-title"
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
              onClick={() => setCallbackModalOpen(false)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md rounded-xl border border-[rgb(var(--c-tint)/0.14)] bg-[var(--c-card)] p-6 shadow-xl"
              >
                <div className="flex items-center justify-between gap-3">
                  <h3
                    id="callback-modal-title"
                    className="font-display text-2xl font-semibold text-[var(--c-ink)]"
                  >
                    {bn ? 'কলব্যাক অনুরোধ করুন' : 'Request a Callback'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setCallbackModalOpen(false)}
                    aria-label={bn ? 'বন্ধ করুন' : 'Close dialog'}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[rgb(var(--c-tint)/0.12)] hover:bg-[var(--c-surface)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <form onSubmit={handleSubmitCallback} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="cb-name" className="block text-xs font-medium text-[var(--c-muted)]">
                      {bn ? 'আপনার নাম *' : 'Your Name *'}
                    </label>
                    <input
                      id="cb-name"
                      type="text"
                      autoFocus
                      required
                      value={cbName}
                      onChange={(e) => setCbName(e.target.value)}
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[rgb(var(--c-tint)/0.16)] bg-[var(--c-bg)] px-3 py-2 text-sm text-[var(--c-ink)]"
                    />
                  </div>
                  <div>
                    <label htmlFor="cb-phone" className="block text-xs font-medium text-[var(--c-muted)]">
                      {bn ? 'মোবাইল নম্বর (01XXXXXXXXX) *' : 'Mobile Number (01XXXXXXXXX) *'}
                    </label>
                    <input
                      id="cb-phone"
                      type="tel"
                      inputMode="tel"
                      required
                      value={cbPhone}
                      onChange={(e) => setCbPhone(e.target.value)}
                      placeholder="017XXXXXXXX"
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[rgb(var(--c-tint)/0.16)] bg-[var(--c-bg)] px-3 py-2 font-mono text-sm text-[var(--c-ink)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="cb-note" className="block text-xs font-medium text-[var(--c-muted)]">
                      {bn ? 'সংক্ষিপ্ত বার্তা' : 'Short Message'}
                    </label>
                    <textarea
                      id="cb-note"
                      rows={3}
                      value={cbNote}
                      onChange={(e) => setCbNote(e.target.value)}
                      placeholder={bn ? 'আপনার প্রশ্ন বা অর্ডারের বিষয় লিখুন' : 'How can we help you?'}
                      className="mt-1.5 w-full rounded-lg border border-[rgb(var(--c-tint)/0.16)] bg-[var(--c-bg)] px-3 py-2 text-sm text-[var(--c-ink)]"
                    />
                  </div>
                  {cbResult && (
                    <p
                      className={`text-xs font-medium ${
                        cbResult.ok ? 'text-[var(--c-green-text)]' : 'text-red-700'
                      }`}
                    >
                      {cbResult.msg}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={cbBusy}
                    className="btn-primary w-full"
                  >
                    {cbBusy
                      ? '...'
                      : bn
                        ? 'কলব্যাক অনুরোধ পাঠান'
                        : 'Submit Callback Request'}
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* BILINGUAL POLICY MODAL (D10: DRAFT — OWNER REVIEW REQUIRED) */}
          {ENABLE_POLICY_DRAFTS && policyModal && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="policy-modal-title"
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
              onClick={closePolicy}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-xl border border-[rgb(var(--c-tint)/0.14)] bg-[var(--c-card)] p-6 shadow-xl"
              >
                <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                  {bn
                    ? 'খসড়া — মালিকের অনুমোদন প্রয়োজন (DRAFT – owner review required)'
                    : 'DRAFT – owner review required before publishing as final store policy.'}
                </div>
                <div className="flex items-center justify-between gap-3">
                  <h3
                    id="policy-modal-title"
                    className="font-display text-2xl font-semibold text-[var(--c-ink)]"
                  >
                    {policyModal === 'delivery' &&
                      (bn ? 'ডেলিভারি নীতিমালা (খসড়া)' : 'Delivery Policy (Draft)')}
                    {policyModal === 'return' &&
                      (bn ? 'রিটার্ন ও রিফান্ড নীতিমালা (খসড়া)' : 'Return & Refund Policy (Draft)')}
                    {policyModal === 'privacy' &&
                      (bn ? 'প্রাইভেসি পলিসি (খসড়া)' : 'Privacy Policy (Draft)')}
                    {policyModal === 'terms' &&
                      (bn ? 'শর্তাবলী (খসড়া)' : 'Terms & Conditions (Draft)')}
                  </h3>
                  <button
                    ref={policyCloseBtnRef}
                    type="button"
                    onClick={closePolicy}
                    aria-label={bn ? 'নীতিমালা বন্ধ করুন' : 'Close policy dialog'}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[rgb(var(--c-tint)/0.12)] hover:bg-[var(--c-surface)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-[var(--c-muted)]">
                  {policyModal === 'delivery' &&
                    (bn
                      ? 'ডেলিভারি চার্জ ও সম্ভাব্য সময় চেকআউটে প্রদর্শিত মালিক-অনুমোদিত সেটিংস অনুযায়ী প্রযোজ্য।'
                      : 'Delivery fees and estimated timelines follow the owner-confirmed rates shown live at checkout.')}
                  {policyModal === 'return' &&
                    (bn
                      ? 'ক্ষতিগ্রস্ত বা সিল খোলা পার্সেল পেলে ছবি সহ আমাদের সাপোর্ট টিমের সাথে যোগাযোগ করুন। রিটার্ন/রিফান্ড সিদ্ধান্ত মালিক-অনুমোদিত নীতিমালা অনুযায়ী টিম পর্যালোচনা করবে।'
                      : 'If a jar arrives damaged or with an open tamper seal, contact support with a photo for review under our owner-confirmed policy.')}
                  {policyModal === 'privacy' &&
                    (bn
                      ? 'ক্রেতাদের নাম, মোবাইল নম্বর ও ডেলিভারি ঠিকানা শুধুমাত্র অর্ডার ডেলিভারি, সাপোর্ট এবং যাচাইয়ের জন্য সংরক্ষণ করা হয়। চ্যাট ও অর্ডার ডেটা সংরক্ষণের সময়সীমা অ্যাডমিন সেটিংস অনুযায়ী নির্ধারিত।'
                      : 'Customer names, phone numbers, delivery addresses, and chat transcripts are used solely for fulfillment and support, subject to store retention settings.')}
                  {policyModal === 'terms' &&
                    (bn
                      ? 'সকল মূল্য বাংলাদেশি টাকায় (BDT) প্রদর্শিত। মোবাইল পেমেন্ট আমাদের টিম যাচাই করার পর চূড়ান্ত নিশ্চিত হয়।'
                      : 'All confirmed prices are listed in Bangladeshi Taka (BDT). Mobile payments remain pending verification until confirmed by our team.')}
                </p>
              </div>
            </div>
          )}

          {/* SLIDE-OVER BAG & CHECKOUT DRAWER (lazy-loaded only when opened) */}
          {drawerOpen && (
            <BagCheckoutDrawer
              open={drawerOpen}
              onClose={() => setDrawerOpen(false)}
              lang={lang}
              settings={settings}
              cart={cart}
              onUpdateQty={handleUpdateCartQty}
              onRemoveItem={handleRemoveCartItem}
              onClearCart={() => setCart([])}
              lastConfirmedOrder={lastConfirmedOrder}
              onOrderConfirmed={(order) => setLastConfirmedOrder(order)}
              onNavigateTrack={(orderNumber, phone) => {
                setTrackPrefill({ order: orderNumber, phone });
                router.push('/track');
              }}
              onRequestCallback={() => {
                setDrawerOpen(false);
                openCallbackRequest();
              }}
            />
          )}
        </div>
      )}
    </StorefrontContext.Provider>
  );
}
