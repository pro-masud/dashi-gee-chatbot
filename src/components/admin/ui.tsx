'use client';

import type { ComponentType, ReactNode } from 'react';

/**
 * Shared presentational primitives for the Crisp Light Enterprise admin console.
 * Pure UI only — no data fetching or business logic lives here.
 */

export type Tone = 'neutral' | 'amber' | 'green' | 'blue' | 'red' | 'violet';

const TONE_BADGE_CLASSES: Record<Tone, string> = {
  neutral: 'border-slate-200 bg-slate-100/80 text-slate-700',
  amber: 'border-amber-200 bg-amber-50 text-amber-800',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  blue: 'border-sky-200 bg-sky-50 text-sky-800',
  red: 'border-red-200 bg-red-50 text-red-700',
  violet: 'border-violet-200 bg-violet-50 text-violet-800',
};

const TONE_ICON_CLASSES: Record<Tone, string> = {
  neutral: 'border-slate-200 bg-slate-50 text-slate-600',
  amber: 'border-amber-200 bg-amber-50 text-amber-700',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  blue: 'border-sky-200 bg-sky-50 text-sky-700',
  red: 'border-red-200 bg-red-50 text-red-700',
  violet: 'border-violet-200 bg-violet-50 text-violet-700',
};

const STATUS_TONE: Record<string, Tone> = {
  pending: 'amber',
  confirmed: 'blue',
  processing: 'violet',
  shipped: 'violet',
  delivered: 'green',
  cancelled: 'red',
  packaging: 'violet',
  ready_to_ship: 'blue',
  sent_to_courier: 'violet',
  out_for_delivery: 'violet',
  delivery_failed: 'red',
  returned: 'red',
  awaiting: 'amber',
  collected: 'green',
  partial: 'amber',
  settled: 'green',
  disputed: 'red',
  cod_due: 'amber',
  pending_verification: 'amber',
  verified: 'green',
  failed: 'red',
  manual_review: 'red',
  not_configured: 'neutral',
};

export function StatusBadge({
  status,
  label,
  tone,
}: {
  status: string;
  label?: string;
  tone?: Tone;
}) {
  const resolved = tone || STATUS_TONE[status] || 'neutral';
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize leading-tight ${TONE_BADGE_CLASSES[resolved]}`}
    >
      {label || status.replace(/_/g, ' ')}
    </span>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="no-print flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h2 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">
          {title}
        </h2>
        {description && <p className="mt-0.5 text-xs text-slate-500 sm:text-sm">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  description,
  action,
  children,
  className = '',
  bodyClassName = '',
}: {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section
      className={`rounded-xl border border-slate-200 bg-white ${className}`}
    >
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            {title && <h3 className="text-sm font-semibold text-slate-900">{title}</h3>}
            {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </header>
      )}
      <div className={bodyClassName || 'p-4 sm:p-5'}>{children}</div>
    </section>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'neutral',
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon: ComponentType<{ className?: string }>;
  tone?: Tone;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5 transition-colors hover:border-slate-300">
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-xs font-medium text-slate-500">{label}</p>
        <span
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${TONE_ICON_CLASSES[tone]}`}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
      </div>
      <p className="font-mono mt-2 text-2xl font-semibold tracking-tight tabular-nums text-slate-900">
        {value}
      </p>
      {hint && <p className="mt-1 truncate text-[11px] text-slate-500">{hint}</p>}
    </div>
  );
}

export function FilterChip({
  active,
  onClick,
  children,
  count,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1 text-xs font-medium transition-colors ${
        active
          ? 'border-emerald-600 bg-emerald-600 text-white'
          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'
      }`}
    >
      <span>{children}</span>
      {typeof count === 'number' && (
        <span
          className={`font-mono text-[11px] tabular-nums ${
            active ? 'text-emerald-100' : 'text-slate-400'
          }`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

const INPUT_CLASS =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15';

export function FieldLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <span className="block text-xs font-medium text-slate-700">
      {label}
      {hint && <span className="ml-1 font-normal text-slate-400">{hint}</span>}
    </span>
  );
}

export function TextField({
  label,
  hint,
  value,
  onChange,
  type = 'text',
  placeholder,
  mono,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (next: string) => void;
  type?: 'text' | 'email' | 'url';
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <label className="block">
      <FieldLabel label={label} hint={hint} />
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT_CLASS} ${mono ? 'font-mono' : ''}`}
      />
    </label>
  );
}

export function NumberField({
  label,
  hint,
  value,
  onChange,
  min = 0,
  max,
  prefix,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  prefix?: string;
}) {
  return (
    <label className="block">
      <FieldLabel label={label} hint={hint} />
      <div className="relative">
        {prefix && (
          <span className="pointer-events-none absolute left-3 top-1/2 mt-0.5 -translate-y-1/2 font-mono text-sm text-slate-400">
            {prefix}
          </span>
        )}
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className={`${INPUT_CLASS} font-mono tabular-nums ${prefix ? 'pl-7' : ''}`}
        />
      </div>
    </label>
  );
}

export function ToggleField({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3 transition-colors hover:bg-slate-50">
      <span className="min-w-0">
        <span className="block text-xs font-medium text-slate-900">{label}</span>
        {description && (
          <span className="mt-0.5 block text-[11px] text-slate-500">{description}</span>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600"
      />
    </label>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/40 px-4 py-9 text-center">
      <p className="text-sm font-medium text-slate-800">{title}</p>
      {description && <p className="mt-1 text-xs text-slate-500">{description}</p>}
      {action && <div className="mt-3 flex justify-center">{action}</div>}
    </div>
  );
}

export function PanelSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading section">
      <div className="flex items-center justify-between">
        <div className="space-y-1.5">
          <div className="h-6 w-44 rounded-md bg-slate-200/80" />
          <div className="h-3.5 w-72 rounded-md bg-slate-100" />
        </div>
        <div className="h-9 w-28 rounded-lg bg-slate-200/70" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="h-[92px] rounded-xl border border-slate-200 bg-white p-4"
          >
            <div className="h-3 w-20 rounded bg-slate-100" />
            <div className="mt-3 h-6 w-24 rounded bg-slate-200/80" />
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-4 py-3">
          <div className="h-4 w-36 rounded bg-slate-200/70" />
        </div>
        <div className="divide-y divide-slate-100 px-4">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="flex h-11 items-center justify-between gap-4">
              <div className="h-3.5 w-48 rounded bg-slate-100" />
              <div className="h-3.5 w-24 rounded bg-slate-100" />
              <div className="h-3.5 w-16 rounded bg-slate-200/70" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function WorkspaceShellSkeleton() {
  return (
    <div className="flex min-h-dvh bg-slate-50 text-slate-900" aria-busy="true" aria-label="Loading workspace">
      <aside className="hidden w-[248px] shrink-0 border-r border-slate-200 bg-white p-4 lg:block">
        <div className="flex items-center gap-2.5 pb-4">
          <div className="h-8 w-8 rounded-lg bg-emerald-600/20" />
          <div className="space-y-1.5">
            <div className="h-3.5 w-24 rounded bg-slate-200" />
            <div className="h-2.5 w-16 rounded bg-slate-100" />
          </div>
        </div>
        <div className="mt-3 space-y-2">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-8 w-full rounded-lg bg-slate-100" />
          ))}
        </div>
      </aside>
      <div className="flex-1">
        <div className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-6">
          <div className="h-4 w-40 rounded bg-slate-200/80" />
          <div className="flex gap-2">
            <div className="h-8 w-24 rounded-lg bg-slate-100" />
            <div className="h-8 w-24 rounded-lg bg-emerald-600/20" />
          </div>
        </div>
        <div className="mx-auto max-w-[1440px] p-6">
          <PanelSkeleton rows={6} />
        </div>
      </div>
    </div>
  );
}
