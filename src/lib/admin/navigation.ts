import type { Permission } from '../auth/permissions';

export type AdminTab =
  | 'overview'
  | 'orders'
  | 'customers'
  | 'marketing'
  | 'cms'
  | 'packages'
  | 'finance'
  | 'cod'
  | 'leads'
  | 'staff'
  | 'activity'
  | 'store'
  | 'batches'
  | 'reviews'
  | 'chatbot'
  | 'ecosystem';

export interface AdminNavItemMeta {
  id: AdminTab;
  label: string;
  group: string;
  keywords: string[];
  perm?: Permission;
  ownerOnly?: boolean;
}

export interface AdminNavGroupMeta {
  group: string;
  items: AdminNavItemMeta[];
}

export const ADMIN_NAV_GROUPS: AdminNavGroupMeta[] = [
  {
    group: 'Operations',
    items: [
      {
        id: 'overview',
        label: 'Overview',
        group: 'Operations',
        keywords: ['dashboard', 'home', 'summary', 'stats', 'kpi'],
      },
      {
        id: 'orders',
        label: 'Orders',
        group: 'Operations',
        keywords: ['order', 'receipt', 'invoice', 'courier', 'ship', 'print', 'manual'],
      },
      {
        id: 'leads',
        label: 'Incomplete Leads',
        group: 'Operations',
        keywords: ['abandoned', 'checkout', 'phone', 'callback', 'leads'],
        perm: 'leads.manage',
      },
      {
        id: 'customers',
        label: 'Customers',
        group: 'Operations',
        keywords: ['buyers', 'crm', 'repeat', 'clients'],
        perm: 'orders.view',
      },
      {
        id: 'finance',
        label: 'Profit & Expenses',
        group: 'Operations',
        keywords: ['profit', 'loss', 'expense', 'cogs', 'margin', 'ad spend', 'finance'],
        perm: 'finance.view',
      },
      {
        id: 'cod',
        label: 'COD & Settlements',
        group: 'Operations',
        keywords: ['cash', 'courier', 'settlement', 'collection', 'payout', 'cod'],
        perm: 'cod.manage',
      },
    ],
  },
  {
    group: 'Catalog & Store',
    items: [
      {
        id: 'cms',
        label: 'Landing Page Editor',
        group: 'Catalog & Store',
        keywords: ['cms', 'hero', 'copy', 'text', 'banners', 'homepage'],
        perm: 'cms.manage',
      },
      {
        id: 'packages',
        label: 'Product & Packages',
        group: 'Catalog & Store',
        keywords: ['jars', 'bundle', 'combo', 'sku', 'catalog'],
        perm: 'catalog.manage',
      },
      {
        id: 'store',
        label: 'Pricing, Stock & Delivery',
        group: 'Catalog & Store',
        keywords: ['price', 'stock', 'inventory', 'delivery', 'bkash', 'nagad', 'whatsapp'],
        ownerOnly: true,
      },
      {
        id: 'batches',
        label: 'Batches & Coupons',
        group: 'Catalog & Store',
        keywords: ['batch', 'lab', 'provenance', 'coupon', 'promo', 'discount'],
        ownerOnly: true,
      },
      {
        id: 'reviews',
        label: 'Reviews & Subscribers',
        group: 'Catalog & Store',
        keywords: ['review', 'rating', 'moderation', 'refill', 'newsletter', 'subscribers'],
        ownerOnly: true,
      },
    ],
  },
  {
    group: 'Automation',
    items: [
      {
        id: 'chatbot',
        label: 'AI Chatbot',
        group: 'Automation',
        keywords: ['surmi', 'bot', 'ai', 'knowledge', 'prompt', 'assistant'],
        ownerOnly: true,
      },
      {
        id: 'ecosystem',
        label: 'Integrations & Alerts',
        group: 'Automation',
        keywords: ['webhook', 'telegram', 'discord', 'whatsapp', 'courier api', 'diagnostics'],
        ownerOnly: true,
      },
      {
        id: 'marketing',
        label: 'Ads & Tracking',
        group: 'Automation',
        keywords: ['pixel', 'meta', 'facebook', 'tiktok', 'gtm', 'ga4', 'capi'],
        perm: 'marketing.manage',
      },
    ],
  },
  {
    group: 'System',
    items: [
      {
        id: 'staff',
        label: 'Staff & Roles',
        group: 'System',
        keywords: ['users', 'team', 'rbac', 'permissions', 'password', 'roles'],
        perm: 'staff.manage',
      },
      {
        id: 'activity',
        label: 'Activity Log',
        group: 'System',
        keywords: ['audit', 'history', 'events', 'logs', 'security'],
        perm: 'logs.view',
      },
    ],
  },
];

export function canAccessNavItem(
  item: Pick<AdminNavItemMeta, 'perm' | 'ownerOnly'>,
  perms: Permission[] | null
): boolean {
  const permOk = !item.perm || perms === null || perms.includes(item.perm);
  const ownerOk = !item.ownerOnly || perms === null || perms.includes('staff.manage');
  return permOk && ownerOk;
}

export function filterAdminNavGroups(perms: Permission[] | null): AdminNavGroupMeta[] {
  return ADMIN_NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((i) => canAccessNavItem(i, perms)),
  })).filter((g) => g.items.length > 0);
}

export function searchAdminNavItems(
  perms: Permission[] | null,
  query: string
): AdminNavItemMeta[] {
  const all = filterAdminNavGroups(perms).flatMap((g) => g.items);
  const q = query.trim().toLowerCase();
  if (!q) return all;
  return all.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.group.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      item.keywords.some((kw) => kw.includes(q))
  );
}

export function findNavMeta(tab: AdminTab): AdminNavItemMeta {
  for (const group of ADMIN_NAV_GROUPS) {
    for (const item of group.items) {
      if (item.id === tab) return item;
    }
  }
  return ADMIN_NAV_GROUPS[0].items[0];
}
