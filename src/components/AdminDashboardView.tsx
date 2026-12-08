'use client';

import dynamic from 'next/dynamic';
import { ComponentType, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  verifyAdminSessionWithPermissions,
  type AdminSessionUser,
} from '../lib/clientAuth';
import {
  AlertTriangle,
  ArrowLeft,
  BellRing,
  Bot,
  Check,
  ChevronRight,
  ClipboardList,
  Download,
  ExternalLink,
  Landmark,
  LayoutDashboard,
  LayoutTemplate,
  Loader2,
  LogOut,
  Megaphone,
  Menu,
  PackageOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PhoneCall,
  Plug,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  SlidersHorizontal,
  Star,
  Ticket,
  Trash2,
  Truck,
  UserCog,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import {
  BatchRecord,
  CouponRecord,
  DEFAULT_ACTIVE_BATCH,
  OrderAuditLogRecord,
  OrderRecord,
  OrderStatus,
  PaymentStatus,
  ReviewRecord,
  StoreSettingsConflictError,
  StoreSettingsDoc,
  SubscriberRecord,
  checkIsAdminUser,
  deleteAdminReview,
  fetchAdminCoupons,
  fetchAdminOrders,
  fetchAdminReviews,
  fetchAdminSubscribers,
  fetchAllBatches,
  moderateAdminReview,
  saveBatchRecord,
  saveStoreSettings,
  signOutAdmin,
  subscribeToAuth,
} from '../lib/firebase';
import type { CollectionStatus, CourierPartner, SettlementStatus } from '../lib/storeTypes';
import { buildOrdersCsv } from '../lib/chatbot/supportEngine';
import type { RefillReminderDoc } from '../lib/chatbot/types';
import { formatBdt } from '../data/deshiGeeData';
import {
  DELIVERY_FEE_FIELDS,
  isZoneMarkedFree,
  unsetDeliveryZones,
} from '../lib/orders/deliveryFees';
import { mergeOrderPages, ORDER_PAGE, SUBSCRIBER_PAGE } from '../lib/orders/orderPages';
import { HelpInfoButton } from './admin/AdminHelpModal';
import { buildOrderDocument, printOrderDocument, type OrderDocKind } from '../lib/orders/documents';
import type { Permission } from '../lib/auth/permissions';
import {
  COLLECTION_LABELS,
  COLLECTION_STATUSES,
  ORDER_STATUS_LABELS,
  SETTLEMENT_LABELS,
  SETTLEMENT_STATUSES,
  allowedNextStatuses,
  canTransition,
  isAwaitingShipment,
} from '../lib/orders/pipeline';
import {
  Card,
  EmptyState,
  FilterChip,
  NumberField,
  PageHeader,
  PanelSkeleton,
  StatusBadge,
  TextField,
  ToggleField,
} from './admin/ui';
import { AdminCommandPalette } from './admin/AdminCommandPalette';
import {
  filterAdminNavGroups,
  findNavMeta,
  type AdminTab,
} from '../lib/admin/navigation';
import { useStorefront } from './StorefrontProvider';
import { dhakaDay, summarizeOrdersForDay } from '../lib/dashboard/stats';

// Lazy-loaded heavy admin sub-panels — downloaded only when the user opens that section.
const OverviewAnalytics = dynamic(
  () => import('./admin/OverviewAnalytics').then((m) => m.OverviewAnalytics),
  { ssr: false, loading: () => <PanelSkeleton rows={4} /> }
);
const CustomersPanel = dynamic(
  () => import('./admin/CustomersPanel').then((m) => m.CustomersPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const LeadsPanel = dynamic(
  () => import('./admin/LeadsPanel').then((m) => m.LeadsPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const ProfitExpensesPanel = dynamic(
  () => import('./admin/ProfitExpensesPanel').then((m) => m.ProfitExpensesPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const CodSettlementPanel = dynamic(
  () => import('./admin/CodSettlementPanel').then((m) => m.CodSettlementPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const CmsPanel = dynamic(
  () => import('./admin/CmsPanel').then((m) => m.CmsPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const PackagesPanel = dynamic(
  () => import('./admin/PackagesPanel').then((m) => m.PackagesPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const MarketingPanel = dynamic(
  () => import('./admin/MarketingPanel').then((m) => m.MarketingPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const StaffRolesPanel = dynamic(
  () => import('./admin/StaffRolesPanel').then((m) => m.StaffRolesPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const ActivityLogPanel = dynamic(
  () => import('./admin/ActivityLogPanel').then((m) => m.ActivityLogPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const AdminChatbotPanel = dynamic(
  () => import('./AdminChatbotPanel').then((m) => m.AdminChatbotPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const AdminEcosystemPanel = dynamic(
  () => import('./AdminEcosystemPanel').then((m) => m.AdminEcosystemPanel),
  { ssr: false, loading: () => <PanelSkeleton /> }
);
const StorefrontImpactPreview = dynamic(
  () => import('./admin/StorefrontImpactPreview').then((m) => m.StorefrontImpactPreview),
  { ssr: false, loading: () => null }
);
const ManualOrderModal = dynamic(
  () => import('./admin/ManualOrderModal').then((m) => m.ManualOrderModal),
  { ssr: false, loading: () => null }
);

interface AdminDashboardViewProps {
  settings: StoreSettingsDoc;
  onSettingsUpdated: (next: StoreSettingsDoc) => void;
  onBackHome: () => void;
  initialUser?: AdminSessionUser | null;
  initialPermissions?: Permission[] | null;
}

type OrderFilterKey =
  | 'all'
  | 'pending'
  | 'confirmed'
  | 'packaging'
  | 'ready_to_ship'
  | 'in_transit'
  | 'delivered'
  | 'problem'
  | 'cancelled'
  | 'manual_review';

const ORDER_FILTER_GROUPS: Record<
  Exclude<OrderFilterKey, 'all' | 'manual_review'>,
  OrderStatus[]
> = {
  pending: ['pending'],
  confirmed: ['confirmed'],
  packaging: ['packaging', 'processing'],
  ready_to_ship: ['ready_to_ship'],
  in_transit: ['sent_to_courier', 'shipped', 'out_for_delivery'],
  delivered: ['delivered'],
  problem: ['delivery_failed', 'returned'],
  cancelled: ['cancelled'],
};

const TAB_ICONS: Record<AdminTab, ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  orders: ShoppingBag,
  leads: PhoneCall,
  customers: Users,
  finance: Wallet,
  cod: Landmark,
  cms: LayoutTemplate,
  packages: PackageOpen,
  store: SlidersHorizontal,
  batches: Ticket,
  reviews: Star,
  chatbot: Bot,
  ecosystem: Plug,
  marketing: Megaphone,
  staff: UserCog,
  activity: ClipboardList,
};

const COMPACT_INPUT =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15';

export function AdminDashboardView({
  settings,
  onSettingsUpdated,
  onBackHome,
  initialUser = null,
  initialPermissions = null,
}: AdminDashboardViewProps) {
  const { setChatbotConfig } = useStorefront();

  const [user, setUser] = useState<AdminSessionUser | null>(initialUser);
  const [authReady, setAuthReady] = useState<boolean>(Boolean(initialUser));
  const [isAdmin, setIsAdmin] = useState<boolean>(Boolean(initialUser));
  const [myPerms, setMyPerms] = useState<Permission[] | null>(
    initialPermissions ?? (initialUser?.permissions?.length ? initialUser.permissions : null)
  );

  const [tab, setTab] = useState<AdminTab>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarFilter, setSidebarFilter] = useState('');
  const [commandOpen, setCommandOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [loadingData, setLoadingData] = useState(false);
  const [loadingTabExtra, setLoadingTabExtra] = useState(false);
  const loadedTabsRef = useRef<{ batches: boolean; reviews: boolean; webhook: boolean }>({
    batches: false,
    reviews: false,
    webhook: false,
  });

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [ordersTotal, setOrdersTotal] = useState<number | null>(null);
  const [ordersHasMore, setOrdersHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');
  const olderLoadedRef = useRef(false);
  const subscriberMaxRef = useRef(SUBSCRIBER_PAGE);
  const [subscribersHaveMore, setSubscribersHaveMore] = useState(false);
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [subscribers, setSubscribers] = useState<SubscriberRecord[]>([]);
  const [webhookInfo, setWebhookInfo] = useState<{
    configuredChannels: Record<string, boolean>;
    recentLogs: {
      orderNumber: string;
      channel: string;
      status: string;
      detail: string;
      timestamp: string;
    }[];
  } | null>(null);

  const [orderSearch, setOrderSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderFilterKey>('all');
  const [soundOn, setSoundOn] = useState(false);
  const [manualOrderOpen, setManualOrderOpen] = useState(false);
  const [newOrderToast, setNewOrderToast] = useState<{
    orderNumber: string;
    customerName: string;
    count: number;
  } | null>(null);
  const orderBaselineRef = useRef<number | null>(null);
  const [pipelineBusy, setPipelineBusy] = useState(false);
  const [pipelineMsg, setPipelineMsg] = useState('');
  const [partialAmount, setPartialAmount] = useState('');
  const [partialInputOrderId, setPartialInputOrderId] = useState<string | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [auditLogs, setAuditLogs] = useState<OrderAuditLogRecord[]>([]);
  const [loadingAuditLogs, setLoadingAuditLogs] = useState(false);
  const [reviewActionLoading, setReviewActionLoading] = useState(false);
  const [reviewMsg, setReviewMsg] = useState('');
  const [fetchedProof, setFetchedProof] = useState({ orderNumber: '', data: '', error: '' });

  const [courierPartnerDraft, setCourierPartnerDraft] = useState<CourierPartner>('steadfast');
  const [consignmentIdDraft, setConsignmentIdDraft] = useState('');
  const [courierUrlDraft, setCourierUrlDraft] = useState('');
  const [courierMarkShipped, setCourierMarkShipped] = useState(true);
  const [courierSaving, setCourierSaving] = useState(false);
  const [courierBooking, setCourierBooking] = useState(false);
  const [courierFeedback, setCourierFeedback] = useState('');

  const [refillReminders, setRefillReminders] = useState<RefillReminderDoc[]>([]);
  const [refillDueCount, setRefillDueCount] = useState(0);
  const [refillDispatchBusy, setRefillDispatchBusy] = useState(false);
  const [refillDispatchReport, setRefillDispatchReport] = useState('');

  // Editable Store Config Form
  const [draftSettings, setDraftSettings] = useState<StoreSettingsDoc>(settings);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState('');

  // New Batch & Coupon Forms
  const [batchDraft, setBatchDraft] = useState<BatchRecord>({
    ...DEFAULT_ACTIVE_BATCH,
    active: true,
  });
  const [editingBatchCode, setEditingBatchCode] = useState('');
  const [batchMsg, setBatchMsg] = useState('');
  const [couponDraft, setCouponDraft] = useState<CouponRecord>({
    code: '',
    discountPct: 0,
    minSubtotalBdt: 0,
    active: true,
    expiresAt: '',
    maxUses: 0,
    usedCount: 0,
    stackableWithAdvance: false,
    descriptionEn: '',
    startsAt: '',
    maxDiscountBdt: 0,
    freeDelivery: false,
  });
  const [couponMsg, setCouponMsg] = useState('');
  const [moderationMsg, setModerationMsg] = useState('');

  useEffect(() => {
    setDraftSettings(settings);
  }, [settings]);

  // Restore sidebar collapse & sound preferences once.
  useEffect(() => {
    try {
      setSoundOn(window.localStorage.getItem('dg-admin-sound') === '1');
      setSidebarCollapsed(window.localStorage.getItem('dg-admin-sidebar-collapsed') === '1');
    } catch {
      // storage unavailable
    }
  }, []);

  const toggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('dg-admin-sidebar-collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Single-auth pass-through: if AdminAuthGate already verified initialUser, skip redundant probes.
  useEffect(() => {
    let active = true;
    const unsub = subscribeToAuth(async (u) => {
      if (!active) return;
      if (!u) {
        setUser(null);
        setIsAdmin(false);
        setMyPerms(null);
        setAuthReady(true);
        return;
      }
      if (initialUser && u.uid === initialUser.uid) {
        setUser(u);
        setIsAdmin(true);
        if (initialPermissions) setMyPerms(initialPermissions);
        else if (u.permissions.length > 0) setMyPerms(u.permissions);
        setAuthReady(true);
        return;
      }
      setUser(u);
      const localOk = await checkIsAdminUser(u);
      if (!localOk) {
        if (active) {
          setIsAdmin(false);
          setAuthReady(true);
        }
        return;
      }
      if (u.permissions.length > 0) {
        if (active) {
          setMyPerms(u.permissions);
          setIsAdmin(true);
          setAuthReady(true);
        }
        return;
      }
      const verified = await verifyAdminSessionWithPermissions(u);
      if (!active) return;
      setMyPerms(verified.permissions);
      setIsAdmin(verified.ok);
      setAuthReady(true);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [initialUser, initialPermissions]);

  // Global keyboard shortcuts: Cmd/Ctrl+K for Command Palette, Escape for drawers.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (e.key !== 'Escape') return;
      if (commandOpen) {
        setCommandOpen(false);
      } else if (mobileNavOpen) {
        setMobileNavOpen(false);
      } else if (selectedOrder && typeof window !== 'undefined' && window.innerWidth < 1024) {
        setSelectedOrder(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commandOpen, mobileNavOpen, selectedOrder]);

  /** One page of orders from the server API. Null when the API cannot serve it. */
  const fetchOrderPageFromApi = async (idToken: string, after = '') => {
    try {
      const cursor = after ? `&after=${encodeURIComponent(after)}` : '';
      const res = await fetch(`/api/admin/orders?limit=${ORDER_PAGE}${cursor}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !Array.isArray(data.orders)) return null;
      return {
        orders: data.orders as OrderRecord[],
        totalCount: typeof data.totalCount === 'number' ? (data.totalCount as number) : null,
        hasMore: data.hasMore === true,
      };
    } catch {
      return null;
    }
  };

  const loadOlderOrders = async () => {
    const last = orders[orders.length - 1];
    if (!user || !last || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError('');
    try {
      const idToken = await user.getIdToken();
      let page = await fetchOrderPageFromApi(idToken, last.orderNumber);
      const isOwner = Boolean(myPerms && myPerms.includes('staff.manage'));
      if (!page && isOwner) {
        const list = await fetchAdminOrders(ORDER_PAGE, last.orderNumber);
        page = { orders: list, totalCount: ordersTotal, hasMore: list.length >= ORDER_PAGE };
      }
      if (!page) throw new Error('orders unavailable');
      const older = page.orders;
      olderLoadedRef.current = true;
      setOrders((prev) => mergeOrderPages(prev, older));
      setOrdersTotal(page.totalCount);
      setOrdersHasMore(page.hasMore);
    } catch {
      setOlderError('Could not load older orders. Please try again.');
    } finally {
      setLoadingOlder(false);
    }
  };

  const loadMoreSubscribers = async () => {
    const max = subscriberMaxRef.current + SUBSCRIBER_PAGE;
    try {
      const list = await fetchAdminSubscribers(max);
      subscriberMaxRef.current = max;
      setSubscribers(list);
      setSubscribersHaveMore(list.length >= max);
    } catch (err) {
      console.error('Failed loading subscribers:', err);
    }
  };

  const loadRefillReminders = useCallback(async () => {
    if (!user) return;
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/orders/refill-reminder/dispatch', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (res.ok) {
        const data = await res.json();
        setRefillReminders(Array.isArray(data.reminders) ? data.reminders : []);
        setRefillDueCount(Number(data.dueCount || 0));
      }
    } catch {
      // Non-blocking refresh
    }
  }, [user]);

  const loadBatchesAndCoupons = useCallback(async () => {
    setLoadingTabExtra(true);
    try {
      const [batchList, couponList] = await Promise.all([
        fetchAllBatches(),
        fetchAdminCoupons(),
      ]);
      setBatches(batchList);
      setCoupons(couponList);
      loadedTabsRef.current.batches = true;
    } catch (err) {
      console.error('Failed loading batches/coupons:', err);
    } finally {
      setLoadingTabExtra(false);
    }
  }, []);

  const loadReviewsAndSubscribers = useCallback(async () => {
    setLoadingTabExtra(true);
    try {
      const [revList, subList] = await Promise.all([
        fetchAdminReviews(),
        fetchAdminSubscribers(subscriberMaxRef.current),
      ]);
      setReviews(revList);
      setSubscribers(subList);
      setSubscribersHaveMore(subList.length >= subscriberMaxRef.current);
      await loadRefillReminders();
      loadedTabsRef.current.reviews = true;
    } catch (err) {
      console.error('Failed loading reviews/subscribers:', err);
    } finally {
      setLoadingTabExtra(false);
    }
  }, [loadRefillReminders]);

  /**
   * Fast initial workspace loader:
   * - Uses already-verified permissions (only queries /api/admin/me if missing)
   * - Fetches ONLY orders page 1 immediately so Overview & Orders paint fast
   * - Non-blocking webhook status fetch for Overview card
   * - Lazy tabs (batches/coupons, reviews/subscribers/refills) load on demand
   */
  const loadAdminWorkspace = useCallback(
    async (opts?: { forceCurrentTab?: boolean }) => {
      if (!user) return;
      setLoadingData(true);
      try {
        const idToken = await user.getIdToken().catch(() => '');

        let perms = myPerms;
        if (!perms && idToken) {
          const verified = await verifyAdminSessionWithPermissions(user);
          if (verified.permissions) {
            perms = verified.permissions;
            setMyPerms(verified.permissions);
          }
        }
        const isOwner = Boolean(perms === null || perms.includes('staff.manage'));

        let page: Awaited<ReturnType<typeof fetchOrderPageFromApi>> = null;
        if (idToken && (perms === null || perms.includes('orders.view'))) {
          page = await fetchOrderPageFromApi(idToken);
        }
        if (!page && isOwner) {
          const list = await fetchAdminOrders(ORDER_PAGE);
          page = { orders: list, totalCount: null, hasMore: list.length >= ORDER_PAGE };
        }
        const firstPage = page?.orders || [];
        const keepOlder = olderLoadedRef.current && firstPage.length > 0;
        setOrders((prev) => (keepOlder ? mergeOrderPages(firstPage, prev) : firstPage));
        setOrdersTotal(page?.totalCount ?? null);
        if (!keepOlder) setOrdersHasMore(page?.hasMore === true);

        // Non-blocking overview webhook status fetch (does not delay orders render).
        if (isOwner && idToken && (!loadedTabsRef.current.webhook || opts?.forceCurrentTab)) {
          loadedTabsRef.current.webhook = true;
          void fetch('/api/notifications/status', {
            headers: { Authorization: `Bearer ${idToken}` },
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (data) setWebhookInfo(data);
            })
            .catch(() => {
              // non-blocking
            });
        }

        if (opts?.forceCurrentTab && isOwner) {
          if (tab === 'batches') {
            void loadBatchesAndCoupons();
          } else if (tab === 'reviews') {
            void loadReviewsAndSubscribers();
          }
        }
      } catch (err) {
        console.error('Failed loading admin workspace:', err);
      } finally {
        setLoadingData(false);
      }
    },
    [user, myPerms, tab, loadBatchesAndCoupons, loadReviewsAndSubscribers]
  );

  // Initial orders load once authenticated.
  const initialLoadedRef = useRef(false);
  useEffect(() => {
    if (isAdmin && user && !initialLoadedRef.current) {
      initialLoadedRef.current = true;
      void loadAdminWorkspace();
    }
  }, [isAdmin, user, loadAdminWorkspace]);

  // Lazy-load secondary tab data on first visit.
  useEffect(() => {
    if (!isAdmin || !user) return;
    const isOwner = Boolean(myPerms === null || myPerms.includes('staff.manage'));
    if (!isOwner) return;
    if (tab === 'batches' && !loadedTabsRef.current.batches) {
      void loadBatchesAndCoupons();
    } else if (tab === 'reviews' && !loadedTabsRef.current.reviews) {
      void loadReviewsAndSubscribers();
    }
  }, [tab, isAdmin, user, myPerms, loadBatchesAndCoupons, loadReviewsAndSubscribers]);

  const playOrderBeep = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1175, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
      osc.onended = () => void ctx.close();
    } catch {
      // audio blocked or unsupported — the visual alert still shows
    }
  };

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    try {
      window.localStorage.setItem('dg-admin-sound', next ? '1' : '0');
    } catch {
      // ignore
    }
    if (next) playOrderBeep();
  };

  // New-order alerts: poll a tiny counter every minute while the tab is visible.
  useEffect(() => {
    if (!isAdmin || !user) return;
    if (myPerms && !myPerms.includes('orders.view')) return;
    let stopped = false;
    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/admin/signal', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (stopped || !res.ok || !data.ok) return;
        const sig = data.signal as {
          orderCount: number;
          latestOrderNumber: string;
          latestCustomerName: string;
        };
        const baseline = orderBaselineRef.current;
        orderBaselineRef.current = sig.orderCount;
        if (baseline !== null && sig.orderCount > baseline) {
          setNewOrderToast({
            orderNumber: sig.latestOrderNumber,
            customerName: sig.latestCustomerName,
            count: sig.orderCount - baseline,
          });
          if (window.localStorage.getItem('dg-admin-sound') === '1') playOrderBeep();
          void loadAdminWorkspace();
        }
      } catch {
        // alerts are best-effort
      }
    };
    void poll();
    const id = window.setInterval(poll, 60_000);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, user, myPerms]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsSavedMsg('');

    const p500 = Number(draftSettings.price500g || 0);
    const p1k = Number(draftSettings.price1kg || 0);

    if (p500 <= 0 || p1k <= 0) {
      setSettingsSavedMsg(
        '৫০০ গ্রাম ও ১ কেজির মূল্য অবশ্যই ০-এর বেশি হতে হবে। (Prices must be greater than 0).'
      );
      setSavingSettings(false);
      return;
    }

    try {
      const confirmedMap: Record<string, boolean> = {
        ...(draftSettings.ownerConfirmedFields || {}),
        price500g: p500 > 0,
        price1kg: p1k > 0,
        stock500g: draftSettings.stock500g >= 0,
        stock1kg: draftSettings.stock1kg >= 0,
        ...Object.fromEntries(
          DELIVERY_FEE_FIELDS.map(({ field }) => [
            field,
            (draftSettings[field] ?? 0) > 0 || isZoneMarkedFree(draftSettings, field),
          ])
        ),
        freeDeliveryThreshold: draftSettings.freeDeliveryThreshold > 0,
      };
      const rawCutoff = draftSettings.dispatchCutoffHourBst;
      const sanitizedCutoff =
        typeof rawCutoff === 'number' &&
        Number.isFinite(rawCutoff) &&
        rawCutoff >= 1 &&
        rawCutoff <= 23
          ? Math.round(rawCutoff)
          : undefined;

      const settingsToSave: StoreSettingsDoc = {
        ...draftSettings,
        price500g: p500,
        price1kg: p1k,
        ownerConfirmedFields: confirmedMap,
      };
      if (sanitizedCutoff !== undefined) {
        settingsToSave.dispatchCutoffHourBst = sanitizedCutoff;
      } else {
        delete settingsToSave.dispatchCutoffHourBst;
      }
      const saved = await saveStoreSettings(settingsToSave, settings);
      onSettingsUpdated(saved);
      setSettingsSavedMsg('Storefront pricing, stock, and delivery settings saved.');
    } catch (err) {
      let displayMsg = 'Failed to save store settings.';
      if (err instanceof StoreSettingsConflictError) {
        onSettingsUpdated(err.latest);
        const changes = err.conflicts
          .map((c) => `${c.key.replace('stock', '')}: was ${c.opened}, now ${c.live}`)
          .join('; ');
        displayMsg = `Nothing was saved because stock changed while this page was open (${changes}). The form now shows the latest values. Re-apply your changes and save again.`;
      } else if (err instanceof Error) {
        try {
          const parsed = JSON.parse(err.message) as { error?: string };
          displayMsg = parsed.error || err.message;
        } catch {
          displayMsg = err.message;
        }
      }
      setSettingsSavedMsg(displayMsg);
    } finally {
      setSavingSettings(false);
    }
  };

  const unsetZones = unsetDeliveryZones(settings);

  const countGroup = (key: Exclude<OrderFilterKey, 'all' | 'manual_review'>) =>
    orders.filter((o) => ORDER_FILTER_GROUPS[key].includes(o.status)).length;

  const loadOrderAuditLogs = async (orderNumber: string) => {
    if (!user) return;
    setLoadingAuditLogs(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(
        `/api/orders/manage?action=audit_logs&orderNumber=${encodeURIComponent(orderNumber)}`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      if (res.ok) {
        const data = await res.json();
        setAuditLogs(Array.isArray(data.logs) ? data.logs : []);
      } else {
        setAuditLogs([]);
      }
    } catch {
      setAuditLogs([]);
    } finally {
      setLoadingAuditLogs(false);
    }
  };

  const handleOrderPipelineUpdate = async (
    order: OrderRecord,
    patch: {
      status?: OrderStatus;
      collectionStatus?: CollectionStatus;
      collectedAmountBdt?: number;
      settlementStatus?: SettlementStatus;
      paymentStatus?: PaymentStatus;
    }
  ) => {
    if (!user || pipelineBusy) return;
    setPipelineBusy(true);
    setPipelineMsg('');
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/admin/orders/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ orderNumber: order.orderNumber, ...patch }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setPipelineMsg(data.error || `Update failed (HTTP ${res.status}).`);
        return;
      }
      const updated = data.order as Partial<OrderRecord>;
      setOrders((prev) =>
        prev.map((o) => (o.orderNumber === order.orderNumber ? { ...o, ...updated } : o))
      );
      setSelectedOrder((cur) =>
        cur && cur.orderNumber === order.orderNumber ? { ...cur, ...updated } : cur
      );
      setPipelineMsg(
        data.stockRestored ? 'Saved. Stock was restored for the cancelled order.' : 'Saved.'
      );
      setPartialAmount('');
      await loadOrderAuditLogs(order.orderNumber);
    } catch (err) {
      setPipelineMsg(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setPipelineBusy(false);
    }
  };

  useEffect(() => {
    if (selectedOrder) {
      setCourierPartnerDraft(selectedOrder.courierPartner || 'steadfast');
      setConsignmentIdDraft(selectedOrder.consignmentId || '');
      setCourierUrlDraft(selectedOrder.courierTrackingUrl || '');
      setCourierMarkShipped(isAwaitingShipment(selectedOrder.status));
      setCourierFeedback('');
      setReviewMsg('');
    }
    if (selectedOrder && user) {
      void loadOrderAuditLogs(selectedOrder.orderNumber);
    } else {
      setAuditLogs([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOrder?.orderNumber]);

  useEffect(() => {
    const orderNumber = selectedOrder?.orderNumber;
    if (
      !orderNumber ||
      !user ||
      selectedOrder.paymentMethod === 'cod' ||
      selectedOrder.paymentProofData
    ) {
      return;
    }
    let stale = false;
    (async () => {
      try {
        const idToken = await user.getIdToken();
        const res = await fetch(`/api/admin/orders?proofFor=${encodeURIComponent(orderNumber)}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await res.json().catch(() => ({}));
        if (stale) return;
        if (res.ok && data.ok) {
          setFetchedProof({ orderNumber, data: String(data.paymentProofData || ''), error: '' });
        } else {
          setFetchedProof({
            orderNumber,
            data: '',
            error: data.error || 'Could not load the payment screenshot.',
          });
        }
      } catch {
        if (!stale) {
          setFetchedProof({
            orderNumber,
            data: '',
            error: 'Could not load the payment screenshot.',
          });
        }
      }
    })();
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOrder?.orderNumber]);

  const shownProof =
    selectedOrder?.paymentProofData ||
    (fetchedProof.orderNumber === selectedOrder?.orderNumber ? fetchedProof.data : '');

  const handleAdminRiskDecision = async (
    order: OrderRecord,
    action: 'admin_review_approve' | 'admin_review_reject'
  ) => {
    if (!user || reviewActionLoading) return;
    if (
      action === 'admin_review_reject' &&
      !window.confirm(
        `Reject and cancel order ${order.orderNumber} (${formatBdt(order.totalBdt)})? A cancelled order cannot be reopened.`
      )
    ) {
      return;
    }
    setReviewMsg('');
    setReviewActionLoading(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/orders/manage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action,
          orderNumber: order.orderNumber,
          phone: order.phone,
          reason:
            action === 'admin_review_approve'
              ? 'Admin approved manual risk review.'
              : 'Admin rejected flagged order during manual review.',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        const nextStatus: OrderStatus =
          (data.nextStatus as OrderStatus | undefined) ??
          (action === 'admin_review_reject' ? 'cancelled' : order.status);
        const nextReviewStatus = action === 'admin_review_approve' ? 'approved' : 'rejected';
        setOrders((prev) =>
          prev.map((o) =>
            o.orderNumber === order.orderNumber
              ? { ...o, status: nextStatus, reviewStatus: nextReviewStatus }
              : o
          )
        );
        if (selectedOrder?.orderNumber === order.orderNumber) {
          setSelectedOrder({ ...order, status: nextStatus, reviewStatus: nextReviewStatus });
        }
        await loadOrderAuditLogs(order.orderNumber);
      } else {
        setReviewMsg(
          data.messageEn || data.error || `Could not complete the review (HTTP ${res.status}).`
        );
      }
    } catch (err) {
      setReviewMsg(err instanceof Error ? err.message : 'Could not complete the review.');
    } finally {
      setReviewActionLoading(false);
    }
  };

  const handleSaveCourier = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedOrder || !user || courierSaving) return;
    setCourierSaving(true);
    setCourierFeedback('');
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/orders/manage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'admin_update_courier',
          orderNumber: selectedOrder.orderNumber,
          courierPartner: courierPartnerDraft,
          consignmentId: consignmentIdDraft.trim(),
          courierTrackingUrl: courierUrlDraft.trim(),
          markShipped: courierMarkShipped,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setCourierFeedback(data.messageEn || data.error || 'Could not update courier.');
        return;
      }
      const nextStatus = (data.nextStatus as OrderStatus) || selectedOrder.status;
      const updatedFields: Partial<OrderRecord> = {
        status: nextStatus,
        courierPartner: data.courierPartner || courierPartnerDraft,
        consignmentId: data.consignmentId ?? consignmentIdDraft.trim(),
        courierTrackingUrl: data.courierTrackingUrl ?? courierUrlDraft.trim(),
        dispatchedAtIso: data.dispatchedAtIso || selectedOrder.dispatchedAtIso,
      };
      setOrders((prev) =>
        prev.map((o) =>
          o.orderNumber === selectedOrder.orderNumber ? { ...o, ...updatedFields } : o
        )
      );
      setSelectedOrder({ ...selectedOrder, ...updatedFields });
      if (data.courierTrackingUrl) setCourierUrlDraft(data.courierTrackingUrl);
      setCourierFeedback(data.messageEn || 'Courier updated.');
      await loadOrderAuditLogs(selectedOrder.orderNumber);
    } catch (err) {
      setCourierFeedback(err instanceof Error ? err.message : 'Courier update failed.');
    } finally {
      setCourierSaving(false);
    }
  };

  const handleAutoBookCourier = async () => {
    if (!selectedOrder || !user || courierBooking || courierPartnerDraft === 'manual') return;
    setCourierBooking(true);
    setCourierFeedback('');
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/courier/book', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          orderNumber: selectedOrder.orderNumber,
          partner: courierPartnerDraft,
          markShipped: courierMarkShipped,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setCourierFeedback(
          data.error || `Could not auto-book with ${courierPartnerDraft.toUpperCase()} API.`
        );
        return;
      }
      const nextStatus = (data.nextStatus as OrderStatus) || selectedOrder.status;
      const updatedFields: Partial<OrderRecord> = {
        status: nextStatus,
        courierPartner: data.partner || courierPartnerDraft,
        consignmentId: data.consignmentId || '',
        courierTrackingUrl: data.courierTrackingUrl || '',
        dispatchedAtIso: data.dispatchedAtIso || selectedOrder.dispatchedAtIso,
      };
      setOrders((prev) =>
        prev.map((o) =>
          o.orderNumber === selectedOrder.orderNumber ? { ...o, ...updatedFields } : o
        )
      );
      setSelectedOrder({ ...selectedOrder, ...updatedFields });
      if (data.consignmentId) setConsignmentIdDraft(data.consignmentId);
      if (data.courierTrackingUrl) setCourierUrlDraft(data.courierTrackingUrl);
      setCourierFeedback(data.messageEn || 'Parcel booked via live courier API.');
      await loadOrderAuditLogs(selectedOrder.orderNumber);
    } catch (err) {
      setCourierFeedback(err instanceof Error ? err.message : 'Live courier booking failed.');
    } finally {
      setCourierBooking(false);
    }
  };

  const handleDispatchRefillQueue = async (dryRun: boolean) => {
    if (!user || refillDispatchBusy) return;
    setRefillDispatchBusy(true);
    setRefillDispatchReport('');
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/orders/refill-reminder/dispatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ dryRun }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 207) {
        setRefillDispatchReport(data.error || 'Refill dispatch failed.');
        return;
      }
      setRefillDispatchReport(
        dryRun
          ? `Dry run: ${data.dueCount ?? 0} due out of ${data.totalActive ?? 0} active opt-in reminders.`
          : `Processed ${data.dueCount ?? 0} due: ${data.dispatchedCount ?? 0} dispatched/logged, ${data.failedCount ?? 0} failed.`
      );
      await loadRefillReminders();
    } catch (err) {
      setRefillDispatchReport(err instanceof Error ? err.message : 'Dispatch error.');
    } finally {
      setRefillDispatchBusy(false);
    }
  };

  const handleExportOrdersCsv = () => {
    const csv = buildOrdersCsv(filteredOrders);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `desi-ghee-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const moderateReview = async (rev: ReviewRecord, status: 'approved' | 'rejected') => {
    setModerationMsg('');
    try {
      await moderateAdminReview(rev.id, status, rev.verifiedPurchase);
      setReviews((prev) => prev.map((r) => (r.id === rev.id ? { ...r, status } : r)));
    } catch {
      setModerationMsg('Could not update the review. Check your connection and permissions.');
    }
  };

  const deleteReview = async (rev: ReviewRecord) => {
    if (!window.confirm(`Delete the review by ${rev.customerName}? This cannot be undone.`)) return;
    setModerationMsg('');
    try {
      await deleteAdminReview(rev.id);
      setReviews((prev) => prev.filter((r) => r.id !== rev.id));
    } catch {
      setModerationMsg('Could not delete the review. Check your connection and permissions.');
    }
  };

  const handleSaveBatch = async (e: FormEvent) => {
    e.preventDefault();
    setBatchMsg('');
    const code = batchDraft.batchCode.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) {
      setBatchMsg('Batch code must be 3 to 40 characters: letters, numbers, - or _.');
      return;
    }
    if (
      editingBatchCode !== code &&
      batches.some((b) => b.batchCode === code) &&
      !window.confirm(
        `Batch ${code} already exists. Replace the whole record with what is in the form? Press Cancel and use Edit to change only some fields.`
      )
    ) {
      return;
    }
    try {
      await saveBatchRecord({ ...batchDraft, batchCode: code });
      setEditingBatchCode(code);
      setBatches(await fetchAllBatches());
      setBatchMsg(`Batch ${code} saved.`);
    } catch {
      setBatchMsg(
        'Could not save the batch record. Check your connection and permissions, then try again.'
      );
    }
  };

  const handleEditBatch = (b: BatchRecord) => {
    setBatchDraft({ ...DEFAULT_ACTIVE_BATCH, ...b });
    setEditingBatchCode(b.batchCode);
    setBatchMsg(`Editing ${b.batchCode}. Change what you need, then save.`);
  };

  const handleSaveCoupon = async (e: FormEvent) => {
    e.preventDefault();
    setCouponMsg('');
    try {
      const token = user ? await user.getIdToken() : '';
      const res = await fetch('/api/admin/coupons', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(couponDraft),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setCouponMsg(data.error || `Could not save coupon (HTTP ${res.status}).`);
        return;
      }
      setCouponMsg('Coupon saved.');
      setCoupons(await fetchAdminCoupons());
    } catch (err) {
      setCouponMsg(err instanceof Error ? err.message : 'Could not save coupon.');
    }
  };

  const handleEditCoupon = (c: CouponRecord) => {
    setCouponDraft({
      ...c,
      active: c.active !== false,
      expiresAt: c.expiresAt || '',
      startsAt: (c.startsAt || '').slice(0, 10),
      maxUses: c.maxUses ?? 0,
      maxDiscountBdt: c.maxDiscountBdt ?? 0,
      freeDelivery: Boolean(c.freeDelivery),
      stackableWithAdvance: c.stackableWithAdvance !== false,
      descriptionEn: c.descriptionEn || '',
    });
    setCouponMsg(`Editing ${c.code}. Change what you need, then save.`);
  };

  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      if (statusFilter === 'manual_review') {
        if (o.reviewStatus !== 'manual_review') return false;
      } else if (
        statusFilter !== 'all' &&
        !ORDER_FILTER_GROUPS[statusFilter].includes(o.status)
      ) {
        return false;
      }
      if (orderSearch.trim()) {
        const q = orderSearch.trim().toLowerCase();
        return (
          o.orderNumber.toLowerCase().includes(q) ||
          o.phone.includes(q) ||
          o.customerName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [orders, orderSearch, statusFilter]);

  const metrics = useMemo(() => {
    const totalSales = orders
      .filter((o) => o.status !== 'cancelled')
      .reduce((s, o) => s + o.totalBdt, 0);
    const pending = orders.filter((o) => o.status === 'pending').length;
    const confirmed = orders.filter((o) => o.status === 'confirmed').length;
    const delivered = orders.filter((o) => o.status === 'delivered').length;
    const manualReview = orders.filter((o) => o.reviewStatus === 'manual_review').length;
    return { total: orders.length, pending, confirmed, delivered, manualReview, totalSales };
  }, [orders]);

  const adminNav = useMemo(() => {
    const base = filterAdminNavGroups(myPerms);
    const q = sidebarFilter.trim().toLowerCase();
    if (!q) return base;
    return base
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (i) =>
            i.label.toLowerCase().includes(q) ||
            i.group.toLowerCase().includes(q) ||
            i.keywords.some((kw) => kw.includes(q))
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [myPerms, sidebarFilter]);

  const activeNavMeta = useMemo(() => findNavMeta(tab), [tab]);

  if (!authReady) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50">
        <Loader2 className="h-6 w-6 animate-spin text-emerald-600" aria-label="Loading admin" />
      </div>
    );
  }

  if (!user || !isAdmin) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-slate-50 px-4 text-center">
        <p className="text-sm font-medium text-slate-800">Your admin session has ended.</p>
        <button
          type="button"
          onClick={onBackHome}
          className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-medium text-white hover:bg-emerald-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Return to Storefront</span>
        </button>
      </main>
    );
  }

  const settingsDirty = JSON.stringify(draftSettings) !== JSON.stringify(settings);
  const pendingReviewCount = reviews.filter((r) => r.status === 'pending').length;
  const lowStockVariants = (
    [
      ['500g', settings.stock500g],
      ['1kg', settings.stock1kg],
    ] as [string, number][]
  ).filter(([, stock]) => Number(stock) <= 10);

  const getBadgeForTab = (id: AdminTab): number | undefined => {
    if (id === 'orders') return metrics.pending;
    if (id === 'reviews') return pendingReviewCount;
    return undefined;
  };

  const renderNav = (collapsed: boolean, onNavigate?: () => void) => (
    <div className="flex min-h-0 flex-1 flex-col">
      {!collapsed ? (
        <div className="px-3 pt-3 pb-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={sidebarFilter}
              onChange={(e) => setSidebarFilter(e.target.value)}
              placeholder="Filter menu…"
              aria-label="Filter navigation sections"
              className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/15"
            />
          </div>
        </div>
      ) : (
        <div className="flex justify-center pt-3 pb-1">
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            title="Quick jump (⌘K)"
            aria-label="Open quick navigation search"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <Search className="h-4 w-4" />
          </button>
        </div>
      )}

      <nav
        className={`flex-1 overflow-y-auto py-3 ${collapsed ? 'space-y-3 px-2' : 'space-y-4 px-3'}`}
        aria-label="Admin sections"
      >
        {adminNav.map((group) => (
          <div key={group.group}>
            {!collapsed && (
              <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-400">
                {group.group}
              </p>
            )}
            <div className="space-y-0.5">
              {group.items.map(({ id, label }) => {
                const Icon = TAB_ICONS[id];
                const active = tab === id;
                const badge = getBadgeForTab(id);
                return (
                  <button
                    key={id}
                    type="button"
                    title={collapsed ? label : undefined}
                    onClick={() => {
                      setTab(id);
                      onNavigate?.();
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={`group flex min-h-[36px] w-full items-center rounded-lg text-[13px] transition-colors ${
                      collapsed ? 'justify-center px-0 py-2' : 'gap-2.5 px-2.5 py-1.5 text-left'
                    } ${
                      active
                        ? 'bg-emerald-50 font-semibold text-emerald-700'
                        : 'font-medium text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? 'text-emerald-600' : 'text-slate-400 group-hover:text-slate-700'
                      }`}
                    />
                    {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
                    {!collapsed && typeof badge === 'number' && badge > 0 && (
                      <span
                        className={`font-mono text-[11px] font-semibold tabular-nums ${
                          active ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {adminNav.length === 0 && !collapsed && (
          <p className="px-2.5 py-4 text-xs text-slate-400">No sections match.</p>
        )}
      </nav>
    </div>
  );

  const renderNavFooter = (collapsed: boolean, onNavigate?: () => void) => (
    <div
      className={`border-t border-slate-200 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${
        collapsed ? 'space-y-1.5 p-2' : 'space-y-1 p-3'
      }`}
    >
      {!collapsed && (
        <div className="px-2.5 pb-1.5">
          <p className="truncate text-xs font-medium text-slate-800">{user.email}</p>
          <p className="truncate text-[11px] capitalize text-slate-400">{user.role}</p>
        </div>
      )}
      <button
        type="button"
        title={collapsed ? 'View storefront' : undefined}
        onClick={() => {
          onNavigate?.();
          onBackHome();
        }}
        className={`flex min-h-[36px] w-full items-center rounded-lg text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 ${
          collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
        }`}
      >
        <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        {!collapsed && <span>View storefront</span>}
      </button>
      <button
        type="button"
        title={collapsed ? 'Sign out' : undefined}
        onClick={() => {
          onNavigate?.();
          signOutAdmin();
        }}
        className={`flex min-h-[36px] w-full items-center rounded-lg text-xs font-medium text-slate-600 transition-colors hover:bg-red-50 hover:text-red-700 ${
          collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
        }`}
      >
        <LogOut className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        {!collapsed && <span>Sign out</span>}
      </button>
    </div>
  );

  const sidebarDesktopWidth = sidebarCollapsed ? 'lg:w-[68px]' : 'lg:w-[248px]';
  const mainDesktopPadding = sidebarCollapsed ? 'lg:pl-[68px]' : 'lg:pl-[248px]';
  const stickyBarDesktopOffset = sidebarCollapsed ? 'lg:left-[68px]' : 'lg:left-[248px]';

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900">
      <AdminCommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        permissions={myPerms}
        orders={orders}
        onSelectTab={(nextTab) => setTab(nextTab)}
        onSelectOrder={(order) => {
          setTab('orders');
          setSelectedOrder(order);
        }}
      />

      {/* Desktop collapsible sidebar (>= 1024px) */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-slate-200 bg-white transition-[width] duration-150 lg:flex ${sidebarDesktopWidth}`}
      >
        <div
          className={`flex h-14 shrink-0 items-center border-b border-slate-200 ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!sidebarCollapsed && (
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-600 font-mono text-[11px] font-semibold text-white">
                DG
              </span>
              <span className="truncate text-sm font-semibold tracking-tight text-slate-900">
                Desi Ghee
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={toggleSidebarCollapse}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>
        {renderNav(sidebarCollapsed)}
        {renderNavFooter(sidebarCollapsed)}
      </aside>

      {/* Mobile & tablet slide-over navigation (< 1024px) */}
      {mobileNavOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px]"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Admin navigation"
            className="relative z-10 flex h-dvh w-72 max-w-[85vw] flex-col border-r border-slate-200 bg-white shadow-xl"
          >
            <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600 font-mono text-[11px] font-semibold text-white">
                  DG
                </span>
                <p className="text-sm font-semibold text-slate-900">Desi Ghee Admin</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close admin menu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderNav(false, () => setMobileNavOpen(false))}
            {renderNavFooter(false, () => setMobileNavOpen(false))}
          </aside>
        </div>
      )}

      <div className={`transition-[padding] duration-150 ${mainDesktopPadding}`}>
        {manualOrderOpen && (
          <ManualOrderModal
            open={manualOrderOpen}
            onClose={() => setManualOrderOpen(false)}
            getIdToken={async () => (user ? user.getIdToken() : '')}
            onCreated={() => {
              void loadAdminWorkspace();
              setPipelineMsg('');
            }}
          />
        )}

        {newOrderToast && (
          <div
            role="status"
            aria-live="polite"
            className="no-print fixed right-4 top-16 z-50 flex max-w-sm items-start gap-3 rounded-xl border border-emerald-200 bg-white p-4 shadow-lg"
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900">
                {newOrderToast.count > 1
                  ? `${newOrderToast.count} new orders`
                  : 'New order received'}
              </p>
              <p className="mt-0.5 truncate text-xs text-slate-500">
                <span className="font-mono font-medium text-slate-700">
                  {newOrderToast.orderNumber}
                </span>
                {newOrderToast.customerName ? ` · ${newOrderToast.customerName}` : ''}
              </p>
              <button
                type="button"
                onClick={() => {
                  setTab('orders');
                  setNewOrderToast(null);
                }}
                className="mt-2.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
              >
                View orders
              </button>
            </div>
            <button
              type="button"
              onClick={() => setNewOrderToast(null)}
              aria-label="Dismiss"
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Sticky 56px Top Bar */}
        <header className="no-print sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open admin menu"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>
              <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="hidden whitespace-nowrap text-slate-400 sm:inline">
                  {activeNavMeta.group}
                </span>
                <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
                  /
                </span>
                <h1 className="truncate font-semibold text-slate-900">{activeNavMeta.label}</h1>
              </nav>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-800"
                aria-label="Quick jump search"
              >
                <Search className="h-3.5 w-3.5 text-slate-400" />
                <span className="hidden md:inline">Quick jump…</span>
                <kbd className="hidden rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-400 md:inline">
                  ⌘K
                </kbd>
              </button>

              {(myPerms === null || myPerms.includes('orders.view')) && (
                <button
                  type="button"
                  onClick={() => setManualOrderOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white transition-colors hover:bg-emerald-700 shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">New order</span>
                </button>
              )}

              <button
                type="button"
                onClick={toggleSound}
                aria-pressed={soundOn}
                aria-label={soundOn ? 'Turn order alert sound off' : 'Turn order alert sound on'}
                title={soundOn ? 'Order alert sound: on' : 'Order alert sound: off'}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
              >
                {soundOn ? (
                  <Volume2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <VolumeX className="h-4 w-4 text-slate-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void loadAdminWorkspace({ forceCurrentTab: true })}
                disabled={loadingData || loadingTabExtra}
                aria-label="Refresh data"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-slate-500 ${
                    loadingData || loadingTabExtra ? 'animate-spin text-emerald-600' : ''
                  }`}
                />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>
        </header>

        <section className="mx-auto min-h-[calc(100dvh-56px)] max-w-[1440px] px-4 py-5 sm:px-6 sm:py-6">
          {/* TAB 1: OVERVIEW */}
          {tab === 'overview' && (
            <div className="space-y-5">
              <PageHeader
                title="Overview"
                description="Today's operational metrics, revenue pulse, and active alerts."
                actions={<HelpInfoButton section="overview" />}
              />

              {/* Needs attention */}
              {(unsetZones.length > 0 ||
                metrics.manualReview > 0 ||
                lowStockVariants.length > 0 ||
                refillDueCount > 0 ||
                pendingReviewCount > 0) && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                  <p className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    <span>Needs your attention</span>
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {unsetZones.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setTab('store')}
                        className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100/60"
                      >
                        Delivery charge not set, orders refused: {unsetZones.join(', ')}
                      </button>
                    )}
                    {metrics.manualReview > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setStatusFilter('manual_review');
                          setTab('orders');
                        }}
                        className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100/60"
                      >
                        {metrics.manualReview} order{metrics.manualReview > 1 ? 's' : ''} in risk
                        review
                      </button>
                    )}
                    {lowStockVariants.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setTab('store')}
                        className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100/60"
                      >
                        Low stock: {lowStockVariants.map(([w, s]) => `${w} (${s})`).join(', ')}
                      </button>
                    )}
                    {pendingReviewCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setTab('reviews')}
                        className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100/60"
                      >
                        {pendingReviewCount} review{pendingReviewCount > 1 ? 's' : ''} awaiting
                        moderation
                      </button>
                    )}
                    {refillDueCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setTab('reviews')}
                        className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100/60"
                      >
                        {refillDueCount} refill reminder{refillDueCount > 1 ? 's' : ''} due
                      </button>
                    )}
                  </div>
                </div>
              )}

              <OverviewAnalytics
                orders={orders}
                olderOrdersFrom={
                  ordersHasMore ? orders[orders.length - 1]?.createdAt : undefined
                }
                canSeeMoney={myPerms === null || myPerms.includes('finance.view')}
                canSeeLeads={myPerms === null || myPerms.includes('leads.manage')}
                getIdToken={async () => (user ? user.getIdToken() : '')}
                onNavigate={(target) => setTab(target)}
              />

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card
                  title="Recent orders"
                  description="Latest 6 orders"
                  className="lg:col-span-2"
                  bodyClassName="p-0"
                  action={
                    <button
                      type="button"
                      onClick={() => setTab('orders')}
                      className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline"
                    >
                      <span>View all</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  }
                >
                  {loadingData && orders.length === 0 ? (
                    <div className="divide-y divide-slate-100 px-4">
                      {[0, 1, 2, 3].map((i) => (
                        <div key={i} className="flex h-12 items-center justify-between gap-4">
                          <div className="h-3.5 w-44 rounded bg-slate-100" />
                          <div className="h-3.5 w-20 rounded bg-slate-200/70" />
                        </div>
                      ))}
                    </div>
                  ) : orders.length === 0 ? (
                    <div className="p-4">
                      <EmptyState
                        title="No orders yet"
                        description="New orders from the storefront and chatbot will appear here."
                      />
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {orders.slice(0, 6).map((o) => (
                        <li key={o.orderNumber}>
                          <button
                            type="button"
                            onClick={() => {
                              setTab('orders');
                              setSelectedOrder(o);
                            }}
                            className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-slate-50 sm:px-5"
                          >
                            <div className="min-w-0">
                              <p className="font-mono text-xs font-semibold text-slate-900">
                                {o.orderNumber}
                              </p>
                              <p className="truncate text-xs text-slate-500">
                                {o.customerName} · {o.itemsSummary || `${o.weight} × ${o.qty}`}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <StatusBadge status={o.status} />
                              <span className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                                {formatBdt(o.totalBdt)}
                              </span>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                <Card title="Order notifications" description="Owner webhook dispatch log">
                  <div className="space-y-2 text-xs">
                    {webhookInfo?.recentLogs?.slice(0, 6).map((log, i) => (
                      <div
                        key={i}
                        className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono">
                          <span className="truncate font-medium text-slate-800">
                            {log.orderNumber || 'Order'}
                          </span>
                          <StatusBadge
                            status={log.status}
                            tone={
                              log.status === 'sent'
                                ? 'green'
                                : log.status === 'failed'
                                  ? 'red'
                                  : 'neutral'
                            }
                          />
                        </div>
                        <p className="mt-1 text-slate-500">{log.detail}</p>
                      </div>
                    ))}
                    {(!webhookInfo || webhookInfo.recentLogs.length === 0) && (
                      <EmptyState
                        title="No dispatches yet"
                        description="Set OWNER_WEBHOOK_URL, GOOGLE_SHEETS_WEBHOOK_URL or WHATSAPP_WEBHOOK_URL on the server to get order alerts."
                      />
                    )}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {/* TAB 2: ORDERS & PRINT RECEIPT */}
          {tab === 'orders' && (
            <div className="space-y-4">
              <PageHeader
                title="Orders"
                description="High-density order queue with split receipt, courier dispatch, and COD controls."
                actions={
                  <>
                    <HelpInfoButton section="orders" />
                    <button
                      type="button"
                      onClick={handleExportOrdersCsv}
                      disabled={filteredOrders.length === 0}
                      className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5 text-slate-500" />
                      <span>Export CSV ({filteredOrders.length})</span>
                    </button>
                  </>
                }
              />

              {ordersHasMore ? (
                <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                  <span>
                    Showing the latest <strong className="font-mono">{orders.length}</strong>
                    {ordersTotal !== null && ordersTotal > orders.length ? (
                      <>
                        {' '}
                        of <strong className="font-mono">{ordersTotal}</strong>
                      </>
                    ) : null}{' '}
                    orders. Search, counts, and CSV export cover loaded orders.
                    {olderError && (
                      <span className="mt-1 block font-medium text-red-700">{olderError}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    disabled={loadingOlder || loadingData}
                    onClick={() => void loadOlderOrders()}
                    className="h-8 whitespace-nowrap rounded-lg border border-amber-300 bg-white px-3 font-medium text-amber-900 hover:bg-amber-100/60 disabled:opacity-60"
                  >
                    {loadingOlder ? 'Loading…' : 'Load older orders'}
                  </button>
                </div>
              ) : ordersTotal !== null && ordersTotal > orders.length ? (
                <div className="no-print rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                  {ordersTotal - orders.length} order(s) are not in this list, usually because they
                  have no order date. Running scripts/backfill-timestamps.mjs adds the missing
                  dates.
                </div>
              ) : null}

              <div className="no-print space-y-2.5">
                <div className="relative max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder="Search order #, phone, or customer…"
                    aria-label="Search orders"
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15"
                  />
                </div>
                <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
                  {(
                    [
                      ['all', 'All', orders.length],
                      ['pending', 'Pending', metrics.pending],
                      ['confirmed', 'Confirmed', metrics.confirmed],
                      ['packaging', 'Packaging', countGroup('packaging')],
                      ['ready_to_ship', 'Ready to ship', countGroup('ready_to_ship')],
                      ['in_transit', 'With courier', countGroup('in_transit')],
                      ['delivered', 'Delivered', metrics.delivered],
                      ['problem', 'Failed / returned', countGroup('problem')],
                      ['cancelled', 'Cancelled', countGroup('cancelled')],
                      ['manual_review', 'Risk review', metrics.manualReview],
                    ] as [typeof statusFilter, string, number][]
                  ).map(([value, label, count]) => (
                    <FilterChip
                      key={value}
                      active={statusFilter === value}
                      onClick={() => setStatusFilter(value)}
                      count={count}
                    >
                      {label}
                    </FilterChip>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                <div
                  className={`no-print overflow-hidden rounded-xl border border-slate-200 bg-white ${
                    selectedOrder ? 'lg:col-span-7' : 'lg:col-span-12'
                  }`}
                >
                  {filteredOrders.length > 0 && (
                    <div className="hidden grid-cols-[1.45fr_1fr_auto] gap-4 border-b border-slate-200 bg-slate-50 px-4 py-2 text-[11px] font-semibold text-slate-500 md:grid">
                      <span>Order &amp; Customer</span>
                      <span>Status &amp; Payment</span>
                      <span className="text-right">Total</span>
                    </div>
                  )}
                  <ul className="divide-y divide-slate-100">
                    {filteredOrders.map((order) => {
                      const isSelected = selectedOrder?.orderNumber === order.orderNumber;
                      return (
                        <li key={order.orderNumber}>
                          <button
                            type="button"
                            onClick={() => setSelectedOrder(order)}
                            aria-current={isSelected ? 'true' : undefined}
                            className={`grid w-full cursor-pointer grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 px-4 py-2.5 text-left transition-colors md:grid-cols-[1.45fr_1fr_auto] md:items-center ${
                              isSelected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs font-semibold text-slate-900">
                                  {order.orderNumber}
                                </span>
                                {order.reviewStatus === 'manual_review' && (
                                  <StatusBadge
                                    status="manual_review"
                                    label={`Risk ${order.riskScore ?? 0}`}
                                  />
                                )}
                                {order.duplicateWarning && (
                                  <StatusBadge status="duplicate" label="Duplicate?" tone="amber" />
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-xs text-slate-500">
                                {order.customerName} ·{' '}
                                <span className="font-mono">{order.phone}</span> · {order.district}
                              </p>
                            </div>
                            <span className="text-right font-mono text-xs font-semibold tabular-nums text-slate-900 md:order-3">
                              {formatBdt(order.totalBdt)}
                            </span>
                            <div className="col-span-2 flex flex-wrap items-center gap-1.5 md:col-span-1 md:order-2">
                              <StatusBadge
                                status={order.status}
                                label={ORDER_STATUS_LABELS[order.status]}
                              />
                              {order.status === 'delivered' && order.paymentMethod === 'cod' && (
                                <StatusBadge
                                  status={order.collectionStatus || 'awaiting'}
                                  label={COLLECTION_LABELS[order.collectionStatus || 'awaiting']}
                                />
                              )}
                              <span className="text-[11px] font-medium text-slate-500">
                                {order.paymentStatus === 'cod_due'
                                  ? 'COD due'
                                  : `${order.paymentMethod.toUpperCase()} · ${order.paymentStatus.replace(/_/g, ' ')}`}
                              </span>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {filteredOrders.length === 0 && (
                    <div className="p-4">
                      <EmptyState
                        title="No matching orders"
                        description="Try a different search or clear the status filter."
                      />
                    </div>
                  )}
                </div>

                {selectedOrder && (
                  <div
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setSelectedOrder(null);
                    }}
                    className="fixed inset-0 z-40 flex justify-end bg-slate-900/40 backdrop-blur-[2px] lg:static lg:inset-auto lg:z-auto lg:col-span-5 lg:block lg:bg-transparent lg:backdrop-blur-none"
                  >
                    <div className="h-dvh w-full max-w-lg overflow-y-auto overscroll-contain bg-white p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl lg:sticky lg:top-[72px] lg:max-h-[calc(100dvh-96px)] lg:max-w-none lg:rounded-xl lg:border lg:border-slate-200 lg:p-5 lg:shadow-none">
                      <div className="sticky top-0 z-10 -mx-5 -mt-5 mb-4 flex items-start justify-between gap-2 border-b border-slate-200 bg-white/95 px-5 py-3.5 backdrop-blur-xs lg:static lg:mx-0 lg:mt-0 lg:mb-0 lg:border-b-0 lg:bg-transparent lg:p-0">
                        <div>
                          <p className="text-[11px] font-medium text-emerald-700">
                            Order Receipt &amp; Controls
                          </p>
                          <h3 className="font-mono mt-0.5 text-lg font-semibold text-slate-900">
                            {selectedOrder.orderNumber}
                          </h3>
                        </div>
                        <div className="no-print flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => window.print()}
                            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Printer className="h-3.5 w-3.5 text-slate-500" />
                            <span className="hidden sm:inline">Print Receipt</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedOrder(null)}
                            aria-label="Close order details"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="no-print mt-3 flex flex-wrap gap-1.5">
                        {(
                          [
                            ['invoice', 'Invoice'],
                            ['packing_slip', 'Packing slip'],
                            ['label', 'Thermal label'],
                          ] as [OrderDocKind, string][]
                        ).map(([kind, label]) => (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => {
                              const html = buildOrderDocument(kind, selectedOrder, {
                                name: 'Desi Ghee',
                                phone: settings.supportPhone || '',
                                address: settings.businessAddress || '',
                              });
                              if (!printOrderDocument(html)) {
                                setPipelineMsg('Unable to open print preview in this browser.');
                              }
                            }}
                            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100"
                          >
                            <Printer className="h-3 w-3 text-emerald-600" />
                            <span>{label}</span>
                          </button>
                        ))}
                      </div>

                      <dl className="mt-4 space-y-2 border-y border-slate-200 py-3.5 text-xs">
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-slate-500">Customer</dt>
                          <dd className="text-right font-medium text-slate-900">
                            {selectedOrder.customerName}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-slate-500">Phone</dt>
                          <dd className="font-mono text-right text-slate-800">
                            {selectedOrder.phone}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-slate-500">Address</dt>
                          <dd className="max-w-[230px] break-words text-right text-slate-700">
                            {selectedOrder.address}, {selectedOrder.area}, {selectedOrder.district}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-slate-500">Jar &amp; Qty</dt>
                          <dd className="font-mono text-right text-slate-800">
                            {selectedOrder.itemsSummary ||
                              `${selectedOrder.weight} × ${selectedOrder.qty}`}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-slate-500">Payment</dt>
                          <dd className="font-mono text-right uppercase break-all text-slate-800">
                            {selectedOrder.paymentMethod}{' '}
                            {selectedOrder.txnId ? `(${selectedOrder.txnId})` : ''}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3 pt-1 font-semibold">
                          <dt className="shrink-0 text-slate-900">Total</dt>
                          <dd className="font-mono text-sm tabular-nums text-emerald-700">
                            {formatBdt(selectedOrder.totalBdt)}
                          </dd>
                        </div>
                      </dl>

                      {shownProof.startsWith('data:image/') && (
                        <div className="mt-3.5">
                          <p className="mb-1.5 text-xs font-medium text-slate-600">
                            Attached MFS Proof:
                          </p>
                          <img
                            src={shownProof}
                            alt="Payment proof screenshot"
                            className="max-h-48 rounded-lg border border-slate-200"
                          />
                        </div>
                      )}
                      {fetchedProof.orderNumber === selectedOrder.orderNumber &&
                        fetchedProof.error && (
                          <p role="alert" className="mt-2.5 text-xs font-medium text-red-700">
                            {fetchedProof.error}
                          </p>
                        )}

                      <div className="no-print mt-4 space-y-3.5">
                        <div>
                          <label className="block text-xs font-medium text-slate-700">
                            Fulfilment status
                          </label>
                          <select
                            value={selectedOrder.status}
                            disabled={pipelineBusy}
                            onChange={(e) =>
                              void handleOrderPipelineUpdate(selectedOrder, {
                                status: e.target.value as OrderStatus,
                              })
                            }
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 disabled:opacity-60"
                          >
                            <option value={selectedOrder.status}>
                              {ORDER_STATUS_LABELS[selectedOrder.status]} (current)
                            </option>
                            {allowedNextStatuses(selectedOrder.status).map((s) => (
                              <option key={s} value={s}>
                                → {ORDER_STATUS_LABELS[s]}
                              </option>
                            ))}
                          </select>
                          {allowedNextStatuses(selectedOrder.status).length === 0 && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              This order is in a final state and cannot change status.
                            </p>
                          )}
                        </div>

                        {selectedOrder.paymentMethod === 'cod' &&
                          ['delivered', 'delivery_failed', 'returned'].includes(
                            selectedOrder.status
                          ) && (
                            <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                              <p className="font-semibold text-slate-900">COD cash tracking</p>
                              <p className="text-[11px] text-slate-500">
                                Delivered does not mean the cash reached you. Mark what the courier
                                actually collected and paid out.
                              </p>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-600">
                                  Collection status
                                </label>
                                <select
                                  value={
                                    partialInputOrderId === selectedOrder.orderNumber
                                      ? 'partial'
                                      : selectedOrder.collectionStatus || 'awaiting'
                                  }
                                  disabled={pipelineBusy}
                                  onChange={(e) => {
                                    const next = e.target.value as CollectionStatus;
                                    if (next === 'partial') {
                                      setPartialAmount(
                                        typeof selectedOrder.collectedAmountBdt === 'number' &&
                                          selectedOrder.collectedAmountBdt > 0
                                          ? String(selectedOrder.collectedAmountBdt)
                                          : ''
                                      );
                                      setPartialInputOrderId(selectedOrder.orderNumber);
                                    } else {
                                      setPartialInputOrderId(null);
                                      void handleOrderPipelineUpdate(selectedOrder, {
                                        collectionStatus: next,
                                      });
                                    }
                                  }}
                                  className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:opacity-60"
                                >
                                  {COLLECTION_STATUSES.map((s) => (
                                    <option key={s} value={s}>
                                      {COLLECTION_LABELS[s]}
                                    </option>
                                  ))}
                                </select>
                                {partialInputOrderId === selectedOrder.orderNumber && (
                                  <div className="mt-2 flex items-center gap-1.5">
                                    <input
                                      type="number"
                                      min={1}
                                      value={partialAmount}
                                      onChange={(e) => setPartialAmount(e.target.value)}
                                      placeholder="Amount collected (BDT)"
                                      aria-label="Amount collected so far in BDT"
                                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                                    />
                                    <button
                                      type="button"
                                      disabled={pipelineBusy}
                                      onClick={() => {
                                        const amt = Number(partialAmount);
                                        if (!Number.isFinite(amt) || amt <= 0) {
                                          setPipelineMsg(
                                            'Enter a valid collected amount greater than 0.'
                                          );
                                          return;
                                        }
                                        setPartialInputOrderId(null);
                                        void handleOrderPipelineUpdate(selectedOrder, {
                                          collectionStatus: 'partial',
                                          collectedAmountBdt: amt,
                                        });
                                      }}
                                      className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setPartialInputOrderId(null)}
                                      className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                )}
                                {typeof selectedOrder.collectedAmountBdt === 'number' &&
                                  selectedOrder.collectedAmountBdt > 0 && (
                                    <p className="mt-1 font-mono text-[11px] text-emerald-700">
                                      Collected {formatBdt(selectedOrder.collectedAmountBdt)} of{' '}
                                      {formatBdt(selectedOrder.totalBdt)}
                                    </p>
                                  )}
                              </div>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-600">
                                  Settlement from courier
                                </label>
                                <select
                                  value={selectedOrder.settlementStatus || 'pending'}
                                  disabled={pipelineBusy}
                                  onChange={(e) =>
                                    void handleOrderPipelineUpdate(selectedOrder, {
                                      settlementStatus: e.target.value as SettlementStatus,
                                    })
                                  }
                                  className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:opacity-60"
                                >
                                  {SETTLEMENT_STATUSES.map((s) => (
                                    <option key={s} value={s}>
                                      {SETTLEMENT_LABELS[s]}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          )}

                        {pipelineMsg && (
                          <p role="status" className="text-[11px] font-medium text-emerald-700">
                            {pipelineMsg}
                          </p>
                        )}

                        {selectedOrder.paymentMethod !== 'cod' && (
                          <div>
                            <label className="block text-xs font-medium text-slate-700">
                              Payment Verification Status
                            </label>
                            <select
                              value={selectedOrder.paymentStatus}
                              disabled={pipelineBusy}
                              onChange={(e) =>
                                void handleOrderPipelineUpdate(selectedOrder, {
                                  paymentStatus: e.target.value as PaymentStatus,
                                })
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                            >
                              <option value="pending_verification">Pending Verification</option>
                              <option value="verified">Verified</option>
                              <option value="failed">Failed</option>
                            </select>
                          </div>
                        )}

                        {/* Courier Consignment & Tracking Assignment */}
                        <form
                          onSubmit={handleSaveCourier}
                          className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 font-semibold text-slate-900">
                              <Truck className="h-3.5 w-3.5 text-emerald-600" />
                              <span>Courier &amp; Consignment</span>
                            </span>
                            {selectedOrder.courierTrackingUrl &&
                              /^https:\/\/[^\s]+$/i.test(selectedOrder.courierTrackingUrl) && (
                                <a
                                  href={selectedOrder.courierTrackingUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:underline"
                                >
                                  <span>Open Link</span>
                                  <ExternalLink className="h-2.5 w-2.5" />
                                </a>
                              )}
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="block text-[11px] text-slate-600">Partner</label>
                              <select
                                value={courierPartnerDraft}
                                onChange={(e) =>
                                  setCourierPartnerDraft(e.target.value as CourierPartner)
                                }
                                className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              >
                                <option value="steadfast">Steadfast</option>
                                <option value="pathao">Pathao</option>
                                <option value="redx">RedX</option>
                                <option value="manual">Manual / Local Rider</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-600">
                                Consignment ID
                              </label>
                              <input
                                type="text"
                                value={consignmentIdDraft}
                                onChange={(e) => setConsignmentIdDraft(e.target.value)}
                                placeholder="SF-994210"
                                className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-600">
                              Tracking URL (https:// optional — auto-built if blank)
                            </label>
                            <input
                              type="url"
                              value={courierUrlDraft}
                              onChange={(e) => setCourierUrlDraft(e.target.value)}
                              placeholder="https://steadfast.com.bd/t/..."
                              className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                            />
                          </div>
                          <label className="flex items-center gap-2 text-[11px] text-slate-600">
                            <input
                              type="checkbox"
                              checked={
                                courierMarkShipped && isAwaitingShipment(selectedOrder.status)
                              }
                              disabled={!isAwaitingShipment(selectedOrder.status)}
                              onChange={(e) => setCourierMarkShipped(e.target.checked)}
                              className="accent-emerald-600"
                            />
                            <span>Mark order status as Shipped on save</span>
                          </label>
                          {courierFeedback && (
                            <p className="text-[11px] font-medium text-emerald-700">
                              {courierFeedback}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="submit"
                              disabled={courierSaving || courierBooking}
                              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-600 px-3 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {courierSaving ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Truck className="h-3 w-3" />
                              )}
                              <span>Save Courier Dispatch</span>
                            </button>
                            {courierPartnerDraft !== 'manual' && (
                              <button
                                type="button"
                                disabled={courierBooking || courierSaving}
                                onClick={handleAutoBookCourier}
                                className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-600 bg-white px-3 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                              >
                                {courierBooking ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ExternalLink className="h-3 w-3" />
                                )}
                                <span>Auto-Book {courierPartnerDraft.toUpperCase()} API</span>
                              </button>
                            )}
                          </div>
                        </form>

                        {/* Risk Signals & Manual Review Queue Controls */}
                        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-900">
                              Risk &amp; Review ({selectedOrder.reviewStatus || 'auto_approved'})
                            </span>
                            <span className="font-mono font-medium text-slate-700">
                              Score: {selectedOrder.riskScore ?? 0}/100
                            </span>
                          </div>
                          {selectedOrder.riskSignals && selectedOrder.riskSignals.length > 0 && (
                            <p className="font-mono text-[11px] text-slate-600">
                              Signals: {selectedOrder.riskSignals.join(', ')}
                            </p>
                          )}
                          {selectedOrder.duplicateWarning && (
                            <p className="text-[11px] text-amber-800">
                              {selectedOrder.duplicateWarning}
                            </p>
                          )}
                          {selectedOrder.paymentMethod === 'cod' && (
                            <p className="text-[11px] text-slate-600">
                              COD OTP Provider:{' '}
                              <span className="font-mono font-medium text-slate-800">
                                {selectedOrder.codVerificationStatus === 'not_configured'
                                  ? 'Not configured (manual phone confirm)'
                                  : selectedOrder.codVerificationStatus || 'Not required'}
                              </span>
                            </p>
                          )}
                          {selectedOrder.reviewStatus === 'manual_review' && (
                            <div className="flex flex-wrap gap-2 pt-1">
                              <button
                                type="button"
                                disabled={reviewActionLoading}
                                onClick={() =>
                                  void handleAdminRiskDecision(
                                    selectedOrder,
                                    'admin_review_approve'
                                  )
                                }
                                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                Approve Review &amp; Confirm
                              </button>
                              <button
                                type="button"
                                disabled={
                                  reviewActionLoading ||
                                  !canTransition(selectedOrder.status, 'cancelled')
                                }
                                onClick={() =>
                                  void handleAdminRiskDecision(
                                    selectedOrder,
                                    'admin_review_reject'
                                  )
                                }
                                className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                              >
                                Reject &amp; Cancel
                              </button>
                            </div>
                          )}
                          {reviewMsg && (
                            <p role="alert" className="text-[11px] font-medium text-red-700">
                              {reviewMsg}
                            </p>
                          )}
                        </div>

                        {/* Order Audit Logs */}
                        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-900">
                              Audit History ({auditLogs.length})
                            </span>
                            <button
                              type="button"
                              onClick={() => void loadOrderAuditLogs(selectedOrder.orderNumber)}
                              className="text-[11px] font-medium text-emerald-700 hover:underline"
                            >
                              {loadingAuditLogs ? 'Loading…' : 'Refresh'}
                            </button>
                          </div>
                          {auditLogs.length === 0 ? (
                            <p className="text-[11px] text-slate-500">
                              No audit events recorded yet.
                            </p>
                          ) : (
                            <ul className="max-h-44 space-y-1.5 overflow-y-auto">
                              {auditLogs.map((log) => (
                                <li
                                  key={log.id}
                                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px]"
                                >
                                  <div className="flex justify-between font-mono text-[10px] text-emerald-700">
                                    <span>
                                      {log.action} · {log.actorType}
                                    </span>
                                    <span>
                                      {log.previousStatus ? `${log.previousStatus}→` : ''}
                                      {log.nextStatus}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-slate-800">{log.summary}</p>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'customers' && (
            <CustomersPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'marketing' && (
            <MarketingPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'cms' && (
            <CmsPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'packages' && (
            <PackagesPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'leads' && (
            <LeadsPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'staff' && (
            <StaffRolesPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'activity' && (
            <ActivityLogPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'cod' && (
            <CodSettlementPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}
          {tab === 'finance' && (
            <ProfitExpensesPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
          )}

          {/* TAB 3: STORE, STOCK, DELIVERY & CONTACT CONFIG */}
          {tab === 'store' && (
            <form onSubmit={handleSaveSettings} className="space-y-5 pb-24">
              <PageHeader
                title="Pricing, stock & delivery"
                description="Everything customers see about price, availability, delivery, and how to reach you."
              />

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card
                  title="Jar pricing & stock"
                  description="One product, two sizes."
                  action={<HelpInfoButton section="store_pricing_stock" />}
                  bodyClassName="space-y-3 p-4 sm:p-5"
                >
                  {(['500g', '1kg'] as const).map((w) => {
                    const priceKey = w === '500g' ? 'price500g' : 'price1kg';
                    const stockKey = w === '500g' ? 'stock500g' : 'stock1kg';
                    const stock = Number(draftSettings[stockKey]);
                    return (
                      <div
                        key={w}
                        className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5"
                      >
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-sm font-semibold text-slate-900">{w} jar</span>
                          {stock <= 10 && (
                            <StatusBadge
                              status={stock === 0 ? 'failed' : 'pending'}
                              label={stock === 0 ? 'Out of stock' : 'Low stock'}
                            />
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <NumberField
                            label="Price"
                            prefix="৳"
                            min={1}
                            value={draftSettings[priceKey]}
                            onChange={(n) =>
                              setDraftSettings({ ...draftSettings, [priceKey]: n })
                            }
                          />
                          <NumberField
                            label="Stock (jars)"
                            value={draftSettings[stockKey]}
                            onChange={(n) =>
                              setDraftSettings({ ...draftSettings, [stockKey]: n })
                            }
                          />
                        </div>
                      </div>
                    );
                  })}
                </Card>

                <Card
                  title="Delivery fees & timing"
                  description="Four delivery zones across Bangladesh."
                  action={<HelpInfoButton section="store_delivery_payments" />}
                  bodyClassName="space-y-4 p-4 sm:p-5"
                >
                  <div className="grid grid-cols-2 gap-3">
                    {DELIVERY_FEE_FIELDS.map(({ field, label }) => {
                      const value = draftSettings[field] ?? 0;
                      const free = isZoneMarkedFree(draftSettings, field);
                      return (
                        <div key={field}>
                          <NumberField
                            label={label}
                            prefix="৳"
                            value={value}
                            onChange={(n) => {
                              const marks = { ...draftSettings.ownerConfirmedFields };
                              delete marks[field];
                              setDraftSettings({
                                ...draftSettings,
                                [field]: n,
                                ownerConfirmedFields: marks,
                              });
                            }}
                          />
                          {value === 0 && (
                            <>
                              <label className="mt-1.5 flex min-h-[30px] items-center gap-2 text-xs text-slate-600">
                                <input
                                  type="checkbox"
                                  checked={free}
                                  className="accent-emerald-600"
                                  onChange={(e) => {
                                    const marks = { ...draftSettings.ownerConfirmedFields };
                                    const before = settings.ownerConfirmedFields?.[field];
                                    if (e.target.checked) marks[field] = true;
                                    else if (before === false) marks[field] = false;
                                    else delete marks[field];
                                    setDraftSettings({
                                      ...draftSettings,
                                      [field]:
                                        e.target.checked || settings[field] !== undefined
                                          ? 0
                                          : undefined,
                                      ownerConfirmedFields: marks,
                                    });
                                  }}
                                />
                                Free delivery in this zone
                              </label>
                              {!free && (
                                <p className="text-xs font-medium text-amber-800">
                                  Not set: orders to this zone are refused.
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <TextField
                      label="Suburban delivery time"
                      placeholder="Not set"
                      value={draftSettings.estimatedSuburbanDays ?? ''}
                      onChange={(v) =>
                        setDraftSettings({ ...draftSettings, estimatedSuburbanDays: v })
                      }
                    />
                    <TextField
                      label="Remote delivery time"
                      placeholder="Not set"
                      value={draftSettings.estimatedRemoteDays ?? ''}
                      onChange={(v) =>
                        setDraftSettings({ ...draftSettings, estimatedRemoteDays: v })
                      }
                    />
                    <NumberField
                      label="Dispatch cut-off hour"
                      hint="(BST 0–23, 0 = not set)"
                      max={23}
                      value={draftSettings.dispatchCutoffHourBst ?? 0}
                      onChange={(n) =>
                        setDraftSettings({ ...draftSettings, dispatchCutoffHourBst: n })
                      }
                    />
                    <NumberField
                      label="Free delivery from"
                      prefix="৳"
                      value={draftSettings.freeDeliveryThreshold}
                      onChange={(n) =>
                        setDraftSettings({ ...draftSettings, freeDeliveryThreshold: n })
                      }
                    />
                  </div>
                </Card>

                <Card
                  title="Payments & COD"
                  description="Manual mobile-banking numbers and COD safety checks."
                  bodyClassName="space-y-4 p-4 sm:p-5"
                >
                  <div className="grid grid-cols-2 gap-3">
                    <TextField
                      label="bKash number"
                      mono
                      value={draftSettings.bkashNumber}
                      onChange={(v) => setDraftSettings({ ...draftSettings, bkashNumber: v })}
                    />
                    <TextField
                      label="Nagad number"
                      mono
                      value={draftSettings.nagadNumber}
                      onChange={(v) => setDraftSettings({ ...draftSettings, nagadNumber: v })}
                    />
                    <NumberField
                      label="Advance payment discount"
                      hint="(%)"
                      max={25}
                      value={draftSettings.advanceDiscountPct}
                      onChange={(n) =>
                        setDraftSettings({ ...draftSettings, advanceDiscountPct: n })
                      }
                    />
                    <NumberField
                      label="High-value COD flag"
                      hint="(৳, 0 = not set)"
                      value={draftSettings.codHighValueThresholdBdt ?? 0}
                      onChange={(n) =>
                        setDraftSettings({ ...draftSettings, codHighValueThresholdBdt: n })
                      }
                    />
                  </div>
                  <ToggleField
                    label="COD phone confirmation"
                    description="SMS provider is not configured, so confirmation stays manual."
                    checked={Boolean(draftSettings.codConfirmEnabled)}
                    onChange={(v) => setDraftSettings({ ...draftSettings, codConfirmEnabled: v })}
                  />
                </Card>

                <Card
                  title="Contact & origin"
                  description="Shown on the storefront and used by the chatbot."
                  action={<HelpInfoButton section="store_contact_social" />}
                  bodyClassName="space-y-4 p-4 sm:p-5"
                >
                  <div className="grid grid-cols-2 gap-3">
                    <TextField
                      label="WhatsApp number"
                      mono
                      value={draftSettings.whatsappNumber}
                      onChange={(v) => setDraftSettings({ ...draftSettings, whatsappNumber: v })}
                    />
                    <TextField
                      label="Support phone"
                      mono
                      value={draftSettings.supportPhone}
                      onChange={(v) => setDraftSettings({ ...draftSettings, supportPhone: v })}
                    />
                  </div>
                  <TextField
                    label="Support email"
                    type="email"
                    value={draftSettings.supportEmail}
                    onChange={(v) => setDraftSettings({ ...draftSettings, supportEmail: v })}
                  />
                  <TextField
                    label="Business address"
                    value={draftSettings.businessAddress}
                    onChange={(v) => setDraftSettings({ ...draftSettings, businessAddress: v })}
                  />
                  <TextField
                    label="Active batch code"
                    mono
                    value={draftSettings.activeBatchCode}
                    onChange={(v) =>
                      setDraftSettings({ ...draftSettings, activeBatchCode: v.toUpperCase() })
                    }
                  />
                </Card>
              </div>

              <StorefrontImpactPreview
                savedSettings={settings}
                draftSettings={draftSettings}
                onResetDraft={() => setDraftSettings(settings)}
              />

              {/* Sticky save bar */}
              <div
                className={`no-print fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur transition-[left] duration-150 ${stickyBarDesktopOffset}`}
              >
                <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
                  <p
                    role="status"
                    className={`min-w-0 truncate text-xs font-medium ${
                      settingsDirty
                        ? 'text-amber-700'
                        : settingsSavedMsg
                          ? 'text-emerald-700'
                          : 'text-slate-500'
                    }`}
                  >
                    {settingsDirty
                      ? 'You have unsaved changes'
                      : settingsSavedMsg || 'All changes saved'}
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={!settingsDirty || savingSettings}
                      onClick={() => {
                        setDraftSettings(settings);
                        setSettingsSavedMsg('');
                      }}
                      className="h-9 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Discard
                    </button>
                    <button
                      type="submit"
                      disabled={savingSettings || !settingsDirty}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {savingSettings ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      <span>Save changes</span>
                    </button>
                  </div>
                </div>
              </div>
            </form>
          )}

          {/* TAB 4: BATCHES & COUPONS */}
          {tab === 'batches' &&
            (loadingTabExtra && !loadedTabsRef.current.batches ? (
              <PanelSkeleton />
            ) : (
              <div className="space-y-5">
                <PageHeader
                  title="Batches & Coupons"
                  description="Manage ghee production batch provenance, lab certificates, and discount coupons."
                />
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <form
                    onSubmit={handleSaveBatch}
                    className="space-y-4 rounded-xl border border-slate-200 bg-white p-5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Batch Provenance &amp; Lab Record
                      </h3>
                      <HelpInfoButton section="batches" />
                    </div>
                    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                      <div>
                        <label htmlFor="bc-field-1" className="font-medium text-slate-700">
                          Batch Code
                        </label>
                        <input
                          id="bc-field-1"
                          type="text"
                          value={batchDraft.batchCode}
                          onChange={(e) =>
                            setBatchDraft({
                              ...batchDraft,
                              batchCode: e.target.value.toUpperCase(),
                            })
                          }
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-2" className="font-medium text-slate-700">
                          Origin District
                        </label>
                        <input
                          id="bc-field-2"
                          type="text"
                          value={batchDraft.originDistrict}
                          onChange={(e) =>
                            setBatchDraft({ ...batchDraft, originDistrict: e.target.value })
                          }
                          className={COMPACT_INPUT}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-3" className="font-medium text-slate-700">
                          Production Date
                        </label>
                        <input
                          id="bc-field-3"
                          type="text"
                          value={batchDraft.productionDate}
                          onChange={(e) =>
                            setBatchDraft({ ...batchDraft, productionDate: e.target.value })
                          }
                          className={COMPACT_INPUT}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-4" className="font-medium text-slate-700">
                          Expiry Date
                        </label>
                        <input
                          id="bc-field-4"
                          type="text"
                          value={batchDraft.expiryDate}
                          onChange={(e) =>
                            setBatchDraft({ ...batchDraft, expiryDate: e.target.value })
                          }
                          className={COMPACT_INPUT}
                        />
                      </div>
                    </div>
                    <div className="text-xs">
                      <label htmlFor="bc-field-5" className="font-medium text-slate-700">
                        Regulatory Licence Details
                      </label>
                      <input
                        id="bc-field-5"
                        type="text"
                        value={batchDraft.licenceDetails}
                        onChange={(e) =>
                          setBatchDraft({ ...batchDraft, licenceDetails: e.target.value })
                        }
                        className={COMPACT_INPUT}
                      />
                    </div>
                    <div className="text-xs">
                      <label htmlFor="bc-field-6" className="font-medium text-slate-700">
                        Lab Report PDF URL
                      </label>
                      <input
                        id="bc-field-6"
                        type="url"
                        value={batchDraft.labReportUrl}
                        onChange={(e) =>
                          setBatchDraft({ ...batchDraft, labReportUrl: e.target.value })
                        }
                        placeholder="https://..."
                        className={COMPACT_INPUT}
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                      <label className="block font-medium text-slate-700">
                        <span>Milk Source</span>
                        <input
                          type="text"
                          maxLength={140}
                          value={batchDraft.milkSource}
                          onChange={(e) =>
                            setBatchDraft({ ...batchDraft, milkSource: e.target.value })
                          }
                          className={COMPACT_INPUT}
                        />
                      </label>
                      <label className="block font-medium text-slate-700">
                        <span>Lab Report Status</span>
                        <input
                          type="text"
                          maxLength={120}
                          value={batchDraft.labReportStatus}
                          onChange={(e) =>
                            setBatchDraft({ ...batchDraft, labReportStatus: e.target.value })
                          }
                          className={COMPACT_INPUT}
                        />
                      </label>
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-600">
                      <input
                        type="checkbox"
                        checked={batchDraft.active}
                        className="accent-emerald-600"
                        onChange={(e) =>
                          setBatchDraft({ ...batchDraft, active: e.target.checked })
                        }
                      />
                      <span>Active batch (unchecked shows as archived)</span>
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="submit"
                        className="h-9 rounded-lg bg-emerald-600 px-4 text-xs font-medium text-white hover:bg-emerald-700"
                      >
                        Save Batch Record
                      </button>
                      <span role="status" className="text-xs font-medium text-emerald-700">
                        {batchMsg}
                      </span>
                    </div>

                    <div className="space-y-1.5 border-t border-slate-100 pt-3.5">
                      {batches.map((b) => (
                        <div
                          key={b.batchCode}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                        >
                          <span className="font-mono font-semibold text-slate-900">
                            {b.batchCode}
                          </span>
                          <span className="text-slate-500">
                            {b.productionDate} → {b.expiryDate}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleEditBatch(b)}
                            aria-label={`Edit batch ${b.batchCode}`}
                            className="h-7 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                          >
                            Edit
                          </button>
                        </div>
                      ))}
                    </div>
                  </form>

                  <form
                    onSubmit={handleSaveCoupon}
                    className="space-y-4 rounded-xl border border-slate-200 bg-white p-5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">Promo Coupons</h3>
                      <HelpInfoButton section="coupons" />
                    </div>
                    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                      <div>
                        <label htmlFor="bc-field-7" className="font-medium text-slate-700">
                          Code
                        </label>
                        <input
                          id="bc-field-7"
                          type="text"
                          value={couponDraft.code}
                          onChange={(e) =>
                            setCouponDraft({
                              ...couponDraft,
                              code: e.target.value.toUpperCase(),
                            })
                          }
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-8" className="font-medium text-slate-700">
                          Discount %
                        </label>
                        <input
                          id="bc-field-8"
                          type="number"
                          min={0}
                          max={40}
                          value={couponDraft.discountPct}
                          onChange={(e) =>
                            setCouponDraft({
                              ...couponDraft,
                              discountPct: Number(e.target.value),
                            })
                          }
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-9" className="font-medium text-slate-700">
                          Min Subtotal (৳)
                        </label>
                        <input
                          id="bc-field-9"
                          type="number"
                          min={0}
                          value={couponDraft.minSubtotalBdt}
                          onChange={(e) =>
                            setCouponDraft({
                              ...couponDraft,
                              minSubtotalBdt: Number(e.target.value),
                            })
                          }
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-10" className="font-medium text-slate-700">
                          Expires At (YYYY-MM-DD)
                        </label>
                        <input
                          id="bc-field-10"
                          type="text"
                          value={couponDraft.expiresAt || ''}
                          onChange={(e) =>
                            setCouponDraft({ ...couponDraft, expiresAt: e.target.value })
                          }
                          placeholder="2027-12-31"
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </div>
                      <div>
                        <label htmlFor="bc-field-11" className="font-medium text-slate-700">
                          Max Uses (0 = ∞)
                        </label>
                        <input
                          id="bc-field-11"
                          type="number"
                          min={0}
                          value={couponDraft.maxUses ?? 0}
                          onChange={(e) =>
                            setCouponDraft({ ...couponDraft, maxUses: Number(e.target.value) })
                          }
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </div>
                      <div className="flex items-end pb-1">
                        <label className="flex items-center gap-2 text-xs text-slate-600">
                          <input
                            type="checkbox"
                            checked={Boolean(couponDraft.stackableWithAdvance)}
                            className="accent-emerald-600"
                            onChange={(e) =>
                              setCouponDraft({
                                ...couponDraft,
                                stackableWithAdvance: e.target.checked,
                              })
                            }
                          />
                          <span>Stack with Advance MFS %</span>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="block text-xs font-medium text-slate-700">
                        <span>Starts on</span>
                        <input
                          type="date"
                          value={couponDraft.startsAt || ''}
                          onChange={(e) =>
                            setCouponDraft({ ...couponDraft, startsAt: e.target.value })
                          }
                          className={COMPACT_INPUT}
                        />
                      </label>
                      <label className="block text-xs font-medium text-slate-700">
                        <span>Max discount (৳, 0 = none)</span>
                        <input
                          type="number"
                          min={0}
                          value={couponDraft.maxDiscountBdt ?? 0}
                          onChange={(e) =>
                            setCouponDraft({
                              ...couponDraft,
                              maxDiscountBdt: Number(e.target.value),
                            })
                          }
                          className={`${COMPACT_INPUT} font-mono`}
                        />
                      </label>
                      <div className="flex flex-col justify-end gap-1.5 pb-1">
                        <label className="flex items-center gap-2 text-xs text-slate-600">
                          <input
                            type="checkbox"
                            checked={Boolean(couponDraft.freeDelivery)}
                            className="accent-emerald-600"
                            onChange={(e) =>
                              setCouponDraft({ ...couponDraft, freeDelivery: e.target.checked })
                            }
                          />
                          <span>Free delivery</span>
                        </label>
                        <label className="flex items-center gap-2 text-xs text-slate-600">
                          <input
                            type="checkbox"
                            checked={couponDraft.active !== false}
                            className="accent-emerald-600"
                            onChange={(e) =>
                              setCouponDraft({ ...couponDraft, active: e.target.checked })
                            }
                          />
                          <span>Active</span>
                        </label>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="submit"
                        className="h-9 rounded-lg bg-emerald-600 px-4 text-xs font-medium text-white hover:bg-emerald-700"
                      >
                        Save Coupon Code
                      </button>
                      <span role="status" className="text-xs font-medium text-emerald-700">
                        {couponMsg}
                      </span>
                    </div>

                    <div className="space-y-1.5 border-t border-slate-100 pt-3.5">
                      {coupons.map((c) => (
                        <div
                          key={c.code}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                        >
                          <span className="font-mono font-semibold text-slate-900">{c.code}</span>
                          <span className="text-slate-600">
                            {c.discountPct}% off
                            {c.maxDiscountBdt ? ` (max ${formatBdt(c.maxDiscountBdt)})` : ''}
                            {c.freeDelivery ? ' + free delivery' : ''} · Min{' '}
                            {formatBdt(c.minSubtotalBdt)}
                            {c.maxUses ? ` · ${c.usedCount || 0}/${c.maxUses} used` : ''}
                            {c.startsAt ? ` · From ${c.startsAt.slice(0, 10)}` : ''}
                            {c.expiresAt ? ` · Exp ${c.expiresAt.slice(0, 10)}` : ''}
                          </span>
                          <span className="flex items-center gap-2">
                            <span
                              className={`font-medium ${
                                c.active !== false ? 'text-emerald-700' : 'text-red-600'
                              }`}
                            >
                              {c.active !== false ? 'Active' : 'Inactive'}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleEditCoupon(c)}
                              aria-label={`Edit coupon ${c.code}`}
                              className="h-7 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                            >
                              Edit
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  </form>
                </div>
              </div>
            ))}

          {/* TAB 5: REVIEWS MODERATION & SUBSCRIBERS */}
          {tab === 'reviews' &&
            (loadingTabExtra && !loadedTabsRef.current.reviews ? (
              <PanelSkeleton />
            ) : (
              <div className="space-y-5">
                <PageHeader
                  title="Reviews & Subscribers"
                  description="Moderate verified buyer reviews, dispatch refill reminders, and manage newsletter subscribers."
                />
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                  <div className="space-y-3 lg:col-span-8">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Customer Review Moderation Queue ({reviews.length})
                      </h3>
                      <HelpInfoButton section="reviews" />
                    </div>
                    {moderationMsg && (
                      <p role="alert" className="text-xs font-medium text-red-700">
                        {moderationMsg}
                      </p>
                    )}
                    {reviews.map((rev) => (
                      <div
                        key={rev.id}
                        className="rounded-xl border border-slate-200 bg-white p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium text-slate-900">
                              {rev.customerName} ·{' '}
                              <span className="text-slate-500">{rev.district}</span>
                            </p>
                            <p className="mt-0.5 font-mono text-xs text-slate-500">
                              Rating: <strong className="text-slate-800">{rev.rating}/5</strong> ·{' '}
                              <span className="uppercase text-emerald-700">{rev.status}</span> ·{' '}
                              {rev.verifiedPurchase
                                ? `Verified buyer${rev.orderNumber ? ` (${rev.orderNumber})` : ''}`
                                : 'Not a verified buyer'}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void moderateReview(rev, 'approved')}
                              className="h-8 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-700"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void moderateReview(rev, 'rejected')}
                              className="h-8 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Reject
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteReview(rev)}
                              aria-label="Delete review"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                        <p className="mt-2.5 text-sm text-slate-700">{rev.comment}</p>
                      </div>
                    ))}
                    {reviews.length === 0 && (
                      <EmptyState
                        title="No customer reviews yet"
                        description="Verified customer reviews submitted on the storefront will appear here for moderation."
                      />
                    )}
                  </div>

                  <div className="space-y-5 lg:col-span-4">
                    <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                          <BellRing className="h-4 w-4 text-emerald-600" />
                          <span>Refill Reminders ({refillReminders.length})</span>
                        </h3>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700">
                            {refillDueCount} due
                          </span>
                          <HelpInfoButton section="refill_reminders" />
                        </div>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        Opt-in customer refill schedules. Dispatch triggers configured
                        WhatsApp/Email webhooks and advances the next due date.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={refillDispatchBusy}
                          onClick={() => void handleDispatchRefillQueue(true)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <span>Preview Due</span>
                        </button>
                        <button
                          type="button"
                          disabled={refillDispatchBusy || refillDueCount === 0}
                          onClick={() => void handleDispatchRefillQueue(false)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {refillDispatchBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          <span>Dispatch Due ({refillDueCount})</span>
                        </button>
                      </div>
                      {refillDispatchReport && (
                        <p className="mt-2.5 text-xs font-medium text-emerald-700">
                          {refillDispatchReport}
                        </p>
                      )}
                      <ul className="mt-3.5 max-h-64 divide-y divide-slate-100 overflow-y-auto text-xs">
                        {refillReminders.map((r) => {
                          const isDue =
                            r.status === 'active' &&
                            Number.isFinite(Date.parse(r.nextReminderAtIso)) &&
                            Date.parse(r.nextReminderAtIso) <= Date.now();
                          return (
                            <li key={r.id} className="py-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-slate-900">
                                  {r.orderNumber} · {r.weight || '500g'}
                                </span>
                                <span
                                  className={`font-mono text-[10.5px] uppercase ${
                                    isDue ? 'font-semibold text-amber-700' : 'text-slate-500'
                                  }`}
                                >
                                  {isDue ? 'due now' : r.status}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
                                Every {r.intervalDays}d · Next{' '}
                                {new Date(r.nextReminderAtIso).toLocaleDateString()} · Sent{' '}
                                {r.reminderCount || 0}×
                              </p>
                            </li>
                          );
                        })}
                        {refillReminders.length === 0 && (
                          <li className="py-4 text-slate-500">
                            No opt-in refill reminders scheduled yet.
                          </li>
                        )}
                      </ul>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">
                          Newsletter Subscribers ({subscribers.length}
                          {subscribersHaveMore ? '+' : ''})
                        </h3>
                        <HelpInfoButton section="subscribers" />
                      </div>
                      <ul className="mt-3 divide-y divide-slate-100 text-xs">
                        {subscribers.map((s) => (
                          <li key={s.id} className="flex justify-between py-2">
                            <span className="text-slate-800">{s.email}</span>
                            <span className="font-mono uppercase text-slate-400">{s.lang}</span>
                          </li>
                        ))}
                        {subscribers.length === 0 && (
                          <li className="py-4 text-slate-500">No subscribers yet.</li>
                        )}
                      </ul>
                      {subscribersHaveMore && (
                        <button
                          type="button"
                          onClick={() => void loadMoreSubscribers()}
                          className="mt-3 h-8 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Load more subscribers
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}

          {/* TAB 6: AI CHATBOT MANAGEMENT STUDIO */}
          {tab === 'chatbot' && (
            <AdminChatbotPanel
              settings={settings}
              onPublishedConfig={(cfg) => setChatbotConfig(cfg)}
            />
          )}

          {/* TAB 7: INTEGRATIONS & NOTIFICATION ECOSYSTEM */}
          {tab === 'ecosystem' && (
            <AdminEcosystemPanel
              getIdToken={async () => (user ? user.getIdToken() : '')}
              onOpenChatbot={() => setTab('chatbot')}
              orderMetrics={summarizeOrdersForDay(orders, dhakaDay(Date.now()))}
            />
          )}
        </section>
      </div>
    </div>
  );
}
