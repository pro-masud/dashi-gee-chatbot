'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Search, ShoppingBag, X } from 'lucide-react';
import type { Permission } from '../../lib/auth/permissions';
import type { OrderRecord } from '../../lib/storeTypes';
import { formatBdt } from '../../data/deshiGeeData';
import { searchAdminNavItems, type AdminTab } from '../../lib/admin/navigation';

interface AdminCommandPaletteProps {
  open: boolean;
  onClose: () => void;
  permissions: Permission[] | null;
  orders: OrderRecord[];
  onSelectTab: (tab: AdminTab) => void;
  onSelectOrder: (order: OrderRecord) => void;
}

export function AdminCommandPalette({
  open,
  onClose,
  permissions,
  orders,
  onSelectTab,
  onSelectOrder,
}: AdminCommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(id);
  }, [open]);

  const matchedNav = useMemo(
    () => searchAdminNavItems(permissions, query),
    [permissions, query]
  );

  const matchedOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return orders
      .filter(
        (o) =>
          o.orderNumber.toLowerCase().includes(q) ||
          o.customerName.toLowerCase().includes(q) ||
          o.phone.includes(q)
      )
      .slice(0, 5);
  }, [orders, query]);

  const totalItems = matchedNav.length + matchedOrders.length;

  useEffect(() => {
    if (activeIndex >= totalItems) setActiveIndex(0);
  }, [activeIndex, totalItems]);

  if (!open) return null;

  const activateIndex = (idx: number) => {
    if (idx < matchedNav.length) {
      const target = matchedNav[idx];
      if (target) {
        onSelectTab(target.id);
        onClose();
      }
      return;
    }
    const order = matchedOrders[idx - matchedNav.length];
    if (order) {
      onSelectOrder(order);
      onClose();
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick navigation"
        className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown' && totalItems > 0) {
                e.preventDefault();
                setActiveIndex((prev) => (prev + 1) % totalItems);
              } else if (e.key === 'ArrowUp' && totalItems > 0) {
                e.preventDefault();
                setActiveIndex((prev) => (prev - 1 + totalItems) % totalItems);
              } else if (e.key === 'Enter' && totalItems > 0) {
                e.preventDefault();
                activateIndex(activeIndex);
              }
            }}
            placeholder="Jump to section or search order #, customer, phone…"
            aria-label="Jump to section or search order"
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:outline-none focus-visible:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick search"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {matchedNav.length > 0 && (
            <div>
              <p className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">
                Admin Sections
              </p>
              <ul className="space-y-0.5">
                {matchedNav.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => activateIndex(idx)}
                        className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                          isActive
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="font-medium">{item.label}</span>
                        <span className="flex items-center gap-1.5 text-[11px] text-slate-400">
                          <span>{item.group}</span>
                          <ArrowRight className="h-3 w-3" />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {matchedOrders.length > 0 && (
            <div className="mt-2 border-t border-slate-100 pt-2">
              <p className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">
                Matching Orders
              </p>
              <ul className="space-y-0.5">
                {matchedOrders.map((order, orderIdx) => {
                  const idx = matchedNav.length + orderIdx;
                  const isActive = idx === activeIndex;
                  return (
                    <li key={order.orderNumber}>
                      <button
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => activateIndex(idx)}
                        className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                          isActive
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ShoppingBag className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="font-mono font-semibold">{order.orderNumber}</span>
                          <span className="truncate text-slate-500">
                            {order.customerName} · {order.phone}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono font-semibold tabular-nums text-slate-900">
                          {formatBdt(order.totalBdt)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {totalItems === 0 && (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No matching sections or loaded orders for &ldquo;{query}&rdquo;.
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-4 py-2 text-[11px] text-slate-500">
          <span>Use ↑↓ to navigate · Enter to open</span>
          <span className="font-mono">Esc to close</span>
        </div>
      </div>
    </div>
  );
}
