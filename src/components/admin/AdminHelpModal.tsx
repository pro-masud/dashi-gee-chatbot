'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Eye,
  Info,
  Wrench,
  X,
} from 'lucide-react';
import {
  ADMIN_HELP_CONTENT,
  type AdminHelpEntry,
  type AdminHelpSectionKey,
} from '../../data/adminHelpContent';

type HelpTab = 'how' | 'impact' | 'test';

interface AdminHelpModalProps {
  entry: AdminHelpEntry;
  onClose: () => void;
}

export function AdminHelpModal({ entry, onClose }: AdminHelpModalProps) {
  const [activeTab, setActiveTab] = useState<HelpTab>('how');

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const tabs: Array<{ id: HelpTab; label: string; icon: typeof BookOpen }> = [
    { id: 'how', label: 'How to Use', icon: BookOpen },
    { id: 'impact', label: 'Frontend Impact', icon: Eye },
    { id: 'test', label: 'Test & Troubleshoot', icon: Wrench },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-help-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-emerald-700">
              Admin Guide &amp; Documentation
            </p>
            <h3
              id="admin-help-modal-title"
              className="font-display mt-0.5 text-lg font-semibold leading-snug text-slate-900"
            >
              {entry.title}
            </h3>
            <p className="mt-0.5 text-xs text-slate-600">{entry.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close help guide"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-900 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Tab Navigation */}
        <div className="flex flex-wrap gap-1.5 border-b border-slate-200 bg-white px-5 py-3 sm:px-6">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
                activeTab === id
                  ? 'bg-emerald-600 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-5 py-5 text-xs leading-relaxed sm:px-6">
          {activeTab === 'how' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="font-semibold text-slate-900">What this section does</p>
                <p className="mt-1 text-slate-600">{entry.howToUse.whatItDoes}</p>
              </div>

              <div>
                <p className="font-semibold text-slate-900">When to use it</p>
                <p className="mt-1 text-slate-600">{entry.howToUse.whenToUse}</p>
              </div>

              <div>
                <p className="font-semibold text-slate-900">Step-by-step instructions</p>
                <ol className="mt-2 space-y-2">
                  {entry.howToUse.steps.map((step, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2"
                    >
                      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-100 font-mono text-[11px] font-semibold text-emerald-700">
                        {idx + 1}
                      </span>
                      <span className="text-slate-900">{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              {entry.howToUse.notes && entry.howToUse.notes.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-amber-950">
                  <p className="font-semibold">Important Notes</p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-amber-900">
                    {entry.howToUse.notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {activeTab === 'impact' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="font-semibold text-slate-900">Customer-Facing Effect</p>
                <p className="mt-1 text-slate-600">{entry.frontendImpact.summary}</p>
              </div>

              <div>
                <p className="font-semibold text-slate-900">Affected Storefront &amp; Channel Areas</p>
                <ul className="mt-2 space-y-2">
                  {entry.frontendImpact.affectedAreas.map((area, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900"
                    >
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                      <span>{area}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-100/80 p-3.5">
                <p className="font-semibold text-slate-900">When changes take effect</p>
                <p className="mt-0.5 text-slate-600">{entry.frontendImpact.liveTiming}</p>
              </div>
            </div>
          )}

          {activeTab === 'test' && (
            <div className="space-y-4">
              <div>
                <p className="font-semibold text-slate-900">How to verify it works</p>
                <ul className="mt-2 space-y-2">
                  {entry.testAndTroubleshoot.howToVerify.map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900"
                    >
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <p className="font-semibold text-slate-900">Common Issues &amp; Quick Fixes</p>
                <div className="mt-2 space-y-2.5">
                  {entry.testAndTroubleshoot.commonIssues.map((issue, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-slate-200 bg-white p-3.5"
                    >
                      <p className="flex items-start gap-1.5 font-semibold text-slate-900">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span>{issue.symptom}</span>
                      </p>
                      <p className="mt-1 pl-5 text-slate-600">{issue.fix}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3 text-[11px] text-slate-600 sm:px-6">
          <span>Press Esc or click outside to close</span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[34px] rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}

interface HelpInfoButtonProps {
  section: AdminHelpSectionKey;
  label?: string;
  className?: string;
}

export function HelpInfoButton({ section, label, className = '' }: HelpInfoButtonProps) {
  const [open, setOpen] = useState(false);
  const entry = ADMIN_HELP_CONTENT[section];

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={`Guide: ${entry.title}`}
        aria-label={label || `Open help guide for ${entry.title}`}
        className={`no-print inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-emerald-700 transition-colors hover:border-emerald-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 ${className}`}
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      {open && <AdminHelpModal entry={entry} onClose={() => setOpen(false)} />}
    </>
  );
}
