'use client';

import { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  MessageSquareHeart,
  Palette,
  Plus,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_ASSISTANT_ANIMATIONS,
  DEFAULT_ASSISTANT_BEHAVIOURS,
  DEFAULT_ASSISTANT_UI_CONFIG,
  DEFAULT_GREETING_MESSAGES_BN,
  DEFAULT_GREETING_MESSAGES_EN,
  DEFAULT_SUGGESTED_QUESTIONS,
  DEFAULT_SURMI_AVATAR_URL,
  resolveAssistantUiConfig,
  sanitizeAssistantBehaviours,
  type AssistantAnimationsConfig,
  type AssistantBehavioursConfig,
  type AssistantOnlineStatus,
  type AssistantSuggestedQuestionItem,
  type ChatWindowStyle,
  type WidgetPosition,
} from '../lib/chatbot/assistantConfig';
import type { ChatbotConfigDoc } from '../lib/chatbot/types';
import { SurmiAvatar, type SurmiAvatarState } from './chatbot/SurmiAvatar';

export interface AdminAssistantStudioTabProps {
  draftConfig: ChatbotConfigDoc;
  setDraftConfig: React.Dispatch<React.SetStateAction<ChatbotConfigDoc>>;
  saving: boolean;
  onSaveDraft: (e: React.FormEvent) => void;
  onPublish: () => void;
}

async function compressAvatarFileToDataUrl(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read avatar image.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image file.'));
    el.src = rawUrl;
  });

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');

  const minSide = Math.min(img.width || size, img.height || size);
  const sx = Math.max(0, Math.round(((img.width || size) - minSide) / 2));
  const sy = Math.max(0, Math.round(((img.height || size) - minSide) / 4));
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

  let dataUrl = canvas.toDataURL('image/webp', 0.85);
  if (!dataUrl.startsWith('data:image/webp') || dataUrl.length > 90_000) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  }
  if (dataUrl.length > 110_000) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.65);
  }
  return dataUrl;
}

const BEHAVIOUR_META: Array<{
  key: keyof AssistantBehavioursConfig;
  label: string;
  desc: string;
}> = [
  {
    key: 'welcome',
    label: 'Welcome Behaviour',
    desc: 'Greets first-time visitors warmly without repeating greetings mid-conversation.',
  },
  {
    key: 'helpful',
    label: 'Helpful Behaviour',
    desc: 'Provides clear, concise, easy-to-scan answers that solve customer questions directly.',
  },
  {
    key: 'curious',
    label: 'Curious Behaviour',
    desc: 'Asks 1 brief clarifying question when needed (e.g. daily family use vs gift/special occasion).',
  },
  {
    key: 'productExpert',
    label: 'Product Expert Behaviour',
    desc: 'Explains Pabna bilona craft, ingredients, danadar texture, storage, and available jar sizes.',
  },
  {
    key: 'salesAssistant',
    label: 'Sales Assistant Behaviour',
    desc: 'Recommends the right available jar size (500g or 1kg) and guides ordering gently without pressure.',
  },
  {
    key: 'customerSupport',
    label: 'Customer Support Behaviour',
    desc: 'Assists with delivery charges, Cash on Delivery, bKash/Nagad, tracking, returns, and support handover.',
  },
  {
    key: 'friendly',
    label: 'Friendly Communication Style',
    desc: 'Maintains a polite, respectful Bangladeshi tone ("আপনি") that feels warm and human-like.',
  },
];

const ANIMATION_TOGGLES: Array<{
  key: keyof Omit<AssistantAnimationsConfig, 'enabled' | 'intensity'>;
  label: string;
  desc: string;
}> = [
  { key: 'idle', label: 'Idle Floating & Breathing', desc: 'Gentle vertical float and soft breathing motion when collapsed.' },
  { key: 'greeting', label: 'Greeting Wave', desc: 'Subtle welcoming tilt when a new rotating speech bubble appears.' },
  { key: 'thinking', label: 'Thinking Pulse', desc: 'Soft halo pulse on the header avatar while Gemini prepares an answer.' },
  { key: 'speaking', label: 'Speaking Motion', desc: 'Lightweight pulse while the assistant streams or speaks a response.' },
  { key: 'notification', label: 'Notification Nudge', desc: 'Single calm nudge when a reply arrives while chat is minimized.' },
];

export function AdminAssistantStudioTab({
  draftConfig,
  setDraftConfig,
  saving,
  onSaveDraft,
  onPublish,
}: AdminAssistantStudioTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [avatarUploadError, setAvatarUploadError] = useState('');
  const [newGreetingBn, setNewGreetingBn] = useState('');
  const [newGreetingEn, setNewGreetingEn] = useState('');
  const [newQuestionBn, setNewQuestionBn] = useState('');
  const [newQuestionEn, setNewQuestionEn] = useState('');
  const [previewState, setPreviewState] = useState<SurmiAvatarState>('idle');

  const ui = resolveAssistantUiConfig(draftConfig);
  const behaviours = sanitizeAssistantBehaviours(draftConfig.behaviours);

  const patchConfig = (patch: Partial<ChatbotConfigDoc>) => {
    setDraftConfig((prev) => ({ ...prev, ...patch }));
  };

  const patchAnimations = (patch: Partial<AssistantAnimationsConfig>) => {
    patchConfig({
      animations: { ...ui.animations, ...patch },
    });
  };

  const patchBehaviours = (patch: Partial<AssistantBehavioursConfig>) => {
    patchConfig({
      behaviours: { ...behaviours, ...patch },
    });
  };

  const updateSuggestedQuestions = (next: AssistantSuggestedQuestionItem[]) => {
    const enabledItems = next.filter((item) => item.enabled);
    patchConfig({
      suggestedQuestions: next,
      quickQuestionsBn: enabledItems.map((i) => i.labelBn).filter(Boolean),
      quickQuestionsEn: enabledItems.map((i) => i.labelEn).filter(Boolean),
    });
  };

  const handleAvatarSelected = async (file?: File | null) => {
    if (!file) return;
    setAvatarUploadError('');
    try {
      const dataUrl = await compressAvatarFileToDataUrl(file);
      patchConfig({ avatarUrl: dataUrl });
    } catch (err) {
      setAvatarUploadError(err instanceof Error ? err.message : 'Could not process avatar image.');
    }
  };

  const handleAddGreeting = () => {
    const bnClean = newGreetingBn.trim().slice(0, 140);
    const enClean = newGreetingEn.trim().slice(0, 140);
    if (!bnClean && !enClean) return;
    patchConfig({
      greetingMessagesBn: [...ui.greetingMessagesBn, bnClean || enClean].slice(0, 12),
      greetingMessagesEn: [...ui.greetingMessagesEn, enClean || bnClean].slice(0, 12),
    });
    setNewGreetingBn('');
    setNewGreetingEn('');
  };

  const handleRemoveGreeting = (idx: number) => {
    const nextBn = ui.greetingMessagesBn.filter((_, i) => i !== idx);
    const nextEn = ui.greetingMessagesEn.filter((_, i) => i !== idx);
    if (nextBn.length === 0) return;
    patchConfig({
      greetingMessagesBn: nextBn,
      greetingMessagesEn: nextEn.length > 0 ? nextEn : nextBn,
    });
  };

  const handleAddSuggestedQuestion = () => {
    const bnClean = newQuestionBn.trim().slice(0, 120);
    const enClean = newQuestionEn.trim().slice(0, 120);
    if (!bnClean && !enClean) return;
    const next: AssistantSuggestedQuestionItem[] = [
      ...ui.suggestedQuestions,
      {
        id: `sq_${Date.now()}`,
        labelBn: bnClean || enClean,
        labelEn: enClean || bnClean,
        enabled: true,
      },
    ].slice(0, 10);
    updateSuggestedQuestions(next);
    setNewQuestionBn('');
    setNewQuestionEn('');
  };

  const handleMoveQuestion = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= ui.suggestedQuestions.length) return;
    const copy = [...ui.suggestedQuestions];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    updateSuggestedQuestions(copy);
  };

  return (
    <form onSubmit={onSaveDraft} className="space-y-6">
      {/* Live Preview Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#DFD4C0] bg-[#FAF7F2] p-4">
        <div className="flex items-center gap-3.5">
          <SurmiAvatar
            src={ui.avatarUrl}
            alt={draftConfig.botName || 'Surmi'}
            size={ui.desktopAvatarSize}
            onlineStatus={ui.onlineStatus}
            showOnlineIndicator={ui.showOnlineIndicator}
            state={previewState}
            animations={ui.animations}
            primaryColor={ui.primaryColor}
            accentColor={ui.accentColor}
          />
          <div>
            <p className="text-xs font-semibold text-[#1E1710]">
              Live Floating Assistant Preview · {draftConfig.botName || 'Surmi'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#635647]">
              Status: <strong>{ui.onlineStatus}</strong> · Position: <strong>{ui.widgetPosition}</strong> ·
              Style: <strong>{ui.chatWindowStyle}</strong> · Desktop {ui.desktopAvatarSize}px / Mobile{' '}
              {ui.mobileAvatarSize}px
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {(['idle', 'greeting', 'headtilt', 'peek', 'wink', 'listening', 'sparkle', 'cheer', 'celebrate', 'thinking', 'speaking', 'notify'] as SurmiAvatarState[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setPreviewState(st)}
                  className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium capitalize transition-colors ${
                    previewState === st
                      ? 'border-[#155B3B] bg-[#155B3B] text-[#FAF7F2]'
                      : 'border-[#DFD4C0] bg-white text-[#635647] hover:border-[#B47B2B] hover:text-[#1E1710]'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
            {ui.greetingEnabled && ui.greetingMessagesBn[0] && (
              <p className="mt-1.5 inline-block rounded-xl border border-[#E5DCCB] bg-white px-2.5 py-1 text-[11px] text-[#1E1710]">
                “{ui.greetingMessagesBn[0]}”
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={saving}
            className="min-h-[42px] rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-4 py-2 text-xs font-medium text-[#1E1710] hover:bg-[#F2ECE1] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Studio Draft'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onPublish}
            className="min-h-[42px] rounded-lg bg-[#155B3B] px-4 py-2 text-xs font-semibold text-[#FAF7F2] hover:opacity-95 disabled:opacity-50"
          >
            {saving ? 'Publishing...' : 'Publish Live'}
          </button>
        </div>
      </div>

      {/* A. GENERAL & LIVE STATUS */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#1E1710]">
          <Sliders className="h-4 w-4 text-[#155B3B]" />
          <h3>A. General &amp; Availability Settings</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">Assistant Name</label>
            <input
              type="text"
              value={draftConfig.botName}
              onChange={(e) => patchConfig({ botName: e.target.value })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Displayed in the chat header and assistant replies (default: Surmi / সুরমী).
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">Online Status</label>
            <select
              value={ui.onlineStatus}
              onChange={(e) =>
                patchConfig({ onlineStatus: e.target.value as AssistantOnlineStatus })
              }
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            >
              <option value="online">Online (Green Dot)</option>
              <option value="away">Away (Amber Dot)</option>
              <option value="offline">Offline (Muted Dot)</option>
            </select>
            <p className="mt-1 text-[11px] text-[#635647]">
              Controls the status indicator dot and honest availability text shown to shoppers.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">
              Status Subtitle (বাংলা)
            </label>
            <input
              type="text"
              value={ui.assistantDescriptionBn}
              onChange={(e) => patchConfig({ assistantDescriptionBn: e.target.value })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Short honest status under the assistant name in Bangla (e.g. আমি এখন অনলাইনে আছি).
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">
              Status Subtitle (English)
            </label>
            <input
              type="text"
              value={ui.assistantDescriptionEn}
              onChange={(e) => patchConfig({ assistantDescriptionEn: e.target.value })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Short honest status shown when the storefront is viewed in English.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">Default Language</label>
            <select
              value={ui.defaultLanguage}
              onChange={(e) =>
                patchConfig({ defaultLanguage: e.target.value === 'en' ? 'en' : 'bn' })
              }
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            >
              <option value="bn">Bangla (বাংলা)</option>
              <option value="en">English</option>
            </select>
            <p className="mt-1 text-[11px] text-[#635647]">
              Preferred language for greetings and initial prompts before customer input.
            </p>
          </div>
          <div className="flex flex-col justify-center gap-2.5 pt-2">
            <label className="flex items-start gap-2.5 text-xs text-[#1E1710]">
              <input
                type="checkbox"
                checked={draftConfig.enabled}
                onChange={(e) => patchConfig({ enabled: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-[#155B3B]"
              />
              <span>
                <strong>Enable Floating Chatbot</strong>
                <span className="block text-[11px] text-[#635647]">
                  Shows or hides the floating Surmi assistant across the storefront.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs text-[#1E1710]">
              <input
                type="checkbox"
                checked={ui.showOnlineIndicator}
                onChange={(e) => patchConfig({ showOnlineIndicator: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-[#155B3B]"
              />
              <span>
                <strong>Show Green Online Indicator</strong>
                <span className="block text-[11px] text-[#635647]">
                  Displays the live availability dot on Surmi&apos;s circular avatar.
                </span>
              </span>
            </label>
          </div>
        </div>
      </section>

      {/* B. APPEARANCE & AVATAR */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#1E1710]">
            <Palette className="h-4 w-4 text-[#B47B2B]" />
            <h3>B. Appearance, Avatar &amp; Theme</h3>
          </div>
          <button
            type="button"
            onClick={() =>
              patchConfig({
                avatarUrl: DEFAULT_SURMI_AVATAR_URL,
                primaryColor: DEFAULT_ASSISTANT_UI_CONFIG.primaryColor,
                backgroundColor: DEFAULT_ASSISTANT_UI_CONFIG.backgroundColor,
                accentColor: DEFAULT_ASSISTANT_UI_CONFIG.accentColor,
                desktopAvatarSize: DEFAULT_ASSISTANT_UI_CONFIG.desktopAvatarSize,
                mobileAvatarSize: DEFAULT_ASSISTANT_UI_CONFIG.mobileAvatarSize,
                widgetPosition: DEFAULT_ASSISTANT_UI_CONFIG.widgetPosition,
                chatWindowStyle: DEFAULT_ASSISTANT_UI_CONFIG.chatWindowStyle,
                showAssistantName: true,
              })
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[rgba(30,23,16,0.16)] px-2.5 py-1 text-[11px] font-medium text-[#635647] hover:bg-[#F2ECE1] hover:text-[#1E1710]"
          >
            <RotateCcw className="h-3 w-3" />
            Reset Theme Defaults
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-[#E5DCCB] bg-[#FAF7F2] p-3.5">
            <label className="block text-xs font-medium text-[#1E1710]">
              Assistant Avatar Image
            </label>
            <p className="mt-0.5 text-[11px] text-[#635647]">
              Upload a square PNG, JPG, or WebP portrait (auto-optimized to 256×256) or keep the custom Surmi portrait.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <SurmiAvatar
                src={ui.avatarUrl}
                alt="Avatar preview"
                size={52}
                onlineStatus={ui.onlineStatus}
                showOnlineIndicator={false}
                animations={{ ...ui.animations, enabled: false }}
                primaryColor={ui.primaryColor}
                accentColor={ui.accentColor}
              />
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  void handleAvatarSelected(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#B47B2B]/50 bg-white px-3 py-1.5 text-xs font-medium text-[#1E1710] hover:bg-[#FFF9EE]"
              >
                <Upload className="h-3.5 w-3.5 text-[#B47B2B]" />
                Upload Avatar
              </button>
              <button
                type="button"
                onClick={() => patchConfig({ avatarUrl: DEFAULT_SURMI_AVATAR_URL })}
                className="min-h-[38px] rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[#635647] hover:text-[#1E1710]"
              >
                Restore Surmi Portrait
              </button>
            </div>
            {avatarUploadError && (
              <p className="mt-2 text-[11px] font-medium text-red-700">{avatarUploadError}</p>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#1E1710]">Widget Position</label>
              <select
                value={ui.widgetPosition}
                onChange={(e) =>
                  patchConfig({ widgetPosition: e.target.value as WidgetPosition })
                }
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
              >
                <option value="bottom-right">Bottom Right (Recommended)</option>
                <option value="bottom-left">Bottom Left</option>
              </select>
              <p className="mt-1 text-[11px] text-[#635647]">
                Chooses which bottom corner holds the compact floating assistant and chat panel.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1E1710]">
                Chat Window Appearance
              </label>
              <select
                value={ui.chatWindowStyle}
                onChange={(e) =>
                  patchConfig({
                    chatWindowStyle: (e.target.value === 'crisp' ? 'crisp' : 'warm') as ChatWindowStyle,
                  })
                }
                className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
              >
                <option value="warm">Warm Artisanal Soft (Recommended)</option>
                <option value="crisp">Crisp Modern Compact</option>
              </select>
              <p className="mt-1 text-[11px] text-[#635647]">
                Controls the expanded chat panel corner radius, border tone, and elevation shadow.
              </p>
            </div>
            <label className="flex items-start gap-2.5 text-xs text-[#1E1710]">
              <input
                type="checkbox"
                checked={ui.showAssistantName}
                onChange={(e) => patchConfig({ showAssistantName: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-[#155B3B]"
              />
              <span>
                <strong>Show Assistant Name in Chat</strong>
                <span className="block text-[11px] text-[#635647]">
                  Shows Surmi&apos;s name in the chat header and above assistant replies.
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="flex items-center justify-between text-xs font-medium text-[#1E1710]">
              <span>Desktop Floating Avatar Size</span>
              <span className="font-mono text-[#155B3B]">{ui.desktopAvatarSize}px</span>
            </label>
            <input
              type="range"
              min={48}
              max={68}
              value={ui.desktopAvatarSize}
              onChange={(e) => patchConfig({ desktopAvatarSize: Number(e.target.value) })}
              className="mt-1.5 w-full accent-[#155B3B]"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Recommended 52–60px so Surmi stays noticeable without blocking storefront content.
            </p>
          </div>

          <div>
            <label className="flex items-center justify-between text-xs font-medium text-[#1E1710]">
              <span>Mobile Floating Avatar Size</span>
              <span className="font-mono text-[#155B3B]">{ui.mobileAvatarSize}px</span>
            </label>
            <input
              type="range"
              min={44}
              max={60}
              value={ui.mobileAvatarSize}
              onChange={(e) => patchConfig({ mobileAvatarSize: Number(e.target.value) })}
              className="mt-1.5 w-full accent-[#155B3B]"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Recommended 46–54px for comfortable thumb tapping above the mobile checkout bar.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 md:col-span-2">
            <div>
              <label className="block text-xs font-medium text-[#1E1710]">Primary Colour</label>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="color"
                  value={ui.primaryColor}
                  onChange={(e) => patchConfig({ primaryColor: e.target.value })}
                  className="h-9 w-11 cursor-pointer rounded border border-[rgba(30,23,16,0.18)]"
                />
                <input
                  type="text"
                  value={ui.primaryColor}
                  onChange={(e) => patchConfig({ primaryColor: e.target.value })}
                  className="w-full rounded-lg border border-[rgba(30,23,16,0.18)] px-2 py-1.5 font-mono text-xs"
                />
              </div>
              <p className="mt-1 text-[10.5px] text-[#635647]">Header &amp; customer bubbles (#155B3B).</p>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1E1710]">Background Colour</label>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="color"
                  value={ui.backgroundColor}
                  onChange={(e) => patchConfig({ backgroundColor: e.target.value })}
                  className="h-9 w-11 cursor-pointer rounded border border-[rgba(30,23,16,0.18)]"
                />
                <input
                  type="text"
                  value={ui.backgroundColor}
                  onChange={(e) => patchConfig({ backgroundColor: e.target.value })}
                  className="w-full rounded-lg border border-[rgba(30,23,16,0.18)] px-2 py-1.5 font-mono text-xs"
                />
              </div>
              <p className="mt-1 text-[10.5px] text-[#635647]">Warm cream chat canvas (#FAF7F2).</p>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1E1710]">Accent Colour</label>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="color"
                  value={ui.accentColor}
                  onChange={(e) => patchConfig({ accentColor: e.target.value })}
                  className="h-9 w-11 cursor-pointer rounded border border-[rgba(30,23,16,0.18)]"
                />
                <input
                  type="text"
                  value={ui.accentColor}
                  onChange={(e) => patchConfig({ accentColor: e.target.value })}
                  className="w-full rounded-lg border border-[rgba(30,23,16,0.18)] px-2 py-1.5 font-mono text-xs"
                />
              </div>
              <p className="mt-1 text-[10.5px] text-[#635647]">Send button &amp; avatar ring (#B47B2B).</p>
            </div>
          </div>
        </div>
      </section>

      {/* C. SMART GREETINGS */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#1E1710]">
            <MessageSquareHeart className="h-4 w-4 text-[#155B3B]" />
            <h3>C. Smart Rotating Greetings</h3>
          </div>
          <button
            type="button"
            onClick={() =>
              patchConfig({
                greetingMessagesBn: [...DEFAULT_GREETING_MESSAGES_BN],
                greetingMessagesEn: [...DEFAULT_GREETING_MESSAGES_EN],
              })
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[rgba(30,23,16,0.16)] px-2.5 py-1 text-[11px] font-medium text-[#635647] hover:bg-[#F2ECE1]"
          >
            <RotateCcw className="h-3 w-3" />
            Restore Default Greetings
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">
              Initial Welcome Message (বাংলা)
            </label>
            <textarea
              rows={2}
              value={draftConfig.welcomeMessageBn}
              onChange={(e) => patchConfig({ welcomeMessageBn: e.target.value })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              First message displayed inside the chat window when a Bangla customer opens Surmi.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">
              Initial Welcome Message (English)
            </label>
            <textarea
              rows={2}
              value={draftConfig.welcomeMessageEn}
              onChange={(e) => patchConfig({ welcomeMessageEn: e.target.value })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              First message displayed inside the chat window when an English customer opens Surmi.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="flex items-start gap-2.5 text-xs text-[#1E1710]">
            <input
              type="checkbox"
              checked={ui.greetingEnabled}
              onChange={(e) => patchConfig({ greetingEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#155B3B]"
            />
            <span>
              <strong>Enable Speech Bubble Greetings</strong>
              <span className="block text-[11px] text-[#635647]">
                Shows one compact welcoming message beside Surmi before chat opens.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-xs text-[#1E1710]">
            <input
              type="checkbox"
              checked={ui.greetingRotation}
              onChange={(e) => patchConfig({ greetingRotation: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#155B3B]"
            />
            <span>
              <strong>Rotate Greeting Messages</strong>
              <span className="block text-[11px] text-[#635647]">
                Cycles naturally through the messages below without repeating immediately.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-xs text-[#1E1710]">
            <input
              type="checkbox"
              checked={ui.greetingRememberDismissal}
              onChange={(e) => patchConfig({ greetingRememberDismissal: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#155B3B]"
            />
            <span>
              <strong>Remember Dismissal in Session</strong>
              <span className="block text-[11px] text-[#635647]">
                Keeps speech bubbles hidden for the rest of the visit once closed by the shopper.
              </span>
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">
              Initial Greeting Delay (seconds)
            </label>
            <input
              type="number"
              min={2}
              max={30}
              value={ui.greetingDelaySec}
              onChange={(e) => patchConfig({ greetingDelaySec: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Wait time after page load before showing the first greeting (default: 2s).
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1E1710]">
              Rotation Interval (seconds)
            </label>
            <input
              type="number"
              min={8}
              max={90}
              value={ui.greetingIntervalSec}
              onChange={(e) => patchConfig({ greetingIntervalSec: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[11px] text-[#635647]">
              Time between rotating messages while chat remains closed (default: 10s).
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-[#1E1710]">
            Rotating Greeting Messages ({ui.greetingMessagesBn.length})
          </p>
          <div className="space-y-2">
            {ui.greetingMessagesBn.map((msgBn, idx) => (
              <div
                key={`greet_${idx}`}
                className="grid grid-cols-1 gap-2 rounded-xl border border-[#E5DCCB] bg-[#FAF7F2]/60 p-2.5 sm:grid-cols-[1fr_1fr_auto]"
              >
                <input
                  type="text"
                  value={msgBn}
                  onChange={(e) => {
                    const next = [...ui.greetingMessagesBn];
                    next[idx] = e.target.value;
                    patchConfig({ greetingMessagesBn: next });
                  }}
                  placeholder="বাংলা শুভেচ্ছা বার্তা"
                  className="rounded-lg border border-[rgba(30,23,16,0.15)] bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={ui.greetingMessagesEn[idx] || ''}
                  onChange={(e) => {
                    const next = [...ui.greetingMessagesEn];
                    next[idx] = e.target.value;
                    patchConfig({ greetingMessagesEn: next });
                  }}
                  placeholder="English greeting message"
                  className="rounded-lg border border-[rgba(30,23,16,0.15)] bg-white px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={ui.greetingMessagesBn.length <= 1}
                  onClick={() => handleRemoveGreeting(idx)}
                  aria-label="Remove greeting"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-[1fr_1fr_auto]">
            <input
              type="text"
              value={newGreetingBn}
              onChange={(e) => setNewGreetingBn(e.target.value)}
              placeholder="নতুন বাংলা শুভেচ্ছা যোগ করুন..."
              className="rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={newGreetingEn}
              onChange={(e) => setNewGreetingEn(e.target.value)}
              placeholder="Add English greeting..."
              className="rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={handleAddGreeting}
              className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg bg-[#155B3B] px-3.5 py-2 text-xs font-medium text-white hover:opacity-95"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>
        </div>
      </section>

      {/* D. ANIMATION SETTINGS */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#1E1710]">
            <Sparkles className="h-4 w-4 text-[#B47B2B]" />
            <h3>D. Animation Controls</h3>
          </div>
          <button
            type="button"
            onClick={() => patchConfig({ animations: { ...DEFAULT_ASSISTANT_ANIMATIONS } })}
            className="text-[11px] font-medium text-[#635647] hover:text-[#1E1710]"
          >
            Reset Animations
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-2.5 rounded-xl border border-[#E5DCCB] bg-[#FAF7F2] p-3 text-xs text-[#1E1710]">
            <input
              type="checkbox"
              checked={ui.animations.enabled}
              onChange={(e) => patchAnimations({ enabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#155B3B]"
            />
            <span>
              <strong>Master Animations Switch</strong>
              <span className="block text-[11px] text-[#635647]">
                Enables lightweight CSS motion (automatically paused for prefers-reduced-motion users).
              </span>
            </span>
          </label>
          <div className="rounded-xl border border-[#E5DCCB] bg-[#FAF7F2] p-3">
            <label className="block text-xs font-medium text-[#1E1710]">Animation Intensity</label>
            <select
              value={ui.animations.intensity}
              onChange={(e) =>
                patchAnimations({
                  intensity: e.target.value === 'normal' ? 'normal' : 'subtle',
                })
              }
              className="mt-1 w-full rounded-lg border border-[rgba(30,23,16,0.16)] bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="subtle">Subtle &amp; Calm (Recommended)</option>
              <option value="normal">Normal Expressive</option>
            </select>
            <p className="mt-1 text-[10.5px] text-[#635647]">
              Adjusts floating amplitude without distracting shoppers.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ANIMATION_TOGGLES.map((item) => (
            <label
              key={item.key}
              className={`flex items-start gap-2.5 rounded-xl border border-[rgba(30,23,16,0.1)] p-3 text-xs ${
                ui.animations.enabled ? 'bg-white text-[#1E1710]' : 'bg-[#FAF7F2] opacity-55'
              }`}
            >
              <input
                type="checkbox"
                disabled={!ui.animations.enabled}
                checked={ui.animations[item.key]}
                onChange={(e) => patchAnimations({ [item.key]: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-[#155B3B]"
              />
              <span>
                <strong>{item.label}</strong>
                <span className="block text-[11px] text-[#635647]">{item.desc}</span>
              </span>
            </label>
          ))}
        </div>
      </section>

      {/* E. SUGGESTED QUESTIONS */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1E1710]">E. Smart Suggested Questions</h3>
            <p className="text-[11px] text-[#635647]">
              Shown compactly when a customer opens a fresh chat. Reorder, toggle, edit, or add questions.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[#1E1710]">
              <input
                type="checkbox"
                checked={ui.suggestedQuestionsEnabled}
                onChange={(e) => patchConfig({ suggestedQuestionsEnabled: e.target.checked })}
                className="h-4 w-4 accent-[#155B3B]"
              />
              Show Suggestions
            </label>
            <button
              type="button"
              onClick={() =>
                updateSuggestedQuestions(DEFAULT_SUGGESTED_QUESTIONS.map((q) => ({ ...q })))
              }
              className="rounded-lg border border-[rgba(30,23,16,0.16)] px-2.5 py-1 text-[11px] text-[#635647] hover:bg-[#F2ECE1]"
            >
              Restore Defaults
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {ui.suggestedQuestions.map((item, idx) => (
            <div
              key={item.id}
              className="grid grid-cols-1 items-center gap-2 rounded-xl border border-[#E5DCCB] bg-[#FAF7F2]/60 p-2.5 md:grid-cols-[auto_1fr_1fr_auto]"
            >
              <input
                type="checkbox"
                checked={item.enabled}
                aria-label={`Toggle ${item.labelEn}`}
                onChange={(e) => {
                  const next = ui.suggestedQuestions.map((q, i) =>
                    i === idx ? { ...q, enabled: e.target.checked } : q
                  );
                  updateSuggestedQuestions(next);
                }}
                className="h-4 w-4 accent-[#155B3B]"
              />
              <input
                type="text"
                value={item.labelBn}
                onChange={(e) => {
                  const next = ui.suggestedQuestions.map((q, i) =>
                    i === idx ? { ...q, labelBn: e.target.value } : q
                  );
                  updateSuggestedQuestions(next);
                }}
                placeholder="বাংলা প্রশ্ন"
                className="rounded-lg border border-[rgba(30,23,16,0.15)] bg-white px-2.5 py-1.5 text-xs"
              />
              <input
                type="text"
                value={item.labelEn}
                onChange={(e) => {
                  const next = ui.suggestedQuestions.map((q, i) =>
                    i === idx ? { ...q, labelEn: e.target.value } : q
                  );
                  updateSuggestedQuestions(next);
                }}
                placeholder="English question"
                className="rounded-lg border border-[rgba(30,23,16,0.15)] bg-white px-2.5 py-1.5 text-xs"
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => handleMoveQuestion(idx, -1)}
                  aria-label="Move question up"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[rgba(30,23,16,0.14)] bg-white text-[#635647] hover:text-[#1E1710] disabled:opacity-35"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === ui.suggestedQuestions.length - 1}
                  onClick={() => handleMoveQuestion(idx, 1)}
                  aria-label="Move question down"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[rgba(30,23,16,0.14)] bg-white text-[#635647] hover:text-[#1E1710] disabled:opacity-35"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={ui.suggestedQuestions.length <= 1}
                  onClick={() =>
                    updateSuggestedQuestions(ui.suggestedQuestions.filter((_, i) => i !== idx))
                  }
                  aria-label="Delete suggested question"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 disabled:opacity-35"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-[1fr_1fr_auto]">
          <input
            type="text"
            value={newQuestionBn}
            onChange={(e) => setNewQuestionBn(e.target.value)}
            placeholder="নতুন বাংলা সাজেশন প্রশ্ন..."
            className="rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={newQuestionEn}
            onChange={(e) => setNewQuestionEn(e.target.value)}
            placeholder="New English suggested question..."
            className="rounded-lg border border-[rgba(30,23,16,0.18)] bg-white px-3 py-2 text-xs"
          />
          <button
            type="button"
            onClick={handleAddSuggestedQuestion}
            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg bg-[#155B3B] px-3.5 py-2 text-xs font-medium text-white hover:opacity-95"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Question
          </button>
        </div>
      </section>

      {/* F. INTELLIGENT AI BEHAVIOURS */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1E1710]">
              F. Intelligent AI Behaviour Modes
            </h3>
            <p className="text-[11px] text-[#635647]">
              Controls how Surmi adapts her tone and guidance across different customer intents while always enforcing verified Desi Ghee rules.
            </p>
          </div>
          <button
            type="button"
            onClick={() => patchConfig({ behaviours: { ...DEFAULT_ASSISTANT_BEHAVIOURS } })}
            className="text-[11px] font-medium text-[#635647] hover:text-[#1E1710]"
          >
            Enable All Modes
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {BEHAVIOUR_META.map((item) => (
            <label
              key={item.key}
              className="flex items-start gap-2.5 rounded-xl border border-[rgba(30,23,16,0.1)] bg-white p-3 text-xs text-[#1E1710]"
            >
              <input
                type="checkbox"
                checked={behaviours[item.key]}
                onChange={(e) => patchBehaviours({ [item.key]: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-[#155B3B]"
              />
              <span>
                <strong>{item.label}</strong>
                <span className="block text-[11px] text-[#635647]">{item.desc}</span>
              </span>
            </label>
          ))}
        </div>
      </section>

      {/* G. NOTIFICATIONS */}
      <section className="rounded-2xl border border-[rgba(30,23,16,0.12)] bg-[#FFFDF9] p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#1E1710]">
          <Bell className="h-4 w-4 text-[#B47B2B]" />
          <h3>G. Notification Preferences</h3>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex items-start gap-2.5 rounded-xl border border-[rgba(30,23,16,0.1)] bg-white p-3 text-xs text-[#1E1710]">
            <input
              type="checkbox"
              checked={ui.notificationSoundEnabled}
              onChange={(e) => patchConfig({ notificationSoundEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#155B3B]"
            />
            <span>
              <strong>Soft Reply Chime Sound</strong>
              <span className="block text-[11px] text-[#635647]">
                Plays a gentle soft tone when Surmi finishes a reply (off by default to keep browsing quiet).
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-[rgba(30,23,16,0.1)] bg-white p-3 text-xs text-[#1E1710]">
            <input
              type="checkbox"
              checked={ui.notificationBadgeEnabled}
              onChange={(e) => patchConfig({ notificationBadgeEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#155B3B]"
            />
            <span>
              <strong>Minimized Unread Indicator</strong>
              <span className="block text-[11px] text-[#635647]">
                Shows a small subtle gold dot on the floating avatar if a reply arrives while chat is minimized.
              </span>
            </span>
          </label>
        </div>
      </section>
    </form>
  );
}
