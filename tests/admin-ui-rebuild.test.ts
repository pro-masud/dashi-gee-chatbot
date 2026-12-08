import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_NAV_GROUPS,
  filterAdminNavGroups,
  findNavMeta,
  searchAdminNavItems,
} from '../src/lib/admin/navigation';
import { PERMISSIONS } from '../src/lib/auth/permissions';

const ROOT = process.cwd();

describe('Admin UI/UX Rebuild — Navigation, RBAC, Lazy Chunks & Fast Auth Pass-Through', () => {
  it('exposes all 16 admin sections across 4 operational groups', () => {
    assert.deepEqual(
      ADMIN_NAV_GROUPS.map((g) => g.group),
      ['Operations', 'Catalog & Store', 'Automation', 'System']
    );
    const allItems = ADMIN_NAV_GROUPS.flatMap((g) => g.items);
    assert.equal(allItems.length, 16);
    assert.equal(new Set(allItems.map((i) => i.id)).size, 16);
  });

  it('filters navigation strictly by RBAC permissions while granting owners all 16 sections', () => {
    const ownerGroups = filterAdminNavGroups([...PERMISSIONS]);
    assert.equal(ownerGroups.flatMap((g) => g.items).length, 16);

    const nullPermsGroups = filterAdminNavGroups(null);
    assert.equal(nullPermsGroups.flatMap((g) => g.items).length, 16);

    const orderClerkItems = filterAdminNavGroups(['orders.view']).flatMap((g) => g.items);
    assert.deepEqual(
      orderClerkItems.map((i) => i.id),
      ['overview', 'orders', 'customers']
    );
  });

  it('supports instant quick search across labels, groups, and domain keywords', () => {
    const surmiHits = searchAdminNavItems([...PERMISSIONS], 'surmi');
    assert.equal(surmiHits[0]?.id, 'chatbot');

    const bkashHits = searchAdminNavItems([...PERMISSIONS], 'bkash');
    assert.equal(bkashHits[0]?.id, 'store');

    const pixelHits = searchAdminNavItems([...PERMISSIONS], 'pixel');
    assert.equal(pixelHits[0]?.id, 'marketing');

    // Restricted staff cannot discover owner-only tabs via quick search
    const restrictedHits = searchAdminNavItems(['orders.view'], 'surmi');
    assert.equal(restrictedHits.length, 0);

    assert.equal(findNavMeta('cod').group, 'Operations');
    assert.equal(findNavMeta('cod').label, 'COD & Settlements');
  });

  it('code-splits heavy admin sub-panels with next/dynamic and passes verified auth from AdminAuthGate', () => {
    const dashSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/AdminDashboardView.tsx'),
      'utf8'
    );
    const gateSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/admin/AdminAuthGate.tsx'),
      'utf8'
    );
    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/components/admin/ui.tsx'), 'utf8');

    // Dynamic imports for heavy sub-panels
    const expectedLazy = [
      'OverviewAnalytics',
      'CustomersPanel',
      'LeadsPanel',
      'ProfitExpensesPanel',
      'CodSettlementPanel',
      'CmsPanel',
      'PackagesPanel',
      'MarketingPanel',
      'StaffRolesPanel',
      'ActivityLogPanel',
      'AdminChatbotPanel',
      'AdminEcosystemPanel',
      'ManualOrderModal',
    ];
    for (const panel of expectedLazy) {
      assert.match(
        dashSrc,
        new RegExp(`const ${panel} = dynamic\\(`),
        `${panel} should be lazy-loaded via next/dynamic`
      );
    }

    // Single-auth pass-through from AdminAuthGate to LazyAdminDashboardView
    assert.match(gateSrc, /initialUser=\{verifiedUser\}/);
    assert.match(gateSrc, /initialPermissions=\{verifiedPermissions\}/);
    assert.match(gateSrc, /WorkspaceShellSkeleton/);
    assert.match(dashSrc, /initialUser\?: AdminSessionUser \| null/);
    assert.match(dashSrc, /initialPermissions\?: Permission\[\] \| null/);

    // On-demand lazy tab data loaders
    assert.match(dashSrc, /loadBatchesAndCoupons/);
    assert.match(dashSrc, /loadReviewsAndSubscribers/);

    // Crisp Light Enterprise + Emerald theme hygiene: zero legacy warm-brown tokens in core chrome
    const legacyWarmRe = /#(?:FAF7F2|F6F2EA|F4EFE6|F2ECE1|FFFDF9|1E1710|1A120B|B47B2B|8A5A17)/;
    assert.equal(legacyWarmRe.test(dashSrc), false, 'AdminDashboardView must use new palette');
    assert.equal(legacyWarmRe.test(gateSrc), false, 'AdminAuthGate must use new palette');
    assert.equal(legacyWarmRe.test(uiSrc), false, 'admin/ui.tsx must use new palette');
  });
});
