'use client';

import { ComponentType, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAdminAuthStatus,
  loginAdminWithPassword,
  setupFirstOwnerAccount,
  type AdminAuthStatusResponse,
  type AdminSessionUser,
} from '../lib/clientAuth';
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  BellRing,
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  LayoutDashboard,
  Landmark,
  Users,
  Loader2,
  PhoneCall,
  LogOut,
  Menu,
  LayoutTemplate,
  Megaphone,
  PackageOpen,
  Plug,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Star,
  Ticket,
  Trash2,
  Truck,
  UserCog,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import {
  BatchRecord,
  CouponRecord,
  DEFAULT_ACTIVE_BATCH,
  DEFAULT_STORE_SETTINGS,
  OrderAuditLogRecord,
  OrderRecord,
  OrderStatus,
  PaymentStatus,
  ReviewRecord,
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
  saveAdminCoupon,
  saveBatchRecord,
  saveStoreSettings,
  StoreSettingsConflictError,
  signOutAdmin,
  subscribeToAuth,
} from '../lib/firebase';
import type { CollectionStatus, CourierPartner, SettlementStatus } from '../lib/storeTypes';
import { buildOrdersCsv } from '../lib/chatbot/supportEngine';
import type { RefillReminderDoc } from '../lib/chatbot/types';
import { formatBdt } from '../data/deshiGeeData';
import { DELIVERY_FEE_FIELDS, isZoneMarkedFree, unsetDeliveryZones } from '../lib/orders/deliveryFees';
import { mergeOrderPages, ORDER_PAGE, SUBSCRIBER_PAGE } from '../lib/orders/orderPages';
import { AdminChatbotPanel } from './AdminChatbotPanel';
import { AdminEcosystemPanel } from './AdminEcosystemPanel';
import { HelpInfoButton } from './admin/AdminHelpModal';
import { buildOrderDocument, printOrderDocument, type OrderDocKind } from '../lib/orders/documents';
import { ActivityLogPanel } from './admin/ActivityLogPanel';
import { CodSettlementPanel } from './admin/CodSettlementPanel';
import { CmsPanel } from './admin/CmsPanel';
import { CustomersPanel } from './admin/CustomersPanel';
import { LeadsPanel } from './admin/LeadsPanel';
import { ManualOrderModal } from './admin/ManualOrderModal';
import { MarketingPanel } from './admin/MarketingPanel';
import { OverviewAnalytics } from './admin/OverviewAnalytics';
import { PackagesPanel } from './admin/PackagesPanel';
import { StaffRolesPanel } from './admin/StaffRolesPanel';
import type { Permission } from '../lib/auth/permissions';
import { ProfitExpensesPanel } from './admin/ProfitExpensesPanel';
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
import { StorefrontImpactPreview } from './admin/StorefrontImpactPreview';
import {
  Card,
  EmptyState,
  FilterChip,
  KpiCard,
  NumberField,
  PageHeader,
  StatusBadge,
  TextField,
  ToggleField,
} from './admin/ui';
import { useStorefront } from './StorefrontProvider';
import { dhakaDay, summarizeOrdersForDay } from '../lib/dashboard/stats';

interface AdminDashboardViewProps {
  settings: StoreSettingsDoc;
  onSettingsUpdated: (next: StoreSettingsDoc) => void;
  onBackHome: () => void;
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

const ORDER_FILTER_GROUPS: Record<Exclude<OrderFilterKey, 'all' | 'manual_review'>, OrderStatus[]> = {
  pending: ['pending'],
  confirmed: ['confirmed'],
  packaging: ['packaging', 'processing'],
  ready_to_ship: ['ready_to_ship'],
  in_transit: ['sent_to_courier', 'shipped', 'out_for_delivery'],
  delivered: ['delivered'],
  problem: ['delivery_failed', 'returned'],
  cancelled: ['cancelled'],
};

async function probeServerAdminAccess(u: AdminSessionUser | null): Promise<boolean> {
  if (!u) return false;
  try {
    const token = await u.getIdToken();
    const res = await fetch('/api/admin/me', { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok === true;
  } catch {
    return false;
  }
}

type AdminTab = 'overview' | 'orders' | 'customers' | 'marketing' | 'cms' | 'packages' | 'finance' | 'cod' | 'leads' | 'staff' | 'activity' | 'store' | 'batches' | 'reviews' | 'chatbot' | 'ecosystem';

export function AdminDashboardView({
  settings,
  onSettingsUpdated,
  onBackHome,
}: AdminDashboardViewProps) {
  const { setChatbotConfig } = useStorefront();
  const [user, setUser] = useState<AdminSessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authStatus, setAuthStatus] = useState<AdminAuthStatusResponse | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');
  const [tab, setTab] = useState<AdminTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);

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
    recentLogs: { orderNumber: string; channel: string; status: string; detail: string; timestamp: string }[];
  } | null>(null);

  const [orderSearch, setOrderSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderFilterKey>('all');
  const [myPerms, setMyPerms] = useState<Permission[] | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const [manualOrderOpen, setManualOrderOpen] = useState(false);
  const [newOrderToast, setNewOrderToast] = useState<{ orderNumber: string; customerName: string; count: number } | null>(null);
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

  // New Batch Form
  const [batchDraft, setBatchDraft] = useState<BatchRecord>({ ...DEFAULT_ACTIVE_BATCH, active: true });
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

  useEffect(() => {
    setDraftSettings(settings);
  }, [settings]);

  const refreshAuthStatus = async () => {
    try {
      const status = await fetchAdminAuthStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({
        ok: false,
        databaseConfigured: false,
        databaseReachable: false,
        needsSetup: false,
        accessCodeRequired: false,
        setupKeyRequired: false,
      });
    }
  };

  useEffect(() => {
    let active = true;
    void refreshAuthStatus();
    const unsub = subscribeToAuth(async (u) => {
      if (!active) return;
      setUser(u);
      const ok = u ? (await checkIsAdminUser(u)) && (await probeServerAdminAccess(u)) : false;
      if (!active) return;
      setIsAdmin(ok);
      setAuthReady(true);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (mobileNavOpen) {
        setMobileNavOpen(false);
      } else if (selectedOrder && typeof window !== 'undefined' && window.innerWidth < 1024) {
        setSelectedOrder(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileNavOpen, selectedOrder]);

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

  const loadAdminWorkspace = async () => {
    setLoadingData(true);
    try {
      const idToken = user ? await user.getIdToken().catch(() => '') : '';

      // Who am I? (owner sees everything; staff only what their role allows)
      let perms: Permission[] | null = null;
      if (idToken) {
        try {
          const meRes = await fetch('/api/admin/me', { headers: { Authorization: `Bearer ${idToken}` } });
          const me = await meRes.json().catch(() => ({}));
          if (meRes.ok && me.ok && Array.isArray(me.permissions)) perms = me.permissions as Permission[];
        } catch {
          // fall through: treated as owner by the legacy client allowlist
        }
      }
      if (perms) setMyPerms(perms);
      const isOwner = Boolean(perms && perms.includes('staff.manage'));

      // Orders: server API first (role-checked). Owners fall back to the legacy client read.
      let page: Awaited<ReturnType<typeof fetchOrderPageFromApi>> = null;
      if (idToken && perms && perms.includes('orders.view')) {
        page = await fetchOrderPageFromApi(idToken);
      }
      if (!page && isOwner) {
        const list = await fetchAdminOrders(ORDER_PAGE);
        page = { orders: list, totalCount: null, hasMore: list.length >= ORDER_PAGE };
      }
      const firstPage = page?.orders || [];
      // A refresh re-reads the newest page and keeps the older pages already loaded.
      const keepOlder = olderLoadedRef.current && firstPage.length > 0;
      setOrders((prev) => (keepOlder ? mergeOrderPages(firstPage, prev) : firstPage));
      setOrdersTotal(page?.totalCount ?? null);
      if (!keepOlder) setOrdersHasMore(page?.hasMore === true);

      if (isOwner) {
        const [revList, batchList, couponList, subList] = await Promise.all([
          fetchAdminReviews(),
          fetchAllBatches(),
          fetchAdminCoupons(),
          fetchAdminSubscribers(subscriberMaxRef.current),
        ]);
        setReviews(revList);
        setBatches(batchList);
        setCoupons(couponList);
        setSubscribers(subList);
        setSubscribersHaveMore(subList.length >= subscriberMaxRef.current);

        const whRes = idToken
          ? await fetch('/api/notifications/status', {
              headers: { Authorization: `Bearer ${idToken}` },
            })
          : null;
        if (whRes?.ok) {
          setWebhookInfo(await whRes.json());
        }
        await loadRefillReminders();
      }
    } catch (err) {
      console.error('Failed loading admin workspace:', err);
    } finally {
      setLoadingData(false);
    }
  };

  const loadRefillReminders = async () => {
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
  };

  useEffect(() => {
    if (isAdmin && user) {
      loadAdminWorkspace();
    }
  }, [isAdmin, user]);

  // Optional sound preference (only ever turned on by a click, so browsers allow audio).
  useEffect(() => {
    try {
      setSoundOn(window.localStorage.getItem('dg-admin-sound') === '1');
    } catch {
      // storage unavailable
    }
  }, []);

  const playOrderBeep = () => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
    if (next) playOrderBeep(); // confirms audio works (this click is the required user gesture)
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
        const res = await fetch('/api/admin/signal', { headers: { Authorization: `Bearer ${token}` } });
        const data = await res.json().catch(() => ({}));
        if (stopped || !res.ok || !data.ok) return;
        const sig = data.signal as { orderCount: number; latestOrderNumber: string; latestCustomerName: string };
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

  const handlePasswordLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError('');
    setAuthSubmitting(true);
    try {
      const u = await loginAdminWithPassword({
        email: loginEmail.trim(),
        password: loginPassword,
      });
      setLoginPassword('');
      setUser(u);
      setIsAdmin(true);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Login failed. Check your email and password.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleFirstOwnerSetup = async (e: FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError('');
    if (setupPassword.length < 8) {
      setAuthError('Password must be at least 8 characters long.');
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const u = await setupFirstOwnerAccount({
        name: setupName.trim(),
        email: setupEmail.trim(),
        password: setupPassword,
      });
      setSetupPassword('');
      setSetupConfirmPassword('');
      setAuthStatus({
        ok: true,
        databaseConfigured: true,
        databaseReachable: true,
        needsSetup: false,
        accessCodeRequired: authStatus?.accessCodeRequired === true,
        setupKeyRequired: false,
      });
      setUser(u);
      setIsAdmin(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not create owner account.');
    } finally {
      setAuthSubmitting(false);
    }
  };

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
        // A charge of 0 is "not set" unless the zone was marked free.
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
        typeof rawCutoff === 'number' && Number.isFinite(rawCutoff) && rawCutoff >= 1 && rawCutoff <= 23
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
        // Show the current numbers; the owner re-applies the change on top of them.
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

  /** Fulfilment / COD collection / settlement updates go through the server API (validated + audited). */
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
      setPipelineMsg(data.stockRestored ? 'Saved. Stock was restored for the cancelled order.' : 'Saved.');
      setPartialAmount('');
      await loadOrderAuditLogs(order.orderNumber);
    } catch (err) {
      setPipelineMsg(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setPipelineBusy(false);
    }
  };

  const loadOrderAuditLogs = async (orderNumber: string) => {
    if (!user) return;
    setLoadingAuditLogs(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(
        `/api/orders/manage?action=audit_logs&orderNumber=${encodeURIComponent(orderNumber)}`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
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
      loadOrderAuditLogs(selectedOrder.orderNumber);
    } else {
      setAuditLogs([]);
    }
  }, [selectedOrder?.orderNumber]);

  // The order list leaves screenshots out, so fetch the open order's own.
  useEffect(() => {
    const orderNumber = selectedOrder?.orderNumber;
    if (!orderNumber || !user || selectedOrder.paymentMethod === 'cod' || selectedOrder.paymentProofData) {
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
          setFetchedProof({ orderNumber, data: '', error: data.error || 'Could not load the payment screenshot.' });
        }
      } catch {
        if (!stale) setFetchedProof({ orderNumber, data: '', error: 'Could not load the payment screenshot.' });
      }
    })();
    return () => {
      stale = true;
    };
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
        const nextReviewStatus =
          action === 'admin_review_approve' ? 'approved' : 'rejected';
        setOrders((prev) =>
          prev.map((o) =>
            o.orderNumber === order.orderNumber
              ? { ...o, status: nextStatus, reviewStatus: nextReviewStatus }
              : o
          )
        );
        if (selectedOrder?.orderNumber === order.orderNumber) {
          setSelectedOrder({
            ...order,
            status: nextStatus,
            reviewStatus: nextReviewStatus,
          });
        }
        await loadOrderAuditLogs(order.orderNumber);
      } else {
        setReviewMsg(data.messageEn || data.error || `Could not complete the review (HTTP ${res.status}).`);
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
      if (data.courierTrackingUrl) {
        setCourierUrlDraft(data.courierTrackingUrl);
      }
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
    a.download = `deshi-gee-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const [moderationMsg, setModerationMsg] = useState('');

  const moderateReview = async (rev: ReviewRecord, status: 'approved' | 'rejected') => {
    setModerationMsg('');
    try {
      // The verified-buyer mark comes from the order-checked review flow, never from moderation.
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
    // Saving replaces the whole record, so never overwrite one that was not loaded with Edit.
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
      setBatchMsg('Could not save the batch record. Check your connection and permissions, then try again.');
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
      // Saved by the server: validated, audit-logged, and usedCount can never be overwritten.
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
      } else if (statusFilter !== 'all' && !ORDER_FILTER_GROUPS[statusFilter].includes(o.status)) {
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

  if (!authReady) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-[#B47B2B]" />
      </div>
    );
  }

  if (!user || !isAdmin) {
    const dbMissing = authStatus !== null && !authStatus.databaseConfigured;
    const dbUnreachable =
      authStatus !== null && authStatus.databaseConfigured && !authStatus.databaseReachable;
    const needsFirstSetup = authStatus?.needsSetup === true;

    return (
      <section className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center px-5 py-16">
        <button
          type="button"
          onClick={onBackHome}
          className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-[#635647] hover:text-[#1E1710]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Return to Storefront</span>
        </button>

        <div className="rounded-2xl border border-[rgba(30,23,16,0.14)] bg-[#FFFDF9] p-8 shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#F2ECE1] text-[#8A5A17]">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="font-display mt-4 text-2xl font-semibold text-[#1E1710]">
            {dbMissing || dbUnreachable
              ? 'PostgreSQL Setup Required'
              : needsFirstSetup
                ? 'Create Owner Account'
                : 'Deshi Gee Admin Login'}
          </h1>

          {dbMissing ? (
            <div className="mt-4 space-y-3 text-sm leading-relaxed text-[#4C4034]">
              <p>
                Firebase has been removed. Connect your free <strong>Neon</strong> or{' '}
                <strong>Supabase</strong> PostgreSQL database to enable login, staff accounts,
                and live order storage.
              </p>
              <ol className="list-decimal space-y-2 pl-5 text-xs text-[#635647]">
                <li>
                  Create a free PostgreSQL database on <strong>neon.tech</strong> or{' '}
                  <strong>supabase.com</strong> and copy your connection string.
                </li>
                <li>
                  Open AI Studio <strong>Settings → Secrets</strong> and add{' '}
                  <code className="rounded bg-[#F2ECE1] px-1.5 py-0.5 font-mono text-[#1E1710]">
                    DATABASE_URL
                  </code>
                  .
                </li>
                <li>Click Refresh Status below — tables will be created automatically.</li>
              </ol>
              <button
                type="button"
                onClick={() => void refreshAuthStatus()}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E]"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Refresh Connection Status</span>
              </button>
            </div>
          ) : dbUnreachable ? (
            <div className="mt-4 space-y-3 text-sm text-[#4C4034]">
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                Could not connect to PostgreSQL. Verify your <code className="font-mono">DATABASE_URL</code>{' '}
                secret in Settings → Secrets.
              </div>
              <button
                type="button"
                onClick={() => void refreshAuthStatus()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E]"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Retry Connection</span>
              </button>
            </div>
          ) : needsFirstSetup ? (
            <>
              <p className="mt-2 text-sm leading-relaxed text-[#635647]">
                PostgreSQL is connected! Create your primary <strong>Owner</strong> account
                below. After signing in, you can add staff users and assign roles from{' '}
                <strong>Staff &amp; Roles</strong>.
              </p>

              {authError && (
                <div role="alert" className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800">
                  {authError}
                </div>
              )}

              <form onSubmit={handleFirstOwnerSetup} className="mt-5 space-y-4">
                <label className="block">
                  <span className="block text-xs font-medium text-[#3F3328]">Full Name</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    placeholder="Store Owner"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-[#3F3328]">Email Address</span>
                  <input
                    type="email"
                    required
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                    placeholder="you@example.com"
                    autoComplete="email"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-[#3F3328]">
                    Password (min 8 characters)
                  </span>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    autoComplete="new-password"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-[#3F3328]">Confirm Password</span>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={setupConfirmPassword}
                    onChange={(e) => setSetupConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E] disabled:opacity-50"
                >
                  {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Create Owner Account &amp; Enter Dashboard</span>
                </button>
              </form>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm leading-relaxed text-[#635647]">
                Sign in with your email and password to manage orders, inventory, staff users,
                and storefront settings.
              </p>

              {authError && (
                <div role="alert" className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800">
                  {authError}
                </div>
              )}

              <form onSubmit={handlePasswordLogin} className="mt-5 space-y-4">
                <label className="block">
                  <span className="block text-xs font-medium text-[#3F3328]">Email Address</span>
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="admin@deshigee.com"
                    autoComplete="email"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-[#3F3328]">Password</span>
                  <input
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    autoComplete="current-password"
                    className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3.5 py-2.5 text-sm text-[#1E1710] outline-none focus:border-[#B47B2B]"
                  />
                </label>
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E1710] px-5 py-3 text-sm font-medium text-[#FAF7F2] hover:bg-[#35291E] disabled:opacity-50"
                >
                  {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Sign In</span>
                </button>
              </form>
            </>
          )}
        </div>
      </section>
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

  type NavItem = {
    id: AdminTab;
    label: string;
    icon: ComponentType<{ className?: string }>;
    badge?: number;
    perm?: Permission;
    ownerOnly?: boolean;
  };
  const allNavGroups: { group: string; items: NavItem[] }[] = [
    {
      group: 'Operations',
      items: [
        { id: 'overview', label: 'Overview', icon: LayoutDashboard },
        { id: 'orders', label: 'Orders', icon: ShoppingBag, badge: metrics.pending },
        { id: 'leads', label: 'Incomplete Leads', icon: PhoneCall, perm: 'leads.manage' },
        { id: 'customers', label: 'Customers', icon: Users, perm: 'orders.view' },
        { id: 'finance', label: 'Profit & Expenses', icon: Wallet, perm: 'finance.view' },
        { id: 'cod', label: 'COD & Settlements', icon: Landmark, perm: 'cod.manage' },
      ],
    },
    {
      group: 'Catalog & Store',
      items: [
        { id: 'cms', label: 'Landing Page Editor', icon: LayoutTemplate, perm: 'cms.manage' },
        { id: 'packages', label: 'Product & Packages', icon: PackageOpen, perm: 'catalog.manage' },
        { id: 'store', label: 'Pricing, Stock & Delivery', icon: SlidersHorizontal, ownerOnly: true },
        { id: 'batches', label: 'Batches & Coupons', icon: Ticket, ownerOnly: true },
        { id: 'reviews', label: 'Reviews & Subscribers', icon: Star, badge: pendingReviewCount, ownerOnly: true },
      ],
    },
    {
      group: 'Automation',
      items: [
        { id: 'chatbot', label: 'AI Chatbot', icon: Bot, ownerOnly: true },
        { id: 'ecosystem', label: 'Integrations & Alerts', icon: Plug, ownerOnly: true },
        { id: 'marketing', label: 'Ads & Tracking', icon: Megaphone, perm: 'marketing.manage' },
      ],
    },
    {
      group: 'System',
      items: [
        { id: 'staff', label: 'Staff & Roles', icon: UserCog, perm: 'staff.manage' },
        { id: 'activity', label: 'Activity Log', icon: ClipboardList, perm: 'logs.view' },
      ],
    },
  ];
  const adminNav = allNavGroups
    .map((g) => ({
      ...g,
      items: g.items.filter(
        (i) =>
          (!i.perm || myPerms === null || myPerms.includes(i.perm)) &&
          (!i.ownerOnly || myPerms === null || myPerms.includes('staff.manage'))
      ),
    }))
    .filter((g) => g.items.length > 0);
  const activeTabLabel =
    adminNav.flatMap((g) => g.items).find((t) => t.id === tab)?.label || 'Overview';

  const renderNav = (onNavigate?: () => void) => (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Admin sections">
      {adminNav.map((group) => (
        <div key={group.group}>
          <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#E8DFC5]/45">
            {group.group}
          </p>
          <div className="space-y-0.5">
            {group.items.map(({ id, label, icon: Icon, badge }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTab(id);
                    onNavigate?.();
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={`group flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                    active
                      ? 'bg-[#B47B2B] text-[#FFFDF9] shadow-sm'
                      : 'text-[#E8DFC5]/80 hover:bg-[#FAF7F2]/10 hover:text-[#FAF7F2]'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${active ? '' : 'text-[#E5B25D]/80'}`} />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {typeof badge === 'number' && badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                        active ? 'bg-white/25 text-white' : 'bg-[#E5B25D]/20 text-[#E5B25D]'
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
    </nav>
  );

  const renderNavFooter = (onNavigate?: () => void) => (
    <div className="space-y-1 border-t border-[#FAF7F2]/10 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="px-3 pb-2">
        <p className="truncate text-[11px] text-[#E8DFC5]/60">Signed in as</p>
        <p className="truncate text-xs font-medium text-[#FAF7F2]">{user.email}</p>
      </div>
      <button
        type="button"
        onClick={() => {
          onNavigate?.();
          onBackHome();
        }}
        className="flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium text-[#E8DFC5]/80 hover:bg-[#FAF7F2]/10 hover:text-[#FAF7F2]"
      >
        <ArrowLeft className="h-4 w-4 text-[#E5B25D]/80" />
        <span>View storefront</span>
      </button>
      <button
        type="button"
        onClick={() => {
          onNavigate?.();
          signOutAdmin();
        }}
        className="flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium text-[#E8DFC5]/80 hover:bg-[#FAF7F2]/10 hover:text-[#FAF7F2]"
      >
        <LogOut className="h-4 w-4 text-[#E5B25D]/80" />
        <span>Sign out</span>
      </button>
    </div>
  );

  return (
    <div className="min-h-dvh bg-[#F6F2EA] text-[#1E1710]">
      {/* Desktop sidebar (>= 1024px) */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-64 flex-col bg-[#1A120B] text-[#FAF7F2] lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-[#FAF7F2]/10 px-5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#B47B2B] font-display text-sm font-semibold text-[#FFFDF9]">
            DG
          </span>
          <div className="min-w-0">
            <p className="font-display truncate text-[15px] font-semibold leading-tight">
              Deshi Gee
            </p>
            <p className="text-[10px] uppercase tracking-[0.14em] text-[#E5B25D]/80">
              Operations console
            </p>
          </div>
        </div>
        {renderNav()}
        {renderNavFooter()}
      </aside>

      {/* Mobile & tablet slide-over navigation (< 1024px) */}
      {mobileNavOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 bg-[#1A120B]/60 backdrop-blur-xs"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Admin navigation"
            className="relative z-10 flex h-dvh w-72 max-w-[85vw] flex-col bg-[#1A120B] text-[#FAF7F2] shadow-2xl"
          >
            <div className="flex h-16 items-center justify-between border-b border-[#FAF7F2]/10 px-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#B47B2B] font-display text-sm font-semibold text-[#FFFDF9]">
                  DG
                </span>
                <p className="font-display text-[15px] font-semibold">Deshi Gee Admin</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close admin menu"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#FAF7F2] hover:bg-[#FAF7F2]/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {renderNav(() => setMobileNavOpen(false))}
            {renderNavFooter(() => setMobileNavOpen(false))}
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        <ManualOrderModal
          open={manualOrderOpen}
          onClose={() => setManualOrderOpen(false)}
          getIdToken={async () => (user ? user.getIdToken() : '')}
          onCreated={() => {
            void loadAdminWorkspace();
            setPipelineMsg('');
          }}
        />

        {newOrderToast && (
          <div
            role="status"
            aria-live="polite"
            className="no-print fixed right-4 top-20 z-50 flex max-w-sm items-start gap-3 rounded-xl border border-[#B47B2B]/40 bg-white p-4 shadow-xl"
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#1E1710]">
                {newOrderToast.count > 1 ? `${newOrderToast.count} new orders` : 'New order received'}
              </p>
              <p className="mt-0.5 truncate text-xs text-[#635647]">
                {newOrderToast.orderNumber}
                {newOrderToast.customerName ? ` · ${newOrderToast.customerName}` : ''}
              </p>
              <button
                type="button"
                onClick={() => {
                  setTab('orders');
                  setNewOrderToast(null);
                }}
                className="mt-2 rounded-lg bg-[#1E1710] px-3 py-1.5 text-xs font-medium text-[#FAF7F2]"
              >
                View orders
              </button>
            </div>
            <button type="button" onClick={() => setNewOrderToast(null)} aria-label="Dismiss" className="text-[#8A7867] hover:text-[#1E1710]">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Top bar */}
        <header className="no-print sticky top-0 z-20 border-b border-[rgba(30,23,16,0.08)] bg-[#F6F2EA]/90 backdrop-blur">
          <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-3 px-4 sm:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open admin menu"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[rgba(30,23,16,0.14)] bg-white text-[#1E1710] hover:bg-[#F4EFE6] lg:hidden"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-medium text-[#635647]">
                  Admin <span className="mx-1 text-[#B9AD9C]">/</span>
                  <span className="font-semibold text-[#1E1710]">{activeTabLabel}</span>
                </h1>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {loadingData && (
                <span className="hidden items-center gap-1.5 text-xs text-[#635647] sm:inline-flex">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B47B2B]" />
                  Syncing…
                </span>
              )}
              <button
                type="button"
                onClick={toggleSound}
                aria-pressed={soundOn}
                aria-label={soundOn ? 'Turn order alert sound off' : 'Turn order alert sound on'}
                title={soundOn ? 'Order alert sound: on' : 'Order alert sound: off'}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.14)] bg-white px-3 text-xs font-medium text-[#1E1710] hover:bg-[#F4EFE6]"
              >
                {soundOn ? <Volume2 className="h-3.5 w-3.5 text-[#8A5A17]" /> : <VolumeX className="h-3.5 w-3.5 text-[#8A7867]" />}
              </button>
              <button
                type="button"
                onClick={() => loadAdminWorkspace()}
                disabled={loadingData}
                aria-label="Refresh data"
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.14)] bg-white px-3 text-xs font-medium text-[#1E1710] hover:bg-[#F4EFE6] disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#8A5A17] ${loadingData ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>
        </header>

      <section className="mx-auto min-h-[calc(100dvh-64px)] max-w-[1280px] px-4 py-6 sm:px-8 sm:py-8">

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && (
        <div className="space-y-6">
          <PageHeader
            title="Overview"
            description="Today's store health at a glance."
            actions={<HelpInfoButton section="overview" />}
          />

          {/* Needs attention */}
          {(unsetZones.length > 0 ||
            metrics.manualReview > 0 ||
            lowStockVariants.length > 0 ||
            refillDueCount > 0 ||
            pendingReviewCount > 0) && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
              <p className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                <AlertTriangle className="h-4 w-4" />
                Needs your attention
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {unsetZones.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTab('store')}
                    className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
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
                    className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
                  >
                    {metrics.manualReview} order{metrics.manualReview > 1 ? 's' : ''} in risk review
                  </button>
                )}
                {lowStockVariants.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTab('store')}
                    className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
                  >
                    Low stock: {lowStockVariants.map(([w, s]) => `${w} (${s})`).join(', ')}
                  </button>
                )}
                {pendingReviewCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setTab('reviews')}
                    className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
                  >
                    {pendingReviewCount} review{pendingReviewCount > 1 ? 's' : ''} awaiting moderation
                  </button>
                )}
                {refillDueCount > 0 && (
                  <span className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200">
                    {refillDueCount} refill reminder{refillDueCount > 1 ? 's' : ''} due
                  </span>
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

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <Card
              title="Recent orders"
              description="Latest 6 orders"
              className="lg:col-span-2"
              bodyClassName="p-0"
              action={
                <button
                  type="button"
                  onClick={() => setTab('orders')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#8A5A17] hover:underline"
                >
                  View all
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              }
            >
              {orders.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    title="No orders yet"
                    description="New orders from the storefront and chatbot will appear here."
                  />
                </div>
              ) : (
                <ul className="divide-y divide-[rgba(30,23,16,0.06)]">
                  {orders.slice(0, 6).map((o) => (
                    <li key={o.orderNumber}>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('orders');
                          setSelectedOrder(o);
                        }}
                        className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-[#FAF7F2]"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-xs font-semibold">{o.orderNumber}</p>
                          <p className="truncate text-xs text-[#635647]">
                            {o.customerName} · {o.itemsSummary || `${o.weight} × ${o.qty}`}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="font-mono text-xs font-semibold tabular-nums">
                            {formatBdt(o.totalBdt)}
                          </span>
                          <StatusBadge status={o.status} />
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card
              title="Order notifications"
              description="Owner webhook dispatch log"
            >
              <div className="space-y-2 text-xs">
                {webhookInfo?.recentLogs?.slice(0, 6).map((log, i) => (
                  <div
                    key={i}
                    className="rounded-lg border border-[rgba(30,23,16,0.08)] bg-[#FAF7F2] p-3"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="truncate">{log.orderNumber || 'Order'}</span>
                      <StatusBadge
                        status={log.status}
                        tone={log.status === 'sent' ? 'green' : log.status === 'failed' ? 'red' : 'neutral'}
                      />
                    </div>
                    <p className="mt-1 text-[#635647]">{log.detail}</p>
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
        <div className="space-y-5">
          <PageHeader
            title="Orders"
            description="Search, filter and manage customer orders."
            actions={
              <>
                <HelpInfoButton section="orders" />
                <button
                  type="button"
                  onClick={() => setManualOrderOpen(true)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#1E1710] px-3.5 text-xs font-medium text-[#FAF7F2] hover:bg-[#35291E]"
                >
                  <span>+ New manual order</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportOrdersCsv}
                  disabled={filteredOrders.length === 0}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.14)] bg-white px-3.5 text-xs font-medium text-[#1E1710] hover:bg-[#F4EFE6] disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 text-[#8A5A17]" />
                  <span>Export CSV ({filteredOrders.length})</span>
                </button>
              </>
            }
          />

          {ordersHasMore ? (
            <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <span>
                Showing the latest {orders.length}
                {ordersTotal !== null && ordersTotal > orders.length ? ` of ${ordersTotal}` : ''} orders.
                Search, the counts below and CSV export cover only these.
                {olderError && <span className="mt-1 block font-medium text-red-700">{olderError}</span>}
              </span>
              <button
                type="button"
                disabled={loadingOlder || loadingData}
                onClick={() => void loadOlderOrders()}
                className="min-h-[36px] rounded-lg border border-amber-400 bg-white px-3 font-medium disabled:opacity-60"
              >
                {loadingOlder ? 'Loading…' : 'Load older orders'}
              </button>
            </div>
          ) : ordersTotal !== null && ordersTotal > orders.length ? (
            <div className="no-print rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {ordersTotal - orders.length} order(s) are not in this list, usually because they have no
              order date. Running scripts/backfill-timestamps.mjs adds the missing dates.
            </div>
          ) : null}

          <div className="no-print space-y-3">
            <div className="relative max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A7867]" />
              <input
                type="search"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Search order ID, phone or customer"
                aria-label="Search orders"
                className="min-h-[42px] w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white pl-9 pr-3 text-base text-[#1E1710] placeholder:text-[#8A7867] focus:border-[#B47B2B] focus:outline-none focus:ring-2 focus:ring-[#B47B2B]/20 sm:text-sm"
              />
            </div>
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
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

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div
              className={`no-print overflow-hidden rounded-2xl border border-[rgba(30,23,16,0.08)] bg-white shadow-[0_1px_2px_rgba(30,23,16,0.04)] ${
                selectedOrder ? 'lg:col-span-7' : 'lg:col-span-12'
              }`}
            >
              {filteredOrders.length > 0 && (
                <div className="hidden grid-cols-[1.4fr_1fr_auto] gap-4 border-b border-[rgba(30,23,16,0.06)] bg-[#FAF7F2] px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-[#8A7867] md:grid">
                  <span>Order</span>
                  <span>Status</span>
                  <span className="text-right">Total</span>
                </div>
              )}
              <ul className="divide-y divide-[rgba(30,23,16,0.06)]">
                {filteredOrders.map((order) => {
                  const isSelected = selectedOrder?.orderNumber === order.orderNumber;
                  return (
                    <li key={order.orderNumber}>
                      <button
                        type="button"
                        onClick={() => setSelectedOrder(order)}
                        aria-current={isSelected ? 'true' : undefined}
                        className={`grid w-full cursor-pointer grid-cols-[1fr_auto] gap-x-4 gap-y-2 px-5 py-3.5 text-left transition-colors md:grid-cols-[1.4fr_1fr_auto] md:items-center ${
                          isSelected ? 'bg-[#F4EFE6]' : 'hover:bg-[#FAF7F2]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-semibold">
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
                          <p className="mt-0.5 truncate text-xs text-[#635647]">
                            {order.customerName} · {order.phone} · {order.district}
                          </p>
                        </div>
                        <span className="text-right font-mono text-sm font-semibold tabular-nums text-[#1E1710] md:order-3">
                          {formatBdt(order.totalBdt)}
                        </span>
                        <div className="col-span-2 flex flex-wrap items-center gap-1.5 md:col-span-1 md:order-2">
                          <StatusBadge status={order.status} label={ORDER_STATUS_LABELS[order.status]} />
                          {order.status === 'delivered' && order.paymentMethod === 'cod' && (
                            <StatusBadge
                              status={order.collectionStatus || 'awaiting'}
                              label={COLLECTION_LABELS[order.collectionStatus || 'awaiting']}
                            />
                          )}
                          <StatusBadge
                            status={order.paymentStatus}
                            label={
                              order.paymentStatus === 'cod_due'
                                ? 'COD due'
                                : `${order.paymentMethod.toUpperCase()} · ${order.paymentStatus.replace(/_/g, ' ')}`
                            }
                          />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {filteredOrders.length === 0 && (
                <div className="p-5">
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
                className="fixed inset-0 z-40 flex justify-end bg-[#1A120B]/50 backdrop-blur-xs lg:static lg:inset-auto lg:z-auto lg:col-span-5 lg:block lg:bg-transparent lg:backdrop-blur-none"
              >
                <div className="h-dvh w-full max-w-lg overflow-y-auto overscroll-contain bg-[#FFFDF9] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl lg:h-auto lg:max-w-none lg:overflow-visible lg:rounded-2xl lg:border lg:border-[rgba(30,23,16,0.14)] lg:p-6 lg:shadow-none">
                  <div className="sticky top-0 z-10 -mx-5 -mt-5 mb-4 flex items-start justify-between gap-2 border-b border-[rgba(30,23,16,0.10)] bg-[#FFFDF9]/95 px-5 py-4 backdrop-blur-xs lg:static lg:mx-0 lg:mt-0 lg:mb-0 lg:border-b-0 lg:bg-transparent lg:p-0">
                    <div>
                      <p className="font-mono text-xs uppercase text-[#8A5A17]">
                        Order Receipt &amp; Controls
                      </p>
                      <h3 className="font-display mt-1 text-2xl font-semibold">
                        {selectedOrder.orderNumber}
                      </h3>
                    </div>
                    <div className="no-print flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.2)] px-3 py-1.5 text-xs font-medium hover:bg-[#F2ECE1]"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Print Receipt</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedOrder(null)}
                        aria-label="Close order details"
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-[rgba(30,23,16,0.2)] text-[#1E1710] hover:bg-[#F2ECE1] lg:hidden"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                <div className="no-print mt-4 flex flex-wrap gap-2">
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
                          name: 'Deshi Gee',
                          phone: settings.supportPhone || '',
                          address: settings.businessAddress || '',
                        });
                        if (!printOrderDocument(html)) {
                          setPipelineMsg('Unable to open print preview in this browser.');
                        }
                      }}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-3 text-[11px] font-medium hover:bg-[#F4EFE6]"
                    >
                      <Printer className="h-3 w-3 text-[#8A5A17]" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                <dl className="mt-5 space-y-2.5 border-y border-[rgba(30,23,16,0.10)] py-4 text-xs">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-[#635647]">Customer</dt>
                    <dd className="text-right font-medium">{selectedOrder.customerName}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-[#635647]">Phone</dt>
                    <dd className="font-mono text-right">{selectedOrder.phone}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-[#635647]">Address</dt>
                    <dd className="max-w-[220px] break-words text-right">
                      {selectedOrder.address}, {selectedOrder.area},{' '}
                      {selectedOrder.district}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-[#635647]">Jar &amp; Qty</dt>
                    <dd className="font-mono text-right">
                      {selectedOrder.itemsSummary ||
                        `${selectedOrder.weight} × ${selectedOrder.qty}`}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-[#635647]">Payment</dt>
                    <dd className="font-mono text-right uppercase break-all">
                      {selectedOrder.paymentMethod}{' '}
                      {selectedOrder.txnId ? `(${selectedOrder.txnId})` : ''}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 font-semibold">
                    <dt className="shrink-0">Total</dt>
                    <dd className="font-mono tabular-nums text-[#8A5A17]">
                      {formatBdt(selectedOrder.totalBdt)}
                    </dd>
                  </div>
                </dl>

                {/* Only inline images: the field comes from the customer. */}
                {shownProof.startsWith('data:image/') && (
                  <div className="mt-4">
                    <p className="mb-1.5 text-xs font-medium text-[#635647]">
                      Attached MFS Proof:
                    </p>
                    <img
                      src={shownProof}
                      alt="Payment proof screenshot"
                      className="max-h-48 rounded-lg border border-[rgba(30,23,16,0.12)]"
                    />
                  </div>
                )}
                {fetchedProof.orderNumber === selectedOrder.orderNumber && fetchedProof.error && (
                  <p role="alert" className="mt-3 text-xs font-medium text-red-800">
                    {fetchedProof.error}
                  </p>
                )}

                <div className="no-print mt-5 space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-[#635647]">
                      Fulfilment status
                    </label>
                    <select
                      value={selectedOrder.status}
                      disabled={pipelineBusy}
                      onChange={(e) =>
                        handleOrderPipelineUpdate(selectedOrder, { status: e.target.value as OrderStatus })
                      }
                      className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-[#FAF7F2] px-3 py-2 text-base disabled:opacity-60 sm:text-xs"
                    >
                      <option value={selectedOrder.status}>{ORDER_STATUS_LABELS[selectedOrder.status]} (current)</option>
                      {allowedNextStatuses(selectedOrder.status).map((s) => (
                        <option key={s} value={s}>
                          → {ORDER_STATUS_LABELS[s]}
                        </option>
                      ))}
                    </select>
                    {allowedNextStatuses(selectedOrder.status).length === 0 && (
                      <p className="mt-1 text-[11px] text-[#8A7867]">
                        This order is in a final state and cannot change status.
                      </p>
                    )}
                  </div>

                  {selectedOrder.paymentMethod === 'cod' &&
                    ['delivered', 'delivery_failed', 'returned'].includes(selectedOrder.status) && (
                      <div className="space-y-2.5 rounded-xl border border-[rgba(30,23,16,0.12)] bg-[#FAF7F2] p-3 text-xs">
                        <p className="font-semibold text-[#1E1710]">COD cash tracking</p>
                        <p className="text-[11px] text-[#635647]">
                          Delivered does not mean the cash reached you. Mark what the courier actually collected and paid out.
                        </p>
                        <div>
                          <label className="block text-[11px] text-[#635647]">Collection status</label>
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
                                void handleOrderPipelineUpdate(selectedOrder, { collectionStatus: next });
                              }
                            }}
                            className="mt-0.5 w-full rounded border border-[rgba(30,23,16,0.18)] bg-white px-2.5 py-1.5 text-base disabled:opacity-60 sm:text-xs"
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
                                className="w-full rounded border border-[rgba(30,23,16,0.2)] bg-white px-2.5 py-1.5 text-xs"
                              />
                              <button
                                type="button"
                                disabled={pipelineBusy}
                                onClick={() => {
                                  const amt = Number(partialAmount);
                                  if (!Number.isFinite(amt) || amt <= 0) {
                                    setPipelineMsg('Enter a valid collected amount greater than 0.');
                                    return;
                                  }
                                  setPartialInputOrderId(null);
                                  void handleOrderPipelineUpdate(selectedOrder, {
                                    collectionStatus: 'partial',
                                    collectedAmountBdt: amt,
                                  });
                                }}
                                className="shrink-0 rounded bg-[#1E1710] px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#3A2F24] disabled:opacity-50"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setPartialInputOrderId(null)}
                                className="shrink-0 rounded border border-[rgba(30,23,16,0.2)] px-2 py-1.5 text-[11px] text-[#635647] hover:bg-[#EFE7DA]"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                          {typeof selectedOrder.collectedAmountBdt === 'number' && selectedOrder.collectedAmountBdt > 0 && (
                            <p className="mt-1 font-mono text-[11px] text-[#8A5A17]">
                              Collected {formatBdt(selectedOrder.collectedAmountBdt)} of {formatBdt(selectedOrder.totalBdt)}
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#635647]">Settlement from courier</label>
                          <select
                            value={selectedOrder.settlementStatus || 'pending'}
                            disabled={pipelineBusy}
                            onChange={(e) =>
                              handleOrderPipelineUpdate(selectedOrder, {
                                settlementStatus: e.target.value as SettlementStatus,
                              })
                            }
                            className="mt-0.5 w-full rounded border border-[rgba(30,23,16,0.18)] bg-white px-2.5 py-1.5 text-base disabled:opacity-60 sm:text-xs"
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
                    <p role="status" className="text-[11px] font-medium text-[#8A5A17]">
                      {pipelineMsg}
                    </p>
                  )}

                  {selectedOrder.paymentMethod !== 'cod' && (
                  <div>
                    <label className="block text-xs font-medium text-[#635647]">
                      Payment Verification Status
                    </label>
                    <select
                      value={selectedOrder.paymentStatus}
                      disabled={pipelineBusy}
                      onChange={(e) =>
                        handleOrderPipelineUpdate(selectedOrder, {
                          paymentStatus: e.target.value as PaymentStatus,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-[#FAF7F2] px-3 py-2 text-base sm:text-xs"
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
                    className="rounded-xl border border-[rgba(30,23,16,0.12)] bg-[#FAF7F2] p-3 text-xs space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 font-semibold text-[#1E1710]">
                        <Truck className="h-3.5 w-3.5 text-[#8A5A17]" />
                        <span>Courier &amp; Consignment</span>
                      </span>
                      {selectedOrder.courierTrackingUrl &&
                        /^https:\/\/[^\s]+$/i.test(selectedOrder.courierTrackingUrl) && (
                          <a
                            href={selectedOrder.courierTrackingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8A5A17] hover:underline"
                          >
                            <span>Open Link</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="block text-[10px] text-[#635647]">Partner</label>
                        <select
                          value={courierPartnerDraft}
                          onChange={(e) => setCourierPartnerDraft(e.target.value as CourierPartner)}
                          className="mt-0.5 w-full rounded border border-[rgba(30,23,16,0.18)] bg-[#FFFDF9] px-2.5 py-1.5 text-base sm:text-xs"
                        >
                          <option value="steadfast">Steadfast</option>
                          <option value="pathao">Pathao</option>
                          <option value="redx">RedX</option>
                          <option value="manual">Manual / Local Rider</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#635647]">Consignment ID</label>
                        <input
                          type="text"
                          value={consignmentIdDraft}
                          onChange={(e) => setConsignmentIdDraft(e.target.value)}
                          placeholder="SF-994210"
                          className="mt-0.5 w-full rounded border border-[rgba(30,23,16,0.18)] bg-[#FFFDF9] px-2.5 py-1.5 font-mono text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#635647]">
                        Tracking URL (https:// optional — auto-built if blank)
                      </label>
                      <input
                        type="url"
                        value={courierUrlDraft}
                        onChange={(e) => setCourierUrlDraft(e.target.value)}
                        placeholder="https://steadfast.com.bd/t/..."
                        className="mt-0.5 w-full rounded border border-[rgba(30,23,16,0.18)] bg-[#FFFDF9] px-2.5 py-1.5 font-mono text-base sm:text-xs"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-[#635647]">
                      <input
                        type="checkbox"
                        checked={courierMarkShipped && isAwaitingShipment(selectedOrder.status)}
                        disabled={!isAwaitingShipment(selectedOrder.status)}
                        onChange={(e) => setCourierMarkShipped(e.target.checked)}
                      />
                      <span>Mark order status as Shipped on save</span>
                    </label>
                    {courierFeedback && (
                      <p className="text-[11px] font-medium text-[#8A5A17]">{courierFeedback}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={courierSaving || courierBooking}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#1E1710] px-3 py-1.5 text-[11px] font-medium text-[#FAF7F2] hover:bg-[#35291E] disabled:opacity-50"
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
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#B47B2B] bg-[#FFFDF9] px-3 py-1.5 text-[11px] font-medium text-[#8A5A17] hover:bg-[#F2ECE1] disabled:opacity-50"
                        >
                          {courierBooking ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <ExternalLink className="h-3 w-3" />
                          )}
                          <span>
                            Auto-Book {courierPartnerDraft.toUpperCase()} API
                          </span>
                        </button>
                      )}
                    </div>
                  </form>

                  {/* Risk Signals & Manual Review Queue Controls */}
                  <div className="rounded-xl border border-[rgba(30,23,16,0.12)] bg-[#FAF7F2] p-3 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#1E1710]">
                        Risk &amp; Review ({selectedOrder.reviewStatus || 'auto_approved'})
                      </span>
                      <span className="font-mono text-[#8A5A17]">
                        Score: {selectedOrder.riskScore ?? 0}/100
                      </span>
                    </div>
                    {selectedOrder.riskSignals && selectedOrder.riskSignals.length > 0 && (
                      <p className="font-mono text-[11px] text-[#635647]">
                        Signals: {selectedOrder.riskSignals.join(', ')}
                      </p>
                    )}
                    {selectedOrder.duplicateWarning && (
                      <p className="text-[11px] text-amber-900">
                        {selectedOrder.duplicateWarning}
                      </p>
                    )}
                    {selectedOrder.paymentMethod === 'cod' && (
                      <p className="text-[11px] text-[#635647]">
                        COD OTP Provider:{' '}
                        <span className="font-mono font-medium">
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
                            handleAdminRiskDecision(selectedOrder, 'admin_review_approve')
                          }
                          className="rounded-lg bg-[#1E1710] px-3 py-1.5 text-[11px] font-medium text-[#FAF7F2] disabled:opacity-50"
                        >
                          Approve Review &amp; Confirm
                        </button>
                        <button
                          type="button"
                          disabled={reviewActionLoading || !canTransition(selectedOrder.status, 'cancelled')}
                          onClick={() =>
                            handleAdminRiskDecision(selectedOrder, 'admin_review_reject')
                          }
                          className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-[11px] font-medium text-red-800 disabled:opacity-50"
                        >
                          Reject &amp; Cancel
                        </button>
                      </div>
                    )}
                    {reviewMsg && (
                      <p role="alert" className="text-[11px] font-medium text-red-800">
                        {reviewMsg}
                      </p>
                    )}
                  </div>

                  {/* Order Audit Logs */}
                  <div className="rounded-xl border border-[rgba(30,23,16,0.10)] bg-[#FAF7F2] p-3 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#1E1710]">
                        Audit History ({auditLogs.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => loadOrderAuditLogs(selectedOrder.orderNumber)}
                        className="text-[11px] font-medium text-[#8A5A17] hover:underline"
                      >
                        {loadingAuditLogs ? 'Loading...' : 'Refresh'}
                      </button>
                    </div>
                    {auditLogs.length === 0 ? (
                      <p className="text-[11px] text-[#635647]">
                        No audit events recorded yet.
                      </p>
                    ) : (
                      <ul className="space-y-1.5 max-h-44 overflow-y-auto">
                        {auditLogs.map((log) => (
                          <li
                            key={log.id}
                            className="rounded border border-[rgba(30,23,16,0.08)] bg-white px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="flex justify-between font-mono text-[10px] text-[#8A5A17]">
                              <span>
                                {log.action} · {log.actorType}
                              </span>
                              <span>
                                {log.previousStatus ? `${log.previousStatus}→` : ''}
                                {log.nextStatus}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[#1E1710]">{log.summary}</p>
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

      {/* TAB: COD COLLECTION & SETTLEMENTS */}
      {tab === 'cod' && (
        <CodSettlementPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
      )}

      {/* TAB: PROFIT & EXPENSES */}
      {tab === 'finance' && (
        <ProfitExpensesPanel getIdToken={async () => (user ? user.getIdToken() : '')} />
      )}

      {/* TAB 3: STORE, STOCK, DELIVERY & CONTACT CONFIG */}
      {tab === 'store' && (
        <form onSubmit={handleSaveSettings} className="space-y-6 pb-24">
          <PageHeader
            title="Pricing, stock & delivery"
            description="Everything customers see about price, availability, delivery and how to reach you."
          />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card
              title="Jar pricing & stock"
              description="One product, two sizes."
              action={<HelpInfoButton section="store_pricing_stock" />}
              bodyClassName="space-y-3 p-5"
            >
              {(['500g', '1kg'] as const).map((w) => {
                const priceKey = w === '500g' ? 'price500g' : 'price1kg';
                const stockKey = w === '500g' ? 'stock500g' : 'stock1kg';
                const stock = Number(draftSettings[stockKey]);
                return (
                  <div
                    key={w}
                    className="rounded-xl border border-[rgba(30,23,16,0.08)] bg-[#FAF7F2] p-3"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-sm font-semibold">{w} jar</span>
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
                        onChange={(n) => setDraftSettings({ ...draftSettings, [priceKey]: n })}
                      />
                      <NumberField
                        label="Stock (jars)"
                        value={draftSettings[stockKey]}
                        onChange={(n) => setDraftSettings({ ...draftSettings, [stockKey]: n })}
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
              bodyClassName="space-y-4 p-5"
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
                          // A new amount drops any earlier "free" mark.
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
                          <label className="mt-1.5 flex min-h-[32px] items-center gap-2 text-xs text-[#5C4B3C]">
                            <input
                              type="checkbox"
                              checked={free}
                              onChange={(e) => {
                                // Unticking returns to the saved state, so nothing looks unsaved.
                                const marks = { ...draftSettings.ownerConfirmedFields };
                                const before = settings.ownerConfirmedFields?.[field];
                                if (e.target.checked) marks[field] = true;
                                else if (before === false) marks[field] = false;
                                else delete marks[field];
                                setDraftSettings({
                                  ...draftSettings,
                                  [field]: e.target.checked || settings[field] !== undefined ? 0 : undefined,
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
                  onChange={(v) => setDraftSettings({ ...draftSettings, estimatedSuburbanDays: v })}
                />
                <TextField
                  label="Remote delivery time"
                  placeholder="Not set"
                  value={draftSettings.estimatedRemoteDays ?? ''}
                  onChange={(v) => setDraftSettings({ ...draftSettings, estimatedRemoteDays: v })}
                />
                <NumberField
                  label="Dispatch cut-off hour"
                  hint="(BST 0–23, 0 = not set)"
                  max={23}
                  value={draftSettings.dispatchCutoffHourBst ?? 0}
                  onChange={(n) => setDraftSettings({ ...draftSettings, dispatchCutoffHourBst: n })}
                />
                <NumberField
                  label="Free delivery from"
                  prefix="৳"
                  value={draftSettings.freeDeliveryThreshold}
                  onChange={(n) => setDraftSettings({ ...draftSettings, freeDeliveryThreshold: n })}
                />
              </div>
            </Card>

            <Card
              title="Payments & COD"
              description="Manual mobile-banking numbers and COD safety checks."
              bodyClassName="space-y-4 p-5"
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
                  onChange={(n) => setDraftSettings({ ...draftSettings, advanceDiscountPct: n })}
                />
                <NumberField
                  label="High-value COD flag"
                  hint="(৳, 0 = not set)"
                  value={draftSettings.codHighValueThresholdBdt ?? 0}
                  onChange={(n) => setDraftSettings({ ...draftSettings, codHighValueThresholdBdt: n })}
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
              bodyClassName="space-y-4 p-5"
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
          <div className="no-print fixed inset-x-0 bottom-0 z-20 border-t border-[rgba(30,23,16,0.1)] bg-white/95 backdrop-blur lg:left-64">
            <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-4 py-3 sm:px-8">
              <p
                role="status"
                className={`min-w-0 truncate text-xs font-medium ${
                  settingsDirty ? 'text-amber-800' : settingsSavedMsg ? 'text-[#8A5A17]' : 'text-[#8A7867]'
                }`}
              >
                {settingsDirty ? 'You have unsaved changes' : settingsSavedMsg || 'All changes saved'}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={!settingsDirty || savingSettings}
                  onClick={() => {
                    setDraftSettings(settings);
                    setSettingsSavedMsg('');
                  }}
                  className="min-h-[40px] rounded-lg border border-[rgba(30,23,16,0.14)] bg-white px-4 text-xs font-medium text-[#1E1710] hover:bg-[#F4EFE6] disabled:opacity-50"
                >
                  Discard
                </button>
                <button
                  type="submit"
                  disabled={savingSettings || !settingsDirty}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#B47B2B] px-5 text-sm font-medium text-[#FFFDF9] hover:bg-[#96621B] disabled:opacity-50"
                >
                  {savingSettings ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  <span>Save changes</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* TAB 4: BATCHES & COUPONS */}
      {tab === 'batches' && (
        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-2">
          <form
            onSubmit={handleSaveBatch}
            className="space-y-4 rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-6"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold">
                Batch Provenance &amp; Lab Record
              </h2>
              <HelpInfoButton section="batches" />
            </div>
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <label htmlFor="bc-field-1" className="text-[#635647]">Batch Code</label>
                <input
                  id="bc-field-1"
                  type="text"
                  value={batchDraft.batchCode}
                  onChange={(e) =>
                    setBatchDraft({ ...batchDraft, batchCode: e.target.value.toUpperCase() })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 font-mono text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-2" className="text-[#635647]">Origin District</label>
                <input
                  id="bc-field-2"
                  type="text"
                  value={batchDraft.originDistrict}
                  onChange={(e) =>
                    setBatchDraft({ ...batchDraft, originDistrict: e.target.value })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-3" className="text-[#635647]">Production Date</label>
                <input
                  id="bc-field-3"
                  type="text"
                  value={batchDraft.productionDate}
                  onChange={(e) =>
                    setBatchDraft({ ...batchDraft, productionDate: e.target.value })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-4" className="text-[#635647]">Expiry Date</label>
                <input
                  id="bc-field-4"
                  type="text"
                  value={batchDraft.expiryDate}
                  onChange={(e) =>
                    setBatchDraft({ ...batchDraft, expiryDate: e.target.value })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
                />
              </div>
            </div>
            <div className="text-xs">
              <label htmlFor="bc-field-5" className="text-[#635647]">Regulatory Licence Details</label>
              <input
                id="bc-field-5"
                type="text"
                value={batchDraft.licenceDetails}
                onChange={(e) =>
                  setBatchDraft({ ...batchDraft, licenceDetails: e.target.value })
                }
                className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
              />
            </div>
            <div className="text-xs">
              <label htmlFor="bc-field-6" className="text-[#635647]">Lab Report PDF URL</label>
              <input
                id="bc-field-6"
                type="url"
                value={batchDraft.labReportUrl}
                onChange={(e) =>
                  setBatchDraft({ ...batchDraft, labReportUrl: e.target.value })
                }
                placeholder="https://..."
                className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <label className="block text-[#635647]">
                <span>Milk Source</span>
                <input
                  type="text"
                  maxLength={140}
                  value={batchDraft.milkSource}
                  onChange={(e) => setBatchDraft({ ...batchDraft, milkSource: e.target.value })}
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
                />
              </label>
              <label className="block text-[#635647]">
                <span>Lab Report Status</span>
                <input
                  type="text"
                  maxLength={120}
                  value={batchDraft.labReportStatus}
                  onChange={(e) => setBatchDraft({ ...batchDraft, labReportStatus: e.target.value })}
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 text-base sm:text-xs"
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#635647]">
              <input
                type="checkbox"
                checked={batchDraft.active}
                onChange={(e) => setBatchDraft({ ...batchDraft, active: e.target.checked })}
              />
              <span>Active batch (unchecked shows as archived)</span>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="min-h-[42px] rounded-lg bg-[#1E1710] px-5 py-2.5 text-xs font-medium text-[#FAF7F2]"
              >
                Save Batch Record
              </button>
              <span role="status" className="text-xs font-medium text-[#8A5A17]">{batchMsg}</span>
            </div>

            <div className="border-t border-[rgba(30,23,16,0.10)] pt-4 space-y-2">
              {batches.map((b) => (
                <div key={b.batchCode} className="flex flex-wrap justify-between gap-2 text-xs">
                  <span className="font-mono font-medium">{b.batchCode}</span>
                  <span className="text-[#635647]">
                    {b.productionDate} → {b.expiryDate}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleEditBatch(b)}
                    aria-label={`Edit batch ${b.batchCode}`}
                    className="min-h-[32px] rounded-md border border-[rgba(30,23,16,0.18)] bg-white px-3 font-medium text-[#8A5A17]"
                  >
                    Edit
                  </button>
                </div>
              ))}
            </div>
          </form>

          <form
            onSubmit={handleSaveCoupon}
            className="space-y-4 rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-6"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold">Promo Coupons</h2>
              <HelpInfoButton section="coupons" />
            </div>
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div>
                <label htmlFor="bc-field-7" className="text-[#635647]">Code</label>
                <input
                  id="bc-field-7"
                  type="text"
                  value={couponDraft.code}
                  onChange={(e) =>
                    setCouponDraft({ ...couponDraft, code: e.target.value.toUpperCase() })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 font-mono text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-8" className="text-[#635647]">Discount %</label>
                <input
                  id="bc-field-8"
                  type="number"
                  min={0}
                  max={40}
                  value={couponDraft.discountPct}
                  onChange={(e) =>
                    setCouponDraft({ ...couponDraft, discountPct: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 font-mono text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-9" className="text-[#635647]">Min Subtotal (৳)</label>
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
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 font-mono text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-10" className="text-[#635647]">Expires At (YYYY-MM-DD, optional)</label>
                <input
                  id="bc-field-10"
                  type="text"
                  value={couponDraft.expiresAt || ''}
                  onChange={(e) =>
                    setCouponDraft({ ...couponDraft, expiresAt: e.target.value })
                  }
                  placeholder="2027-12-31"
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 font-mono text-base sm:text-xs"
                />
              </div>
              <div>
                <label htmlFor="bc-field-11" className="text-[#635647]">Max Uses (0 = unlimited)</label>
                <input
                  id="bc-field-11"
                  type="number"
                  min={0}
                  value={couponDraft.maxUses ?? 0}
                  onChange={(e) =>
                    setCouponDraft({ ...couponDraft, maxUses: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] px-3 py-2 font-mono text-base sm:text-xs"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-xs text-[#635647]">
                  <input
                    type="checkbox"
                    checked={Boolean(couponDraft.stackableWithAdvance)}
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
              <label className="block text-xs text-[#635647]">
                <span>Starts on</span>
                <input
                  type="date"
                  value={couponDraft.startsAt || ''}
                  onChange={(e) => setCouponDraft({ ...couponDraft, startsAt: e.target.value })}
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] bg-white px-2.5 py-1.5 text-base sm:text-sm"
                />
              </label>
              <label className="block text-xs text-[#635647]">
                <span>Max discount (৳, 0 = no cap)</span>
                <input
                  type="number"
                  min={0}
                  value={couponDraft.maxDiscountBdt ?? 0}
                  onChange={(e) => setCouponDraft({ ...couponDraft, maxDiscountBdt: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[rgba(30,23,16,0.18)] bg-white px-2.5 py-1.5 font-mono text-base sm:text-sm"
                />
              </label>
              <div className="flex flex-col justify-end gap-2 pb-1">
                <label className="flex items-center gap-2 text-xs text-[#635647]">
                  <input
                    type="checkbox"
                    checked={Boolean(couponDraft.freeDelivery)}
                    onChange={(e) => setCouponDraft({ ...couponDraft, freeDelivery: e.target.checked })}
                  />
                  <span>Free delivery with this coupon</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-[#635647]">
                  <input
                    type="checkbox"
                    checked={couponDraft.active !== false}
                    onChange={(e) => setCouponDraft({ ...couponDraft, active: e.target.checked })}
                  />
                  <span>Active (customers can use it)</span>
                </label>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="min-h-[42px] rounded-lg bg-[#B47B2B] px-5 py-2.5 text-xs font-medium text-[#FFFDF9]"
              >
                Save Coupon Code
              </button>
              <span role="status" className="text-xs font-medium text-[#8A5A17]">{couponMsg}</span>
            </div>

            <div className="border-t border-[rgba(30,23,16,0.10)] pt-4 space-y-2">
              {coupons.map((c) => (
                <div
                  key={c.code}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#FAF7F2] px-3 py-2 text-xs"
                >
                  <span className="font-mono font-semibold">{c.code}</span>
                  <span>
                    {c.discountPct}% off{c.maxDiscountBdt ? ` (max ${formatBdt(c.maxDiscountBdt)})` : ''}
                    {c.freeDelivery ? ' + free delivery' : ''} · Min {formatBdt(c.minSubtotalBdt)}
                    {c.maxUses ? ` · ${c.usedCount || 0}/${c.maxUses} used` : ''}
                    {c.startsAt ? ` · From ${c.startsAt.slice(0, 10)}` : ''}
                    {c.expiresAt ? ` · Exp ${c.expiresAt.slice(0, 10)}` : ''}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={`font-medium ${c.active !== false ? 'text-[#1F6B3A]' : 'text-[#A3372C]'}`}>
                      {c.active !== false ? 'Active' : 'Inactive'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleEditCoupon(c)}
                      aria-label={`Edit coupon ${c.code}`}
                      className="min-h-[32px] rounded-md border border-[rgba(30,23,16,0.18)] bg-white px-3 font-medium text-[#8A5A17]"
                    >
                      Edit
                    </button>
                  </span>
                </div>
              ))}
            </div>
          </form>
        </div>
      )}

      {/* TAB 5: REVIEWS MODERATION & SUBSCRIBERS */}
      {tab === 'reviews' && (
        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold">
                Customer Review Moderation Queue
              </h2>
              <HelpInfoButton section="reviews" />
            </div>
            {moderationMsg && (
              <p role="alert" className="text-xs font-medium text-red-800">
                {moderationMsg}
              </p>
            )}
            {reviews.map((rev) => (
              <div
                key={rev.id}
                className="rounded-xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-sm">
                      {rev.customerName} ·{' '}
                      <span className="text-[#635647]">{rev.district}</span>
                    </p>
                    <p className="font-mono text-xs text-[#8A5A17]">
                      Rating: {rev.rating}/5 · Status: {rev.status.toUpperCase()} ·{' '}
                      {rev.verifiedPurchase
                        ? `Verified buyer${rev.orderNumber ? ` (${rev.orderNumber})` : ''}`
                        : 'Not a verified buyer'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void moderateReview(rev, 'approved')}
                      className="rounded-lg bg-[#1E1710] px-3 py-1.5 text-xs font-medium text-[#FAF7F2]"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void moderateReview(rev, 'rejected')}
                      className="rounded-lg border border-[rgba(30,23,16,0.2)] px-3 py-1.5 text-xs"
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteReview(rev)}
                      aria-label="Delete review"
                      className="p-1.5 text-red-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#1E1710]">{rev.comment}</p>
              </div>
            ))}
            {reviews.length === 0 && (
              <p className="text-sm text-[#635647]">No customer reviews submitted yet.</p>
            )}
          </div>

          <div className="space-y-6 lg:col-span-4">
            <div className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
                  <BellRing className="h-4 w-4 text-[#B47B2B]" />
                  <span>Refill Reminders ({refillReminders.length})</span>
                </h2>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs tabular-nums text-[#8A5A17]">
                    {refillDueCount} due
                  </span>
                  <HelpInfoButton section="refill_reminders" />
                </div>
              </div>
              <p className="mt-1 text-xs text-[#635647]">
                Opt-in customer refill schedules. Dispatch triggers configured WhatsApp/Email
                webhooks and advances the next due date.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={refillDispatchBusy}
                  onClick={() => handleDispatchRefillQueue(true)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[rgba(30,23,16,0.2)] bg-[#FAF7F2] px-3 py-1.5 text-xs font-medium text-[#1E1710] hover:bg-[#F2ECE1] disabled:opacity-50"
                >
                  <span>Preview Due</span>
                </button>
                <button
                  type="button"
                  disabled={refillDispatchBusy || refillDueCount === 0}
                  onClick={() => handleDispatchRefillQueue(false)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#B47B2B] px-3 py-1.5 text-xs font-medium text-[#FFFDF9] hover:bg-[#96621B] disabled:opacity-50"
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
                <p className="mt-2.5 text-xs font-medium text-[#8A5A17]">
                  {refillDispatchReport}
                </p>
              )}
              <ul className="mt-4 max-h-64 divide-y divide-[rgba(30,23,16,0.08)] overflow-y-auto text-xs">
                {refillReminders.map((r) => {
                  const isDue =
                    r.status === 'active' &&
                    Number.isFinite(Date.parse(r.nextReminderAtIso)) &&
                    Date.parse(r.nextReminderAtIso) <= Date.now();
                  return (
                    <li key={r.id} className="py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#1E1710]">
                          {r.orderNumber} · {r.weight || '500g'}
                        </span>
                        <span
                          className={`font-mono text-[10.5px] uppercase ${
                            isDue ? 'font-semibold text-amber-800' : 'text-[#635647]'
                          }`}
                        >
                          {isDue ? 'due now' : r.status}
                        </span>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#635647]">
                        Every {r.intervalDays}d · Next{' '}
                        {new Date(r.nextReminderAtIso).toLocaleDateString()} · Sent{' '}
                        {r.reminderCount || 0}×
                      </p>
                    </li>
                  );
                })}
                {refillReminders.length === 0 && (
                  <li className="py-4 text-[#635647]">
                    No opt-in refill reminders scheduled yet.
                  </li>
                )}
              </ul>
            </div>

            <div className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold">
                  Newsletter Subscribers ({subscribers.length}
                  {subscribersHaveMore ? '+' : ''})
                </h2>
                <HelpInfoButton section="subscribers" />
              </div>
              <ul className="mt-4 divide-y divide-[rgba(30,23,16,0.08)] text-xs">
                {subscribers.map((s) => (
                  <li key={s.id} className="flex justify-between py-2.5">
                    <span>{s.email}</span>
                    <span className="uppercase text-[#635647]">{s.lang}</span>
                  </li>
                ))}
                {subscribers.length === 0 && (
                  <li className="py-4 text-[#635647]">No subscribers yet.</li>
                )}
              </ul>
              {subscribersHaveMore && (
                <button
                  type="button"
                  onClick={() => void loadMoreSubscribers()}
                  className="mt-3 min-h-[36px] rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 text-xs font-medium"
                >
                  Load more subscribers
                </button>
              )}
            </div>
          </div>
        </div>
      )}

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
