'use client';

import { Dispatch, SetStateAction, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { Loader2, X } from 'lucide-react';
import {
  isEditableFormTarget,
  pickNextGreetingIndex,
  resolveAssistantUiConfig,
} from '../../lib/chatbot/assistantConfig';
import type { ChatbotConfigDoc } from '../../lib/chatbot/types';
import type { Lang } from '../../data/deshiGeeData';
import { SurmiAvatar, type SurmiAvatarState } from './SurmiAvatar';

const WIDGET_STATE_KEY = 'deshi_gee_chat_widget_state_v1';
const GREETING_DISMISSED_KEY = 'deshi_gee_chat_greeting_dismissed_v1';
const GREETING_INTERACTED_KEY = 'deshi_gee_chat_interacted_v1';

const PANEL_EXIT_MS = 260;
const BUBBLE_EXIT_MS = 240;

function prefersReducedMotionNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const ChatPanel = dynamic(
  () => import('./ChatPanel').then((mod) => mod.ChatPanel),
  {
    ssr: false,
    loading: () => (
      <div className="no-print fixed inset-0 z-[55] flex h-dvh flex-col items-center justify-center bg-[#FAF7F2] text-[#1E1710] shadow-2xl sm:inset-auto sm:right-6 sm:bottom-6 sm:h-[540px] sm:max-h-[82dvh] sm:w-[375px] sm:rounded-2xl sm:border sm:border-[#E7DFD2]">
        <Loader2 className="h-6 w-6 animate-spin text-[#155B3B]" />
        <p className="mt-2 text-xs text-[#635647]">সুরমী প্রস্তুত হচ্ছে...</p>
      </div>
    ),
  }
);

export interface ChatWidgetProps {
  chatbotConfig: ChatbotConfigDoc;
  lang: Lang;
  setLang: Dispatch<SetStateAction<Lang>>;
  drawerOpen: boolean;
  onNavigateTrack: (orderNumber: string) => void;
}

export function ChatWidget({
  chatbotConfig,
  lang,
  setLang,
  drawerOpen,
  onNavigateTrack,
}: ChatWidgetProps) {
  const pathname = usePathname() || '/';
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [closing, setClosing] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [greetingVisible, setGreetingVisible] = useState(false);
  const [greetingExiting, setGreetingExiting] = useState(false);
  const [greetingIndex, setGreetingIndex] = useState(0);
  const [greetingDismissed, setGreetingDismissed] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [isTypingOnPage, setIsTypingOnPage] = useState(false);
  const [avatarAnimState, setAvatarAnimState] = useState<SurmiAvatarState>('idle');
  const [hasUnreadBadge, setHasUnreadBadge] = useState(false);

  const launcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const animResetTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const bubbleExitTimerRef = useRef<number | null>(null);
  const typingCooldownRef = useRef<number | null>(null);

  const bn = lang === 'bn';
  const isAdminRoute = pathname.startsWith('/admin');
  const ui = useMemo(() => resolveAssistantUiConfig(chatbotConfig), [chatbotConfig]);

  const greetingMessages = bn ? ui.greetingMessagesBn : ui.greetingMessagesEn;
  const activeGreetingText =
    greetingMessages[greetingIndex % Math.max(1, greetingMessages.length)] || '';

  // Detect viewport size for compact responsive avatar dimensions
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobileViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Pause proactive speech bubbles whenever the shopper is typing inside page forms (e.g. checkout form)
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const markTypingActive = () => {
      if (typingCooldownRef.current !== null) {
        window.clearTimeout(typingCooldownRef.current);
        typingCooldownRef.current = null;
      }
      setIsTypingOnPage(true);
    };

    const scheduleTypingClear = (delayMs: number) => {
      if (typingCooldownRef.current !== null) {
        window.clearTimeout(typingCooldownRef.current);
      }
      typingCooldownRef.current = window.setTimeout(() => {
        const activeEl = document.activeElement;
        if (!isEditableFormTarget(activeEl)) {
          setIsTypingOnPage(false);
        }
        typingCooldownRef.current = null;
      }, delayMs);
    };

    const onFocusIn = (e: FocusEvent) => {
      if (isEditableFormTarget(e.target)) {
        markTypingActive();
      }
    };

    const onInput = (e: Event) => {
      if (isEditableFormTarget(e.target)) {
        markTypingActive();
        scheduleTypingClear(4500);
      }
    };

    const onFocusOut = () => {
      scheduleTypingClear(3500);
    };

    document.addEventListener('focusin', onFocusIn, { passive: true });
    document.addEventListener('input', onInput, { passive: true });
    document.addEventListener('focusout', onFocusOut, { passive: true });

    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('input', onInput);
      document.removeEventListener('focusout', onFocusOut);
      if (typingCooldownRef.current !== null) {
        window.clearTimeout(typingCooldownRef.current);
        typingCooldownRef.current = null;
      }
    };
  }, []);

  // Restore previous session state across navigation (never auto-opens on first visit)
  useEffect(() => {
    try {
      const dismissed = sessionStorage.getItem(GREETING_DISMISSED_KEY) === '1';
      if (dismissed && ui.greetingRememberDismissal) {
        setGreetingDismissed(true);
      }
      if (sessionStorage.getItem(GREETING_INTERACTED_KEY) === '1') {
        setHasInteracted(true);
      }
      const savedState = sessionStorage.getItem(WIDGET_STATE_KEY);
      if (savedState === 'open') {
        setHasOpened(true);
        setOpen(true);
        setMinimized(false);
      } else if (savedState === 'minimized') {
        setHasOpened(true);
        setOpen(false);
        setMinimized(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [ui.greetingRememberDismissal]);

  // Persist open/minimized/closed state within session across route navigation
  useEffect(() => {
    if (!hasOpened) return;
    try {
      const stateVal = open && !minimized ? 'open' : minimized ? 'minimized' : 'closed';
      sessionStorage.setItem(WIDGET_STATE_KEY, stateVal);
    } catch {
      // ignore storage errors
    }
  }, [open, minimized, hasOpened]);

  // Listen for global open-chat triggers (e.g. header/CTA buttons) & preload ChatPanel quietly
  useEffect(() => {
    const onOpenEvent = () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setClosing(false);
      setHasOpened(true);
      setOpen(true);
      setMinimized(false);
      setGreetingVisible(false);
      setGreetingExiting(false);
      setHasInteracted(true);
      setHasUnreadBadge(false);
      try {
        sessionStorage.setItem(GREETING_INTERACTED_KEY, '1');
      } catch {
        // ignore
      }
    };
    window.addEventListener('deshi-gee-open-chat', onOpenEvent);
    const preloadTimer = window.setTimeout(() => {
      void import('./ChatPanel');
    }, 600);

    return () => {
      window.removeEventListener('deshi-gee-open-chat', onOpenEvent);
      window.clearTimeout(preloadTimer);
    };
  }, []);

  // Trigger brief greeting wave or notify animation on the floating avatar
  const pulseAvatarState = (nextState: SurmiAvatarState, durationMs: number) => {
    if (animResetTimerRef.current !== null) {
      window.clearTimeout(animResetTimerRef.current);
      animResetTimerRef.current = null;
    }
    setAvatarAnimState(nextState);
    animResetTimerRef.current = window.setTimeout(() => {
      setAvatarAnimState('idle');
      animResetTimerRef.current = null;
    }, durationMs);
  };

  // Smooth fade-out helper for speech bubbles
  const fadeOutGreetingBubble = (afterFade?: () => void) => {
    if (bubbleExitTimerRef.current !== null) {
      window.clearTimeout(bubbleExitTimerRef.current);
      bubbleExitTimerRef.current = null;
    }
    if (prefersReducedMotionNow()) {
      setGreetingVisible(false);
      setGreetingExiting(false);
      if (afterFade) afterFade();
      return;
    }
    setGreetingExiting(true);
    bubbleExitTimerRef.current = window.setTimeout(() => {
      setGreetingVisible(false);
      setGreetingExiting(false);
      bubbleExitTimerRef.current = null;
      if (afterFade) afterFade();
    }, BUBBLE_EXIT_MS);
  };

  useEffect(() => {
    return () => {
      if (animResetTimerRef.current !== null) {
        window.clearTimeout(animResetTimerRef.current);
      }
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      if (bubbleExitTimerRef.current !== null) {
        window.clearTimeout(bubbleExitTimerRef.current);
      }
    };
  }, []);

  // Smart rotating greeting timer — pauses while open, dismissed, interacting, typing in a form, or tab hidden
  const isCollapsed = !open || minimized;
  const shouldRunGreetings =
    chatbotConfig.enabled &&
    !isAdminRoute &&
    !drawerOpen &&
    isCollapsed &&
    ui.greetingEnabled &&
    !greetingDismissed &&
    !hasInteracted &&
    !isTypingOnPage &&
    greetingMessages.length > 0;

  useEffect(() => {
    if (!shouldRunGreetings) {
      if (greetingVisible && !greetingExiting) {
        fadeOutGreetingBubble();
      }
      return;
    }

    let cancelled = false;
    let initialTimer: number | null = null;
    let rotateTimer: number | null = null;
    let hideTimer: number | null = null;

    const showBubble = (idx: number) => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
      if (bubbleExitTimerRef.current !== null) {
        window.clearTimeout(bubbleExitTimerRef.current);
        bubbleExitTimerRef.current = null;
      }
      setGreetingIndex(idx);
      setGreetingExiting(false);
      setGreetingVisible(true);
      pulseAvatarState('greeting', 1800);

      // Keep each bubble visible for a calm reading window, then fade out softly before next rotation
      const visibleMs = Math.min(10_500, Math.max(6_500, ui.greetingIntervalSec * 450));
      if (ui.greetingRotation && greetingMessages.length > 1) {
        hideTimer = window.setTimeout(() => {
          if (!cancelled) {
            fadeOutGreetingBubble();
          }
        }, visibleMs);
      }
    };

    initialTimer = window.setTimeout(() => {
      showBubble(0);
      if (ui.greetingRotation && greetingMessages.length > 1) {
        let currentIdx = 0;
        rotateTimer = window.setInterval(() => {
          if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
          currentIdx = pickNextGreetingIndex(currentIdx, greetingMessages.length, true);
          showBubble(currentIdx);
        }, ui.greetingIntervalSec * 1000);
      }
    }, ui.greetingDelaySec * 1000);

    return () => {
      cancelled = true;
      if (initialTimer !== null) window.clearTimeout(initialTimer);
      if (rotateTimer !== null) window.clearInterval(rotateTimer);
      if (hideTimer !== null) window.clearTimeout(hideTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    shouldRunGreetings,
    ui.greetingDelaySec,
    ui.greetingIntervalSec,
    ui.greetingRotation,
    greetingMessages.length,
  ]);

  if (!chatbotConfig.enabled || isAdminRoute || drawerOpen) {
    return null;
  }

  const displayName = bn
    ? !chatbotConfig.botName || chatbotConfig.botName.toLowerCase() === 'surmi'
      ? 'সুরমী'
      : chatbotConfig.botName
    : chatbotConfig.botName || 'Surmi';

  const statusAnnouncement =
    ui.onlineStatus === 'offline'
      ? bn
        ? 'অফলাইন'
        : 'Offline'
      : ui.onlineStatus === 'away'
        ? bn
          ? 'কিছুক্ষণের মধ্যে ফিরছি'
          : 'Away'
        : bn
          ? 'অনলাইনে আছেন'
          : 'Online';

  const handleOpenChat = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setClosing(false);
    setHasOpened(true);
    setOpen(true);
    setMinimized(false);
    setGreetingVisible(false);
    setGreetingExiting(false);
    setHasInteracted(true);
    setHasUnreadBadge(false);
    try {
      sessionStorage.setItem(GREETING_INTERACTED_KEY, '1');
    } catch {
      // ignore
    }
  };

  const handleDismissGreeting = () => {
    setGreetingDismissed(true);
    if (ui.greetingRememberDismissal) {
      try {
        sessionStorage.setItem(GREETING_DISMISSED_KEY, '1');
      } catch {
        // ignore
      }
    }
    fadeOutGreetingBubble();
  };

  const runPanelCloseTransition = (nextMinimized: boolean) => {
    if (closing) return;
    if (prefersReducedMotionNow()) {
      setClosing(false);
      if (nextMinimized) {
        setMinimized(true);
      } else {
        setOpen(false);
        setMinimized(false);
      }
      window.setTimeout(() => {
        launcherBtnRef.current?.focus();
      }, 40);
      return;
    }

    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setClosing(false);
      if (nextMinimized) {
        setMinimized(true);
      } else {
        setOpen(false);
        setMinimized(false);
      }
      window.setTimeout(() => {
        launcherBtnRef.current?.focus();
      }, 40);
    }, PANEL_EXIT_MS);
  };

  const handleCloseChat = () => {
    runPanelCloseTransition(false);
  };

  const handleMinimizeChat = () => {
    runPanelCloseTransition(true);
  };

  const isLeft = ui.widgetPosition === 'bottom-left';
  const positionClass = isLeft
    ? 'left-4 bottom-24 sm:left-6 sm:bottom-6 items-start'
    : 'right-4 bottom-24 sm:right-6 sm:bottom-6 items-end';

  const avatarSize = isMobileViewport ? ui.mobileAvatarSize : ui.desktopAvatarSize;

  return (
    <>
      {isCollapsed && (
        <div
          data-testid="surmi-floating-widget"
          className={`surmi-launcher-enter no-print fixed z-[45] flex flex-col gap-2 ${positionClass}`}
        >
          {/* Compact Dismissible Rotating Speech Bubble (One at a time, smooth fade-in & fade-out) */}
          {greetingVisible && activeGreetingText && (
            <div
              key={`${greetingIndex}_${lang}`}
              role="status"
              aria-live="polite"
              data-testid="surmi-greeting-bubble"
              data-exiting={greetingExiting ? 'true' : 'false'}
              className={`${
                greetingExiting ? 'surmi-bubble-exit pointer-events-none' : 'surmi-bubble-enter'
              } relative max-w-[235px] sm:max-w-[260px] rounded-2xl border border-[#E5DCCB] bg-[#FAF7F2] py-2.5 pr-8 pl-3.5 text-[12.5px] leading-snug text-[#1E1710] shadow-[0_10px_28px_rgba(30,23,16,0.13)]`}
              style={{
                borderBottomRightRadius: isLeft ? '1rem' : '0.35rem',
                borderBottomLeftRadius: isLeft ? '0.35rem' : '1rem',
              }}
            >
              <button
                type="button"
                onClick={handleOpenChat}
                className="block w-full text-left font-medium text-[#1E1710] transition-colors hover:text-[#155B3B] focus-visible:outline-none"
              >
                {activeGreetingText}
              </button>
              <button
                type="button"
                onClick={handleDismissGreeting}
                aria-label={bn ? 'শুভেচ্ছা বার্তা বন্ধ করুন' : 'Dismiss greeting message'}
                className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full text-[#635647] transition-colors hover:bg-[#EFE8DB] hover:text-[#1E1710]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Compact Circular Female Assistant Launcher */}
          <div className="relative flex items-center gap-2">
            <button
              ref={launcherBtnRef}
              type="button"
              onClick={handleOpenChat}
              onMouseEnter={() => {
                void import('./ChatPanel');
              }}
              onFocus={() => {
                void import('./ChatPanel');
              }}
              data-testid="surmi-launcher-button"
              aria-label={
                bn
                  ? `${displayName} (${statusAnnouncement}) — চ্যাট খুলুন`
                  : `Chat with ${displayName} (${statusAnnouncement})`
              }
              title={
                bn
                  ? `${displayName} — আপনার Desi Ghee সহকারী`
                  : `${displayName} — Your Desi Ghee Assistant`
              }
              className="group relative inline-flex items-center justify-center rounded-full p-0.5 transition-transform duration-200 hover:-translate-y-0.5 active:scale-95 focus-visible:ring-2 focus-visible:ring-[#155B3B] focus-visible:ring-offset-2"
            >
              {/* Subtle Desktop Hover Name Tooltip (only when speech bubble is not showing) */}
              {!greetingVisible && ui.showAssistantName && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded-xl border border-[#E5DCCB] bg-[#FAF7F2] px-2.5 py-1 text-[11.5px] font-medium text-[#1E1710] opacity-0 shadow-[0_6px_18px_rgba(30,23,16,0.12)] transition-all duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 sm:inline-block ${
                    isLeft ? 'left-full ml-2.5' : 'right-full mr-2.5'
                  }`}
                >
                  {bn ? `${displayName} · সাহায্য লাগবে?` : `${displayName} · Need help?`}
                </span>
              )}

              <SurmiAvatar
                src={ui.avatarUrl}
                alt={displayName}
                size={avatarSize}
                onlineStatus={ui.onlineStatus}
                showOnlineIndicator={ui.showOnlineIndicator}
                state={avatarAnimState}
                animations={ui.animations}
                primaryColor={ui.primaryColor}
                accentColor={ui.accentColor}
              />

              {hasUnreadBadge && ui.notificationBadgeEnabled && (
                <span
                  aria-hidden="true"
                  className="absolute -top-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#FAF7F2] bg-[#B47B2B]"
                />
              )}
            </button>
          </div>
        </div>
      )}

      {/* LAZY-LOADED INTERACTIVE CHAT PANEL */}
      {hasOpened && (
        <ChatPanel
          chatbotConfig={chatbotConfig}
          lang={lang}
          setLang={setLang}
          open={open}
          minimized={minimized}
          closing={closing}
          onMinimize={handleMinimizeChat}
          onClose={handleCloseChat}
          onNewAssistantReplyWhileMinimized={() => {
            if (ui.notificationBadgeEnabled) {
              setHasUnreadBadge(true);
            }
            pulseAvatarState('notify', 950);
          }}
          onNavigateTrack={(orderNumber) => {
            if (window.innerWidth < 640) setMinimized(true);
            onNavigateTrack(orderNumber);
          }}
        />
      )}
    </>
  );
}
