'use client';

import {
  Dispatch,
  KeyboardEvent,
  SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Headset,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Minimize2,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { CHATBOT_BUILD_CONFIG } from '../../lib/chatbot/build-config';
import {
  TYPING_FRAME_INTERVAL_MS,
  computeTypingStepChars,
  splitGraphemes,
} from '../../lib/chatbot/typingStream';
import type {
  ChatActionItem,
  ChatAgentReplyItem,
  ChatDiagnosticsMeta,
  ChatMessageItem,
  ChatbotConfigDoc,
  FeedbackReason,
  KnowledgeSourceRef,
  OrderDraftDoc,
  OrderManageProposalCard,
  OrderSummaryCard,
  ProductCardItem,
  TrackingCardData,
} from '../../lib/chatbot/types';
import {
  getActiveSuggestedQuestions,
  resolveAssistantUiConfig,
} from '../../lib/chatbot/assistantConfig';
import type { Lang } from '../../data/deshiGeeData';
import { ChatMessageBubble } from './ChatMessageBubble';
import { SurmiAvatar, type SurmiAvatarState } from './SurmiAvatar';
import { useScrollLock } from '../../lib/useScrollLock';

function playGentleNotificationChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.04, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.23);
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // ignore autoplay or Web Audio restrictions
  }
}

const SESSION_STORAGE_KEY = 'deshi_gee_chat_session_v1';
const SESSION_TOKEN_STORAGE_KEY = 'deshi_gee_chat_session_token_v1';
const MESSAGES_STORAGE_KEY = 'deshi_gee_chat_messages_v1';
const SCROLL_POS_STORAGE_KEY = 'deshi_gee_chat_scroll_top_v1';

function createTimeLabel(): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date());
  } catch {
    return '';
  }
}

function getOrCreateSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && existing.length >= 6) return existing;
    const created = `dg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return `dg_${Date.now()}`;
  }
}

interface BrowserSpeechRecognitionEvent {
  results?: ArrayLike<ArrayLike<{ transcript?: string }>>;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

async function compressEvidenceFileToDataUrl(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image file'));
    el.src = rawUrl;
  });

  const maxSide = 1100;
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const targetW = Math.max(1, Math.round((img.width || 800) * scale));
  const targetH = Math.max(1, Math.round((img.height || 800) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawUrl;
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let dataUrl = canvas.toDataURL('image/jpeg', 0.8);
  if (dataUrl.length > 680_000) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.6);
  }
  return dataUrl;
}

export interface ChatPanelProps {
  chatbotConfig: ChatbotConfigDoc;
  lang: Lang;
  setLang: Dispatch<SetStateAction<Lang>>;
  open: boolean;
  minimized: boolean;
  closing?: boolean;
  onMinimize: () => void;
  onClose: () => void;
  onNavigateTrack: (orderNumber: string) => void;
  onNewAssistantReplyWhileMinimized?: () => void;
}

export function ChatPanel({
  chatbotConfig,
  lang,
  setLang,
  open,
  minimized,
  closing = false,
  onMinimize,
  onClose,
  onNavigateTrack,
  onNewAssistantReplyWhileMinimized,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [awaitingReply, setAwaitingReply] = useState(false);
  const [rolloverNotice, setRolloverNotice] = useState(false);
  const [resumedDraft, setResumedDraft] = useState<OrderDraftDoc | null>(null);
  const [confirmingOrderMsgId, setConfirmingOrderMsgId] = useState<string | null>(null);
  const [confirmingManageMsgId, setConfirmingManageMsgId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return getOrCreateSessionId();
    }
    return 'dg_init';
  });
  const [sessionToken, setSessionToken] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        return sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || '';
      } catch {
        return '';
      }
    }
    return '';
  });
  const sessionTokenRef = useRef<string>(sessionToken);
  sessionTokenRef.current = sessionToken;
  const [aiPaused, setAiPaused] = useState(false);
  const [activeTicketId, setActiveTicketId] = useState('');
  const [assignedAgentName, setAssignedAgentName] = useState('');
  const [pendingEvidence, setPendingEvidence] = useState<{
    evidenceId: string;
    filename: string;
  } | null>(null);
  const [uploadingEvidence, setUploadingEvidence] = useState(false);
  const [evidenceError, setEvidenceError] = useState('');
  const [speechSupported, setSpeechSupported] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [loadingAudioMsgId, setLoadingAudioMsgId] = useState<string | null>(null);
  const [ttsError, setTtsError] = useState('');
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const typingCtrlRef = useRef<{
    rafId: number | null;
    cancelled: boolean;
    activeId: string | null;
    graphemes: string[];
    displayedCount: number;
    streamEnded: boolean;
    lastTickAt: number;
    finalize: (() => void) | null;
    resolveDone: (() => void) | null;
  }>({
    rafId: null,
    cancelled: false,
    activeId: null,
    graphemes: [],
    displayedCount: 0,
    streamEnded: false,
    lastTickAt: 0,
    finalize: null,
    resolveDone: null,
  });

  const stopTypingAnimation = () => {
    const ctrl = typingCtrlRef.current;
    ctrl.cancelled = true;
    if (ctrl.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(ctrl.rafId);
    }
    ctrl.rafId = null;
    ctrl.activeId = null;
    ctrl.finalize = null;
    const done = ctrl.resolveDone;
    ctrl.resolveDone = null;
    if (done) done();
  };

  useEffect(() => {
    return () => {
      stopTypingAnimation();
    };
  }, []);

  const bn = lang === 'bn';

  // Last server-side language lock we applied. Polls must not re-apply an unchanged lock, otherwise
  // they would silently revert the visitor's own language toggle every few seconds.
  const appliedLockedLangRef = useRef<'bn' | 'en' | ''>('');

  const applySessionSnapshot = (data: {
    session?: {
      lockedLang?: 'bn' | 'en' | '';
      aiPaused?: boolean;
      activeTicketId?: string;
      assignedAgentName?: string;
      agentReplies?: ChatAgentReplyItem[];
    } | null;
    orderDraft?: OrderDraftDoc | null;
  }) => {
    const serverLock = data.session?.lockedLang;
    if (
      (serverLock === 'bn' || serverLock === 'en') &&
      serverLock !== appliedLockedLangRef.current
    ) {
      appliedLockedLangRef.current = serverLock;
      setLang(serverLock);
    }
    setAiPaused(Boolean(data.session?.aiPaused));
    setActiveTicketId(data.session?.activeTicketId || '');
    setAssignedAgentName(data.session?.assignedAgentName || '');

    const replies = data.session?.agentReplies;
    if (Array.isArray(replies) && replies.length > 0) {
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const additions: ChatMessageItem[] = [];
        for (const r of replies) {
          const msgId = `agent_${r.id}`;
          if (!existingIds.has(msgId)) {
            additions.push({
              id: msgId,
              role: 'assistant',
              text: r.text,
              timestamp: createTimeLabel(),
              isAgentReply: true,
              agentName: r.agentName || 'Desi Ghee Support',
            });
          }
        }
        return additions.length > 0 ? [...prev, ...additions] : prev;
      });
    }
  };

  useEffect(() => {
    let hadLocalMessages = false;
    try {
      const saved =
        localStorage.getItem(MESSAGES_STORAGE_KEY) ||
        sessionStorage.getItem(MESSAGES_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as ChatMessageItem[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          hadLocalMessages = true;
          setMessages(
            parsed.map((item) => {
              const { isStreaming: _omit, ...rest } = item;
              return rest;
            })
          );
        }
      }
    } catch {
      // ignore storage failures
    }

    let cancelled = false;

    const bootstrapAndRestore = async () => {
      try {
        const gWin = window as unknown as {
          __deshiGeeChatSessionBootPromise?: Promise<{
            sessionId: string;
            sessionToken: string;
          } | null> | null;
        };
        if (!gWin.__deshiGeeChatSessionBootPromise) {
          const existingToken = sessionTokenRef.current;
          gWin.__deshiGeeChatSessionBootPromise = fetch('/api/chat/session', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'x-requested-with': 'DeshiGeeStorefront',
              ...(existingToken ? { 'x-chat-session-token': existingToken } : {}),
            },
            body: JSON.stringify({ forceNew: false }),
          })
            .then(async (r) => {
              if (!r.ok) return null;
              const d = (await r.json()) as {
                ok?: boolean;
                sessionId?: string;
                sessionToken?: string;
              };
              if (!d.sessionId) return null;
              return {
                sessionId: d.sessionId,
                sessionToken: d.sessionToken || '',
              };
            })
            .catch(() => null)
            .finally(() => {
              setTimeout(() => {
                gWin.__deshiGeeChatSessionBootPromise = null;
              }, 1000);
            });
        }
        const booted = await gWin.__deshiGeeChatSessionBootPromise;
        if (!booted?.sessionId) {
          const fallbackId = getOrCreateSessionId();
          if (!cancelled) setSessionId(fallbackId);
          return;
        }
        const activeId = booted.sessionId;
        const activeToken = booted.sessionToken;
        if (cancelled) return;
        setSessionId(activeId);
        if (activeToken) {
          setSessionToken(activeToken);
          sessionTokenRef.current = activeToken;
        }
        try {
          sessionStorage.setItem(SESSION_STORAGE_KEY, activeId);
          if (activeToken) {
            sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, activeToken);
          }
        } catch {
          // ignore storage failures
        }

        const res = await fetch(
          `/api/chat/session?sessionId=${encodeURIComponent(activeId)}`,
          {
            credentials: 'same-origin',
            headers: activeToken ? { 'x-chat-session-token': activeToken } : undefined,
          }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          session?: {
            lockedLang?: 'bn' | 'en' | '';
            aiPaused?: boolean;
            activeTicketId?: string;
            assignedAgentName?: string;
            agentReplies?: ChatAgentReplyItem[];
          } | null;
          orderDraft?: OrderDraftDoc | null;
          memory?: {
            recentHistory?: Array<{ role: 'user' | 'assistant'; text: string; atIso?: string }>;
          } | null;
        } | null;
        if (cancelled || !data) return;
        if (!hadLocalMessages && data.memory?.recentHistory && data.memory.recentHistory.length > 0) {
          const restored: ChatMessageItem[] = data.memory.recentHistory.map((turn, idx) => ({
            id: `mem_${idx}_${Date.now()}`,
            role: turn.role,
            text: turn.text,
            timestamp: createTimeLabel(),
          }));
          setMessages((prev) => (prev.length === 0 ? restored : prev));
        }
        applySessionSnapshot(data);
        if (
          data.orderDraft &&
          data.orderDraft.state !== 'confirmed' &&
          data.orderDraft.state !== 'cancelled' &&
          data.orderDraft.state !== 'expired' &&
          (data.orderDraft.weight || data.orderDraft.phone || data.orderDraft.address)
        ) {
          setResumedDraft(data.orderDraft);
        }
      } catch {
        const fallbackId = getOrCreateSessionId();
        if (!cancelled) setSessionId(fallbackId);
      }
    };

    void bootstrapAndRestore();

    return () => {
      cancelled = true;
    };
  }, [setLang]);

  useEffect(() => {
    if (!open || minimized || sessionId === 'dg_init' || messages.length === 0) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleStreak = 0;
    const MAX_IDLE_POLLS = 20; // stop polling automatically after extended inactivity
    const BASE_DELAY_MS = 8000;
    const MAX_DELAY_MS = 45000;

    const scheduleNext = () => {
      if (!active || idleStreak >= MAX_IDLE_POLLS) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * Math.pow(1.5, Math.min(idleStreak, 5)));
      timer = setTimeout(poll, delay);
    };

    const poll = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      fetch(`/api/chat/session?sessionId=${encodeURIComponent(sessionId)}`, {
        credentials: 'same-origin',
        headers: sessionTokenRef.current
          ? { 'x-chat-session-token': sessionTokenRef.current }
          : undefined,
      })
        .then((res) => {
          if (res.status === 403) {
            // Stop polling immediately on session cookie mismatch to prevent red console spam
            idleStreak = MAX_IDLE_POLLS;
            return null;
          }
          if (res.status === 429) {
            idleStreak = Math.min(MAX_IDLE_POLLS, idleStreak + 4);
            return null;
          }
          return res.ok ? res.json() : null;
        })
        .then((data) => {
          if (!active) return;
          if (data) {
            const hasActiveAgent = Boolean(data.session?.aiPaused || data.session?.activeTicketId);
            idleStreak = hasActiveAgent ? 0 : idleStreak + 1;
            applySessionSnapshot(data);
          } else {
            idleStreak += 1;
          }
          scheduleNext();
        })
        .catch(() => {
          idleStreak += 2;
          scheduleNext();
        });
    };

    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else if (active && idleStreak < MAX_IDLE_POLLS) {
        scheduleNext();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    scheduleNext();

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [open, minimized, sessionId, messages.length]);

  useEffect(() => {
    if (messages.length === 0) return;
    try {
      const persistable = messages
        .slice(-48)
        .filter((m) => !(m.isStreaming && !m.text))
        .map((m) => {
          const { isStreaming: _omit, ...rest } = m;
          return rest;
        });
      if (persistable.length > 0) {
        const serialized = JSON.stringify(persistable);
        localStorage.setItem(MESSAGES_STORAGE_KEY, serialized);
        sessionStorage.setItem(MESSAGES_STORAGE_KEY, serialized);
      }
    } catch {
      // ignore
    }
  }, [messages]);

  const restoredScrollRef = useRef(false);
  const prevMsgCountRef = useRef(0);

  // Restore saved scroll position when reopening chat across route navigation
  useEffect(() => {
    if (!open || minimized) {
      restoredScrollRef.current = false;
      return;
    }
    const container = scrollContainerRef.current;
    if (!container || restoredScrollRef.current) return;
    try {
      const raw = sessionStorage.getItem(SCROLL_POS_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 0) {
          container.scrollTop = parsed;
          restoredScrollRef.current = true;
          prevMsgCountRef.current = messages.length;
          return;
        }
      }
    } catch {
      // ignore storage errors
    }
    restoredScrollRef.current = true;
  }, [open, minimized, messages.length]);

  useEffect(() => {
    if (!open || minimized) return;
    const container = scrollContainerRef.current;
    const isActivelyTyping = Boolean(typingCtrlRef.current.activeId);
    const hasNewMessage = messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;

    if (container && isActivelyTyping) {
      const distFromBottom =
        container.scrollHeight - container.scrollTop - container.clientHeight;
      if (distFromBottom < 160) {
        container.scrollTop = container.scrollHeight;
      }
      return;
    }
    if (container && (hasNewMessage || awaitingReply || confirmingOrderMsgId)) {
      try {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      } catch {
        container.scrollTop = container.scrollHeight;
      }
    }
  }, [messages, awaitingReply, confirmingOrderMsgId, open, minimized]);

  useEffect(() => {
    if (open && !minimized && !closing) {
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open, minimized, closing]);

  useEffect(() => {
    if (!open || minimized) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, minimized, onClose]);

  // The panel covers the whole screen only on narrow viewports.
  const [coversPage, setCoversPage] = useState(false);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 639px)');
    const update = () => setCoversPage(open && !minimized && narrow.matches);
    update();
    narrow.addEventListener('change', update);
    return () => narrow.removeEventListener('change', update);
  }, [open, minimized]);
  useScrollLock(coversPage);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    if (win.SpeechRecognition || win.webkitSpeechRecognition) {
      setSpeechSupported(true);
    }
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore cleanup error
      }
      recognitionRef.current = null;
      if (audioElRef.current) {
        audioElRef.current.pause();
        audioElRef.current = null;
      }
    };
  }, []);

  const stopAudioPlayback = () => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    setSpeakingMsgId(null);
  };

  const handleSpeakMessage = async (msgId: string, text: string, ttsToken?: string) => {
    setTtsError('');
    if (speakingMsgId === msgId) {
      stopAudioPlayback();
      return;
    }
    stopAudioPlayback();

    const playDataUrl = (dataUrl: string) => {
      const audio = new Audio(dataUrl);
      audioElRef.current = audio;
      setSpeakingMsgId(msgId);
      audio.onended = () => {
        setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        if (audioElRef.current === audio) audioElRef.current = null;
      };
      audio.onerror = () => {
        setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        setTtsError(bn ? 'অডিও প্লে করা যায়নি।' : 'Audio playback failed.');
        if (audioElRef.current === audio) audioElRef.current = null;
      };
      audio.play().catch(() => {
        setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        setTtsError(bn ? 'ব্রাউজারে অডিও প্লে আটকে গেছে।' : 'Browser blocked audio playback.');
      });
    };

    const cached = audioCacheRef.current.get(msgId);
    if (cached) {
      playDataUrl(cached);
      return;
    }

    const resolvedTtsToken =
      ttsToken || messages.find((m) => m.id === msgId)?.ttsToken || '';
    if (!resolvedTtsToken) {
      setTtsError(
        bn
          ? 'এই বার্তার জন্য ভয়েস টোকেন পাওয়া যায়নি।'
          : 'Voice playback is only available for verified assistant replies.'
      );
      return;
    }

    setLoadingAudioMsgId(msgId);
    try {
      const res = await fetch('/api/chat/tts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          ...(sessionTokenRef.current ? { 'x-chat-session-token': sessionTokenRef.current } : {}),
        },
        body: JSON.stringify({
          text,
          lang,
          sessionId,
          ttsToken: resolvedTtsToken,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.audioBase64) {
        throw new Error(
          data.error ||
            (bn ? 'অডিও তৈরি করা যায়নি।' : 'Could not generate voice reply.')
        );
      }
      const mime = String(data.mimeType || 'audio/wav');
      const dataUrl = `data:${mime};base64,${data.audioBase64}`;
      audioCacheRef.current.set(msgId, dataUrl);
      playDataUrl(dataUrl);
    } catch (err) {
      setTtsError(
        err instanceof Error
          ? err.message
          : bn
            ? 'ভয়েস রিপ্লাই চালু করা যায়নি।'
            : 'Voice reply unavailable.'
      );
    } finally {
      setLoadingAudioMsgId((cur) => (cur === msgId ? null : cur));
    }
  };

  const toggleVoiceDictation = () => {
    if (typeof window === 'undefined' || !speechSupported) return;
    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      setIsListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) return;

    try {
      const recognition = new SpeechCtor();
      recognition.lang = lang === 'bn' ? 'bn-BD' : 'en-US';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.continuous = false;
      recognition.onresult = (ev) => {
        const transcript = String(ev.results?.[0]?.[0]?.transcript || '').trim();
        if (transcript) {
          setInput((prev) => {
            const combined = prev.trim() ? `${prev.trim()} ${transcript}` : transcript;
            return combined.slice(0, CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS);
          });
          setTimeout(() => inputRef.current?.focus(), 50);
        }
      };
      recognition.onerror = () => {
        setIsListening(false);
        recognitionRef.current = null;
      };
      recognition.onend = () => {
        setIsListening(false);
        recognitionRef.current = null;
      };
      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch {
      setIsListening(false);
      recognitionRef.current = null;
    }
  };

  const ui = useMemo(() => resolveAssistantUiConfig(chatbotConfig), [chatbotConfig]);

  const welcomeMessage = bn
    ? chatbotConfig.welcomeMessageBn
    : chatbotConfig.welcomeMessageEn;

  const quickQuestions = useMemo(
    () => getActiveSuggestedQuestions(chatbotConfig, lang, 5),
    [chatbotConfig, lang]
  );

  const latestAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return null;
  }, [messages]);

  const headerAvatarState: SurmiAvatarState = useMemo(() => {
    if (speakingMsgId) return 'speaking';
    if (awaitingReply) {
      const last = messages[messages.length - 1];
      if (last && last.role === 'assistant' && last.text.length > 0) {
        return 'speaking';
      }
      return 'thinking';
    }
    return 'idle';
  }, [awaitingReply, messages, speakingMsgId]);

  const isMinimizedRef = useRef(minimized);
  isMinimizedRef.current = minimized;

  if (!open || minimized) {
    return null;
  }

  const handleEvidenceFileSelected = async (file?: File | null) => {
    if (!file || uploadingEvidence) return;
    setEvidenceError('');
    setUploadingEvidence(true);
    try {
      const dataUrl = await compressEvidenceFileToDataUrl(file);
      const res = await fetch('/api/support/evidence', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
          ...(sessionTokenRef.current ? { 'x-chat-session-token': sessionTokenRef.current } : {}),
        },
        body: JSON.stringify({
          dataUrl,
          filename: file.name || 'evidence.jpg',
          sessionId,
          purpose: 'general',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.evidenceId) {
        throw new Error(
          data.error ||
            (bn ? 'ছবি আপলোড করা যায়নি।' : 'Could not upload photo evidence.')
        );
      }
      setPendingEvidence({
        evidenceId: String(data.evidenceId),
        filename: String(data.filename || file.name || 'photo.jpg'),
      });
    } catch (err) {
      setEvidenceError(
        err instanceof Error
          ? err.message
          : bn
            ? 'ছবি আপলোড ব্যর্থ হয়েছে।'
            : 'Evidence upload failed.'
      );
    } finally {
      setUploadingEvidence(false);
    }
  };

  const sendMessage = async (rawText: string, replaceFromRetry = false) => {
    const attachmentSuffix =
      !replaceFromRetry && pendingEvidence
        ? `\n[Evidence ID: ${pendingEvidence.evidenceId}]`
        : '';
    const combinedRaw = `${rawText.trim()}${attachmentSuffix}`.trim();
    const trimmed = combinedRaw.slice(0, CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS);
    if (!trimmed || awaitingReply || confirmingOrderMsgId) return;

    if (!replaceFromRetry && pendingEvidence) {
      setPendingEvidence(null);
    }
    setEvidenceError('');
    setResumedDraft(null);
    let activeSessionId = sessionId;
    let activeSessionToken = sessionTokenRef.current;
    const mintFreshVerifiedSession = async (forceNew: boolean) => {
      try {
        const bootRes = await fetch('/api/chat/session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
            ...(!forceNew && activeSessionToken
              ? { 'x-chat-session-token': activeSessionToken }
              : {}),
          },
          body: JSON.stringify({ forceNew }),
        });
        if (bootRes.ok) {
          const bootData = (await bootRes.json()) as {
            sessionId?: string;
            sessionToken?: string;
          };
          if (bootData.sessionId) {
            activeSessionId = bootData.sessionId;
            activeSessionToken = bootData.sessionToken || '';
            setSessionId(activeSessionId);
            setSessionToken(activeSessionToken);
            sessionTokenRef.current = activeSessionToken;
            try {
              sessionStorage.setItem(SESSION_STORAGE_KEY, activeSessionId);
              if (activeSessionToken) {
                sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, activeSessionToken);
              }
            } catch {
              // ignore storage failures
            }
            return true;
          }
        }
      } catch {
        // ignore network error here; main fetch will report it
      }
      return false;
    };

    if (!activeSessionId || activeSessionId === 'dg_init' || !activeSessionToken) {
      const minted = await mintFreshVerifiedSession(false);
      if (!minted && (!activeSessionId || activeSessionId === 'dg_init')) {
        activeSessionId = getOrCreateSessionId();
        setSessionId(activeSessionId);
      }
    }
    const needsRollover =
      !replaceFromRetry &&
      messages.length >= CHATBOT_BUILD_CONFIG.SESSION_ROLLOVER_THRESHOLD;
    let workingHistory = messages;

    if (needsRollover) {
      const rolled = await mintFreshVerifiedSession(true);
      if (!rolled) {
        activeSessionId = `dg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        activeSessionToken = '';
        setSessionId(activeSessionId);
        setSessionToken('');
        sessionTokenRef.current = '';
        try {
          sessionStorage.setItem(SESSION_STORAGE_KEY, activeSessionId);
          sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
        } catch {
          // ignore
        }
      }
      setRolloverNotice(true);
      workingHistory = messages.slice(-CHATBOT_BUILD_CONFIG.MAX_CONTEXT_MESSAGES);
    }

    const userMsg: ChatMessageItem = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
      timestamp: createTimeLabel(),
    };

    const nextDisplayMessages = replaceFromRetry ? messages : [...messages, userMsg];
    const cleanSourceHistory = (replaceFromRetry ? workingHistory : [...workingHistory, userMsg])
      .filter((m) => !m.isError && String(m.text || '').trim().length > 0);
    const requestHistory = (
      cleanSourceHistory.length > 0 ? cleanSourceHistory : [userMsg]
    ).slice(-CHATBOT_BUILD_CONFIG.MAX_CONTEXT_MESSAGES);

    if (!replaceFromRetry) {
      setMessages(nextDisplayMessages);
      setInput('');
    }

    const assistantId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: assistantId,
        role: 'assistant',
        text: '',
        timestamp: createTimeLabel(),
        isStreaming: true,
        retryPrompt: trimmed,
      },
    ]);
    setAwaitingReply(true);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    stopTypingAnimation();
    let resolveTyping: (() => void) | null = null;
    const typingDonePromise = new Promise<void>((resolve) => {
      resolveTyping = resolve;
    });
    const ctrl = typingCtrlRef.current;
    ctrl.cancelled = false;
    ctrl.activeId = assistantId;
    ctrl.graphemes = [];
    ctrl.displayedCount = 0;
    ctrl.streamEnded = false;
    ctrl.lastTickAt = 0;
    ctrl.finalize = null;
    ctrl.resolveDone = resolveTyping;

    const finishTypingLoop = () => {
      if (ctrl.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(ctrl.rafId);
      }
      ctrl.rafId = null;
      ctrl.activeId = null;
      const runFinalize = ctrl.finalize;
      ctrl.finalize = null;
      if (!ctrl.cancelled && runFinalize) {
        runFinalize();
      }
      const done = ctrl.resolveDone;
      ctrl.resolveDone = null;
      if (done) done();
    };

    const runTypingTick = (now: number) => {
      if (ctrl.cancelled || ctrl.activeId !== assistantId) {
        finishTypingLoop();
        return;
      }

      const elapsed = now - ctrl.lastTickAt;
      if (!prefersReducedMotion && ctrl.lastTickAt !== 0 && elapsed < TYPING_FRAME_INTERVAL_MS) {
        ctrl.rafId = requestAnimationFrame(runTypingTick);
        return;
      }
      ctrl.lastTickAt = now;

      const backlog = ctrl.graphemes.length - ctrl.displayedCount;
      if (backlog > 0) {
        const step = prefersReducedMotion
          ? backlog
          : computeTypingStepChars(backlog, ctrl.streamEnded);
        ctrl.displayedCount = Math.min(
          ctrl.graphemes.length,
          ctrl.displayedCount + Math.max(1, step)
        );
        const partialText = ctrl.graphemes.slice(0, ctrl.displayedCount).join('');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, text: partialText, isStreaming: true } : m
          )
        );
      }

      if (ctrl.displayedCount < ctrl.graphemes.length) {
        ctrl.rafId = requestAnimationFrame(runTypingTick);
        return;
      }

      if (ctrl.streamEnded) {
        finishTypingLoop();
        return;
      }

      // Caught up to currently streamed tokens; wait for next delta chunk
      ctrl.rafId = null;
    };

    const kickTypingLoop = () => {
      if (ctrl.cancelled || ctrl.activeId !== assistantId) return;
      if (typeof requestAnimationFrame !== 'function') {
        ctrl.displayedCount = ctrl.graphemes.length;
        if (ctrl.streamEnded) {
          finishTypingLoop();
        }
        return;
      }
      if (ctrl.rafId === null) {
        ctrl.rafId = requestAnimationFrame(runTypingTick);
      }
    };

    let errActions: ChatActionItem[] = [];
    let typingSafetyTimer: ReturnType<typeof setTimeout> | null = null;
    const CLIENT_CHAT_TIMEOUT_MS = 36_000;

    try {
      const postChat = (sessId: string, sessToken: string, signal: AbortSignal) =>
        fetch('/api/chat', {
          method: 'POST',
          credentials: 'same-origin',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
            ...(sessToken ? { 'x-chat-session-token': sessToken } : {}),
          },
          body: JSON.stringify({
            mode: 'published',
            sessionId: sessId,
            uiLang: lang,
            messages: requestHistory.map((m) => ({ role: m.role, text: m.text })),
          }),
        });

      const executeStreamAttempt = async () => {
        const abortCtrl = new AbortController();
        const requestTimer = setTimeout(() => {
          abortCtrl.abort();
        }, CLIENT_CHAT_TIMEOUT_MS);

        try {
          let res = await postChat(activeSessionId, activeSessionToken, abortCtrl.signal);
          if (res.status === 403) {
            // Self-heal stale or iframe-blocked session cookie/token by minting a fresh verified session once
            const recovered = await mintFreshVerifiedSession(true);
            if (recovered) {
              res = await postChat(activeSessionId, activeSessionToken, abortCtrl.signal);
            }
          }

          if (!res.ok || !res.body) {
            const errBody = await res.json().catch(() => ({}));
            if (Array.isArray(errBody.actions)) {
              errActions = errBody.actions as ChatActionItem[];
            }
            const err = new Error(
              errBody.error ||
                (bn
                  ? 'উত্তর পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'
                  : 'Could not reach assistant. Please try again.')
            ) as Error & { status?: number; retryable?: boolean };
            err.status = res.status;
            err.retryable = res.status >= 500 || res.status === 408;
            throw err;
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let assembledText = '';
          let metaText = '';
          let receivedAnyEvent = false;
          let metaActions: ChatActionItem[] = [];
          let metaOrderSummary: OrderSummaryCard | undefined;
          let metaOrderManageProposal: OrderManageProposalCard | undefined;
          let metaProductCards: ProductCardItem[] | undefined;
          let metaTrackingCard: TrackingCardData | undefined;
          let metaSuggestedReplies: string[] | undefined;
          let metaSources: KnowledgeSourceRef[] | undefined;
          let metaDiagnostics: ChatDiagnosticsMeta | undefined;
          let metaLogId: string | undefined;
          let metaTtsToken: string | undefined;
          let metaIsError = false;

          const processNdjsonLine = (rawLine: string) => {
            const cleanLine = rawLine.trim();
            if (!cleanLine) return;
            try {
              const event = JSON.parse(cleanLine) as {
                type: string;
                text?: string;
                actions?: ChatActionItem[];
                orderSummary?: OrderSummaryCard | null;
                orderManageProposal?: OrderManageProposalCard | null;
                productCards?: ProductCardItem[] | null;
                trackingCard?: TrackingCardData | null;
                suggestedReplies?: string[] | null;
                sources?: KnowledgeSourceRef[] | null;
                diagnostics?: ChatDiagnosticsMeta | null;
                logId?: string | null;
                ttsToken?: string | null;
                lockedLang?: 'bn' | 'en' | '' | null;
                isError?: boolean;
              };
              receivedAnyEvent = true;
              if (event.type === 'delta' && event.text) {
                assembledText += event.text;
                ctrl.graphemes = splitGraphemes(assembledText);
                kickTypingLoop();
              } else if (event.type === 'replace' && typeof event.text === 'string') {
                assembledText = event.text;
                ctrl.graphemes = splitGraphemes(assembledText);
                ctrl.displayedCount = 0;
                kickTypingLoop();
              } else if (event.type === 'meta') {
                metaText = event.text || metaText;
                metaActions = event.actions || [];
                metaOrderSummary = event.orderSummary || undefined;
                metaOrderManageProposal = event.orderManageProposal || undefined;
                metaProductCards =
                  event.productCards && event.productCards.length > 0
                    ? event.productCards
                    : undefined;
                metaTrackingCard = event.trackingCard || undefined;
                metaSuggestedReplies =
                  event.suggestedReplies && event.suggestedReplies.length > 0
                    ? event.suggestedReplies
                    : undefined;
                metaSources =
                  event.sources && event.sources.length > 0 ? event.sources : undefined;
                metaDiagnostics = event.diagnostics || undefined;
                metaLogId = event.logId || undefined;
                metaTtsToken = event.ttsToken || undefined;
                metaIsError = Boolean(event.isError);
                if (event.lockedLang === 'bn' || event.lockedLang === 'en') {
                  appliedLockedLangRef.current = event.lockedLang;
                  setLang(event.lockedLang);
                }
              }
            } catch {
              // ignore malformed partial chunk
            }
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
              processNdjsonLine(line);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) {
            for (const line of buffer.split('\n')) {
              processNdjsonLine(line);
            }
          }

          if (!receivedAnyEvent || (!assembledText.trim() && !metaText.trim())) {
            const emptyErr = new Error(
              bn
                ? 'সার্ভার থেকে উত্তর পাওয়া যায়নি। আবার চেষ্টা করা হচ্ছে...'
                : 'Empty response stream received.'
            ) as Error & { retryable?: boolean };
            emptyErr.retryable = true;
            throw emptyErr;
          }

          return {
            assembledText,
            metaText,
            metaActions,
            metaOrderSummary,
            metaOrderManageProposal,
            metaProductCards,
            metaTrackingCard,
            metaSuggestedReplies,
            metaSources,
            metaDiagnostics,
            metaLogId,
            metaTtsToken,
            metaIsError,
          };
        } catch (attemptErr) {
          if (abortCtrl.signal.aborted) {
            const timeoutErr = new Error(
              bn
                ? 'উত্তর আসতে একটু বেশি সময় লাগছে। অনুগ্রহ করে আবার চেষ্টা করুন।'
                : 'The reply took too long to arrive. Please try again.'
            ) as Error & { retryable?: boolean };
            timeoutErr.retryable = true;
            throw timeoutErr;
          }
          throw attemptErr;
        } finally {
          clearTimeout(requestTimer);
        }
      };

      let result: Awaited<ReturnType<typeof executeStreamAttempt>>;
      try {
        result = await executeStreamAttempt();
      } catch (firstErr) {
        const errInfo = firstErr as Error & { status?: number; retryable?: boolean };
        const isTransientNetworkError =
          errInfo.retryable === true ||
          errInfo.name === 'TypeError' ||
          (!errInfo.status && !/rate|limit|too many|429/i.test(errInfo.message || ''));
        if (!isTransientNetworkError) {
          throw firstErr;
        }
        // Reset partial typing buffer before one silent automatic retry
        ctrl.graphemes = [];
        ctrl.displayedCount = 0;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, text: '', isStreaming: true } : m
          )
        );
        await new Promise((resolve) => setTimeout(resolve, 400));
        result = await executeStreamAttempt();
      }

      const {
        assembledText: initialAssembled,
        metaText,
        metaActions,
        metaOrderSummary,
        metaOrderManageProposal,
        metaProductCards,
        metaTrackingCard,
        metaSuggestedReplies,
        metaSources,
        metaDiagnostics,
        metaLogId,
        metaTtsToken,
        metaIsError,
      } = result;

      const finalTargetText =
        metaText ||
        initialAssembled ||
        (bn ? chatbotConfig.fallbackMessageBn : chatbotConfig.fallbackMessageEn);
      if (finalTargetText !== initialAssembled) {
        ctrl.graphemes = splitGraphemes(finalTargetText);
      }

      ctrl.finalize = () => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  text: finalTargetText,
                  isStreaming: false,
                  actions: metaActions,
                  orderSummary: metaOrderSummary,
                  orderManageProposal: metaOrderManageProposal,
                  productCards: metaProductCards,
                  trackingCard: metaTrackingCard,
                  suggestedReplies: metaSuggestedReplies,
                  sources: metaSources,
                  diagnostics: metaDiagnostics,
                  logId: metaLogId,
                  ttsToken: metaTtsToken,
                  isError: metaIsError,
                  retryPrompt: trimmed,
                }
              : m
          )
        );
      };
      ctrl.streamEnded = true;
      if (!metaDiagnostics?.streamedRealTokens) {
        // Complete non-streamed/instant server replies immediately so the customer never waits on fake typewriter lag
        ctrl.displayedCount = ctrl.graphemes.length;
        finishTypingLoop();
      } else {
        kickTypingLoop();
        // Safety net so throttled/backgrounded iframe RAF can never stall reply completion
        typingSafetyTimer = setTimeout(() => {
          if (ctrl.activeId === assistantId) {
            ctrl.displayedCount = ctrl.graphemes.length;
            finishTypingLoop();
          }
        }, Math.min(1200, Math.max(300, ctrl.graphemes.length * 6)));
      }
      await typingDonePromise;
      if (typingSafetyTimer) {
        clearTimeout(typingSafetyTimer);
        typingSafetyTimer = null;
      }
      if (ui.notificationSoundEnabled) {
        playGentleNotificationChime();
      }
      if (isMinimizedRef.current && onNewAssistantReplyWhileMinimized) {
        onNewAssistantReplyWhileMinimized();
      }
    } catch (err) {
      stopTypingAnimation();
      const msgText =
        err instanceof Error
          ? err.message
          : bn
            ? 'সাময়িক সংযোগ সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।'
            : 'Connection hiccup. Please try again.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                text: msgText,
                isStreaming: false,
                actions: errActions.length > 0 ? errActions : m.actions,
                isError: true,
                retryPrompt: trimmed,
              }
            : m
        )
      );
    } finally {
      if (typingSafetyTimer) {
        clearTimeout(typingSafetyTimer);
      }
      setAwaitingReply(false);
    }
  };

  const handleConfirmOrder = async (msgId: string, summary: OrderSummaryCard) => {
    if (!summary.confirmationToken || confirmingOrderMsgId || awaitingReply) return;
    setConfirmingOrderMsgId(msgId);

    const requestPayload = JSON.stringify({
      confirmationToken: summary.confirmationToken,
      sessionId,
      sourceChannel: 'web',
      uiLang: lang,
      website: '',
    });

    const postConfirmOrder = () =>
      fetch('/api/order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: requestPayload,
      });

    try {
      let res: Response;
      try {
        res = await postConfirmOrder();
        if (res.status >= 500) {
          await new Promise((resolve) => setTimeout(resolve, 350));
          res = await postConfirmOrder();
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 350));
        res = await postConfirmOrder();
      }
      const data = await res.json().catch(() => ({}));

      if (res.status === 409 && data.priceChanged && data.updatedSummary) {
        setMessages((prev) => [
          ...prev.map((m) =>
            m.id === msgId && m.orderSummary
              ? {
                  ...m,
                  orderSummary: { ...m.orderSummary, confirmed: true, confirmationToken: undefined },
                }
              : m
          ),
          {
            id: `upd_${Date.now()}`,
            role: 'assistant',
            text:
              data.error ||
              (bn
                ? 'দাম বা ডেলিভারি চার্জ হালনাগাদ হয়েছে। অনুগ্রহ করে নতুন সারাংশ দেখে আবার অর্ডার কনফার্ম করুন।'
                : 'Prices or delivery charges updated. Please review this updated summary and click Confirm Order again.'),
            timestamp: createTimeLabel(),
            orderSummary: data.updatedSummary as OrderSummaryCard,
          },
        ]);
        return;
      }

      if (res.status === 409 && data.outOfStock) {
        setMessages((prev) => [
          ...prev.map((m) =>
            m.id === msgId && m.orderSummary
              ? {
                  ...m,
                  orderSummary: { ...m.orderSummary, confirmed: true, confirmationToken: undefined },
                }
              : m
          ),
          {
            id: `oos_${Date.now()}`,
            role: 'assistant',
            text:
              data.error ||
              (bn
                ? 'দুঃখিত, এই মুহূর্তে পর্যাপ্ত জার স্টকে নেই। অনুগ্রহ করে পরিমাণ কমিয়ে বা অন্য সাইজ বেছে নিন।'
                : 'Sorry, there is insufficient stock for one or more jars right now. Please adjust quantity or pick another size.'),
            timestamp: createTimeLabel(),
            isError: true,
          },
        ]);
        return;
      }

      if (
        res.status === 503 ||
        data.code === 'admin_sdk_unavailable' ||
        data.code === 'ordering_not_available'
      ) {
        setMessages((prev) => [
          ...prev,
          {
            id: `ord_unavail_${Date.now()}`,
            role: 'assistant',
            text: bn
              ? 'অনলাইন অর্ডার এখন সাময়িকভাবে অনুপলব্ধ। কোনো অর্ডার তৈরি হয়নি এবং কোনো টাকা কাটা হয়নি — অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।'
              : 'Ordering is temporarily unavailable right now. No order was placed and no payment was charged — please try again shortly.',
            timestamp: createTimeLabel(),
            isError: true,
          },
        ]);
        return;
      }

      if (!res.ok || !data.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: `ord_err_${Date.now()}`,
            role: 'assistant',
            text:
              data.error ||
              (bn
                ? 'দুঃখিত, অর্ডারটি কনফার্ম করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন বা সাপোর্টে যোগাযোগ করুন।'
                : 'Could not confirm order right now. Please try again or reach our support team.'),
            timestamp: createTimeLabel(),
            isError: true,
          },
        ]);
        return;
      }

      const confirmedOrderNum = String(data.orderNumber || '');
      setResumedDraft(null);
      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === msgId && m.orderSummary
            ? {
                ...m,
                orderSummary: {
                  ...m.orderSummary,
                  confirmed: true,
                  orderNumber: confirmedOrderNum,
                  confirmationToken: undefined,
                  orderState: 'order_created' as const,
                },
              }
            : m
        ),
        {
          id: `ord_ok_${Date.now()}`,
          role: 'assistant',
          text:
            data.message ||
            `ধন্যবাদ! আপনার অর্ডারটি সফলভাবে গ্রহণ করা হয়েছে। আমাদের টিম অর্ডারটি যাচাই করে আপনাকে ফোনে যোগাযোগ করবে। আপনার অর্ডার নম্বর: ${confirmedOrderNum}।`,
          timestamp: createTimeLabel(),
          actions: [
            {
              type: 'order_confirmed',
              labelEn: `Track ${confirmedOrderNum}`,
              labelBn: `অর্ডার ট্র্যাক করুন (${confirmedOrderNum})`,
              value: confirmedOrderNum,
              href: `/track?order=${encodeURIComponent(confirmedOrderNum)}`,
            },
          ],
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `ord_fail_${Date.now()}`,
          role: 'assistant',
          text: bn
            ? 'নেটওয়ার্ক সমস্যার কারণে অর্ডার কনফার্ম করা যায়নি। আবার চেষ্টা করুন।'
            : 'Network error while confirming order. Please try again.',
          timestamp: createTimeLabel(),
          isError: true,
        },
      ]);
    } finally {
      setConfirmingOrderMsgId(null);
    }
  };

  const handleEditOrder = (msgId: string) => {
    if (confirmingOrderMsgId || awaitingReply) return;
    setMessages((prev) => [
      ...prev.map((m) =>
        m.id === msgId && m.orderSummary
          ? {
              ...m,
              orderSummary: {
                ...m.orderSummary,
                confirmed: true,
                confirmationToken: undefined,
              },
            }
          : m
      ),
      {
        id: `edit_${Date.now()}`,
        role: 'assistant',
        text: bn
          ? 'অবশ্যই! আপনি অর্ডারের কোন তথ্যটি (ওজন, পরিমাণ, ফোন নম্বর, ঠিকানা বা পেমেন্ট মাধ্যম) পরিবর্তন করতে চান? আমাকে লিখে জানান।'
          : 'Of course! Which order detail would you like to update (weight, quantity, phone, address, or payment method)? Just type your change below.',
        timestamp: createTimeLabel(),
      },
    ]);
    setTimeout(() => inputRef.current?.focus(), 100);
  };

  const handleConfirmOrderManage = async (
    msgId: string,
    proposal: OrderManageProposalCard
  ) => {
    if (!proposal.actionToken || confirmingManageMsgId || awaitingReply) return;
    setConfirmingManageMsgId(msgId);
    try {
      const res = await fetch('/api/orders/manage', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify({
          actionToken: proposal.actionToken,
          sessionId,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        const errText =
          data.error ||
          (bn
            ? 'দুঃখিত, অর্ডার আপডেট নিশ্চিত করা যায়নি।'
            : 'Could not complete that order update right now.');
        setMessages((prev) => [
          ...prev.map((m) =>
            m.id === msgId && m.orderManageProposal
              ? {
                  ...m,
                  orderManageProposal: {
                    ...m.orderManageProposal,
                    status: 'failed' as const,
                    resultMessage: errText,
                  },
                }
              : m
          ),
          {
            id: `om_err_${Date.now()}`,
            role: 'assistant',
            text: errText,
            timestamp: createTimeLabel(),
            isError: true,
          },
        ]);
        return;
      }

      const okText =
        proposal.action === 'cancel'
          ? bn
            ? `আপনার অর্ডার ${proposal.orderNumber} সফলভাবে বাতিল করা হয়েছে।`
            : `Order ${proposal.orderNumber} has been cancelled as confirmed.`
          : bn
            ? `আপনার অর্ডার ${proposal.orderNumber}-এর ডেলিভারি ঠিকানা সফলভাবে হালনাগাদ হয়েছে।${typeof data.updatedTotalBdt === 'number' ? ` নতুন সর্বমোট: ৳${data.updatedTotalBdt}।` : ''}`
            : `Delivery address for order ${proposal.orderNumber} has been updated.${typeof data.updatedTotalBdt === 'number' ? ` Updated total: ৳${data.updatedTotalBdt}.` : ''}`;

      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === msgId && m.orderManageProposal
            ? {
                ...m,
                orderManageProposal: {
                  ...m.orderManageProposal,
                  status: 'confirmed' as const,
                  resultMessage: okText,
                },
              }
            : m
        ),
        {
          id: `om_ok_${Date.now()}`,
          role: 'assistant',
          text: okText,
          timestamp: createTimeLabel(),
          actions: [
            {
              type: 'track_order',
              labelEn: `Track ${proposal.orderNumber}`,
              labelBn: `অর্ডার ট্র্যাক করুন (${proposal.orderNumber})`,
              value: proposal.orderNumber,
              href: `/track?order=${encodeURIComponent(proposal.orderNumber)}`,
            },
          ],
        },
      ]);
    } catch {
      const netErr = bn
        ? 'নেটওয়ার্ক সমস্যার কারণে অর্ডার আপডেট সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'
        : 'Network error while applying order update. Please try again.';
      setMessages((prev) => [
        ...prev,
        {
          id: `om_net_${Date.now()}`,
          role: 'assistant',
          text: netErr,
          timestamp: createTimeLabel(),
          isError: true,
        },
      ]);
    } finally {
      setConfirmingManageMsgId(null);
    }
  };

  const handleDismissOrderManage = (msgId: string) => {
    if (confirmingManageMsgId) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.orderManageProposal
          ? {
              ...m,
              orderManageProposal: {
                ...m.orderManageProposal,
                status: 'dismissed' as const,
              },
            }
          : m
      )
    );
  };

  const handleSubmitFeedback = async (
    msgId: string,
    rating: 'up' | 'down',
    reason?: FeedbackReason
  ) => {
    const target = messages.find((m) => m.id === msgId);
    if (!target || target.role !== 'assistant' || target.feedback) return;

    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, feedback: rating, feedbackReason: reason || '' } : m
      )
    );

    try {
      await fetch('/api/chatbot/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'DeshiGeeStorefront',
        },
        body: JSON.stringify({
          sessionId,
          logId: target.logId || '',
          rating,
          reason: reason || '',
          userMessage: target.retryPrompt || '',
          assistantReply: target.text,
          lang,
          intent: target.diagnostics?.intent || 'general',
        }),
      });
    } catch {
      // keep optimistic UI state silently
    }
  };

  const handleClearChat = () => {
    stopTypingAnimation();
    stopAudioPlayback();
    audioCacheRef.current.clear();
    setTtsError('');
    setAwaitingReply(false);
    const prevSession = sessionId;
    setMessages([]);
    setRolloverNotice(false);
    setResumedDraft(null);
    setAiPaused(false);
    setActiveTicketId('');
    setAssignedAgentName('');
    setPendingEvidence(null);
    try {
      sessionStorage.removeItem(SCROLL_POS_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    const resetSession = async () => {
      const prevToken = sessionTokenRef.current;
      if (prevSession && prevSession !== 'dg_init') {
        await fetch(`/api/chat/session?sessionId=${encodeURIComponent(prevSession)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: {
            'x-requested-with': 'DeshiGeeStorefront',
            ...(prevToken ? { 'x-chat-session-token': prevToken } : {}),
          },
        }).catch(() => {
          // ignore cleanup error
        });
      }
      try {
        const bootRes = await fetch('/api/chat/session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'x-requested-with': 'DeshiGeeStorefront',
          },
          body: JSON.stringify({ forceNew: true }),
        });
        if (bootRes.ok) {
          const data = (await bootRes.json()) as { sessionId?: string; sessionToken?: string };
          if (data.sessionId) {
            setSessionId(data.sessionId);
            const nextToken = data.sessionToken || '';
            setSessionToken(nextToken);
            sessionTokenRef.current = nextToken;
            try {
              localStorage.removeItem(MESSAGES_STORAGE_KEY);
              sessionStorage.setItem(SESSION_STORAGE_KEY, data.sessionId);
              if (nextToken) {
                sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, nextToken);
              } else {
                sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
              }
              sessionStorage.removeItem(MESSAGES_STORAGE_KEY);
            } catch {
              // ignore storage failures
            }
            return;
          }
        }
      } catch {
        // fallback below
      }
      try {
        localStorage.removeItem(MESSAGES_STORAGE_KEY);
        sessionStorage.removeItem(MESSAGES_STORAGE_KEY);
      } catch {
        // ignore
      }
    };
    void resetSession();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ignore Enter that confirms an IME / phonetic-keyboard composition (common for Bangla input).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const displayName =
    bn && (!chatbotConfig.botName || chatbotConfig.botName.toLowerCase() === 'surmi')
      ? 'সুরমী'
      : chatbotConfig.botName || 'Surmi';

  const headerStatusText = awaitingReply
    ? bn
      ? 'আপনার প্রশ্নের উত্তর তৈরি করছি...'
      : 'Preparing your answer...'
    : chatbotConfig.maintenanceMode
      ? bn
        ? 'রক্ষণাবেক্ষণ চলছে'
        : 'Maintenance Mode'
      : ui.onlineStatus === 'offline'
        ? bn
          ? 'এখন অফলাইন · মেসেজ রেখে যান'
          : 'Currently offline'
        : ui.onlineStatus === 'away'
          ? bn
            ? 'কিছুক্ষণের মধ্যে ফিরছি'
            : 'Back shortly'
          : bn
            ? ui.assistantDescriptionBn
            : ui.assistantDescriptionEn;

  const panelPositionClass =
    ui.widgetPosition === 'bottom-left'
      ? 'sm:left-6 sm:bottom-6'
      : 'sm:right-6 sm:bottom-6';

  const windowAppearanceClass =
    ui.chatWindowStyle === 'crisp'
      ? 'sm:rounded-xl sm:border sm:border-[#D4CBB8] shadow-[0_14px_38px_rgba(20,35,26,0.16)]'
      : 'sm:rounded-2xl sm:border sm:border-[#E5DCCB] shadow-[0_18px_50px_rgba(21,91,59,0.2)]';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={displayName}
      data-testid="surmi-chat-panel"
      data-closing={closing ? 'true' : 'false'}
      data-window-style={ui.chatWindowStyle}
      style={{ backgroundColor: ui.backgroundColor }}
      className={`${
        closing ? 'surmi-panel-exit pointer-events-none' : 'surmi-panel-enter'
      } no-print isolate fixed inset-0 z-[55] flex h-dvh flex-col text-[#1E1710] sm:inset-auto ${panelPositionClass} sm:h-[540px] sm:max-h-[82dvh] sm:w-[375px] sm:overflow-clip ${windowAppearanceClass}`}
    >
      {/* Header */}
      <div
        style={{ backgroundColor: ui.primaryColor }}
        className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2.5 text-[#FAF7F2]"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <SurmiAvatar
            src={ui.avatarUrl}
            alt={displayName}
            size={44}
            onlineStatus={chatbotConfig.maintenanceMode ? 'away' : ui.onlineStatus}
            showOnlineIndicator={ui.showOnlineIndicator}
            state={headerAvatarState}
            animations={ui.animations}
            primaryColor={ui.primaryColor}
            accentColor={ui.accentColor}
          />
          <div className="min-w-0">
            {ui.showAssistantName && (
              <h2 className="truncate font-display text-[15.5px] font-semibold leading-tight text-[#FAF7F2]">
                {displayName}
              </h2>
            )}
            <p
              className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-[#FAF7F2]/85"
              role="status"
              aria-live="polite"
            >
              <span className="truncate">{headerStatusText}</span>
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setLang((l) => (l === 'en' ? 'bn' : 'en'))}
            aria-label={lang === 'en' ? 'Switch to Bangla' : 'Switch to English'}
            className="min-h-[40px] min-w-[40px] rounded-lg border border-white/20 px-2 py-1 text-[11.5px] font-semibold text-[#FAF7F2] transition-colors hover:bg-white/15"
          >
            {lang === 'en' ? 'বাংলা' : 'EN'}
          </button>
          <button
            type="button"
            onClick={handleClearChat}
            title={bn ? 'নতুন চ্যাট শুরু করুন' : 'Clear conversation'}
            aria-label={bn ? 'চ্যাট পরিষ্কার করুন' : 'Clear conversation'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#FAF7F2]/80 transition-colors hover:bg-white/15 hover:text-[#FAF7F2]"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onMinimize}
            title={bn ? 'মিনিমাইজ' : 'Minimize'}
            aria-label={bn ? 'মিনিমাইজ' : 'Minimize'}
            className="hidden h-10 w-10 items-center justify-center rounded-lg text-[#FAF7F2]/80 transition-colors hover:bg-white/15 hover:text-[#FAF7F2] sm:inline-flex"
          >
            <Minimize2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={bn ? 'চ্যাট বন্ধ করুন' : 'Close chat'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#FAF7F2]/80 transition-colors hover:bg-white/15 hover:text-[#FAF7F2]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Conversation Area */}
      <div
        ref={scrollContainerRef}
        aria-live="polite"
        onScroll={(e) => {
          try {
            sessionStorage.setItem(
              SCROLL_POS_STORAGE_KEY,
              String(Math.round(e.currentTarget.scrollTop))
            );
          } catch {
            // ignore storage errors
          }
        }}
        style={{ backgroundColor: ui.backgroundColor }}
        className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-3.5 py-3.5"
      >
        <div className="rounded-2xl rounded-tl-sm border border-[#E7DFD2] bg-white p-3 text-[12.5px] leading-relaxed text-[#1E1710] shadow-[0_2px_8px_rgba(30,23,16,0.04)]">
          <p>{welcomeMessage}</p>
        </div>

        {resumedDraft && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[rgba(180,123,43,0.35)] bg-white px-3 py-2 text-[11px] text-[#1E1710]">
            <span>
              {bn ? 'সংরক্ষিত অর্ডার খসড়া পাওয়া গেছে: ' : 'Active order draft restored: '}
              {[
                resumedDraft.qty500g ? `500g×${resumedDraft.qty500g}` : '',
                resumedDraft.qty1kg ? `1kg×${resumedDraft.qty1kg}` : '',
              ]
                .filter(Boolean)
                .join(' + ') ||
                `${resumedDraft.weight || 'Jar'}${resumedDraft.qty ? ` × ${resumedDraft.qty}` : ''}`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  sendMessage(
                    bn ? 'আমার অর্ডারটা সম্পূর্ণ করতে চাই' : 'Continue my order draft'
                  )
                }
                className="font-semibold text-[#8A5A17] hover:underline"
              >
                {bn ? 'চালিয়ে যান' : 'Continue'}
              </button>
              <button
                type="button"
                onClick={() => setResumedDraft(null)}
                className="text-[#635647] hover:text-[#1E1710]"
              >
                {bn ? 'লুকান' : 'Dismiss'}
              </button>
            </div>
          </div>
        )}

        {messages.length === 0 && quickQuestions.length > 0 && (
          <div className="space-y-1.5" data-testid="surmi-suggested-questions">
            <p className="text-[11px] font-medium text-[#635647]">
              {bn ? 'সহজে জিজ্ঞাসা করুন:' : 'Quick questions:'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {quickQuestions.map((q, idx) => (
                <button
                  key={`${q}_${idx}`}
                  type="button"
                  onClick={() => sendMessage(q)}
                  className="min-h-[38px] rounded-xl border border-[#DFD4C0] bg-white px-3 py-1.5 text-left text-[12px] font-medium text-[#1E1710] shadow-[0_1px_2px_rgba(30,23,16,0.03)] transition-colors hover:border-[#B47B2B] hover:bg-[#FFF9EE]"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <ChatMessageBubble
            key={msg.id}
            msg={msg}
            lang={lang}
            botName={displayName}
            avatarUrl={ui.avatarUrl}
            primaryColor={ui.primaryColor}
            accentColor={ui.accentColor}
            showAssistantName={ui.showAssistantName}
            isLatestAssistant={msg.id === latestAssistantId}
            onRetry={(prompt) => sendMessage(prompt, true)}
            onConfirmOrder={handleConfirmOrder}
            onEditOrder={(id) => handleEditOrder(id)}
            confirmingOrderMsgId={confirmingOrderMsgId}
            onConfirmOrderManage={handleConfirmOrderManage}
            onDismissOrderManage={handleDismissOrderManage}
            confirmingManageMsgId={confirmingManageMsgId}
            onNavigateTrack={onNavigateTrack}
            onSelectProductVariant={(weight) =>
              sendMessage(bn ? `${weight} জার অর্ডার করতে চাই` : `I want to order ${weight} jar`)
            }
            onSuggestedReply={(q) => sendMessage(q)}
            onSubmitFeedback={handleSubmitFeedback}
            onSpeakMessage={
              chatbotConfig.enableVoiceFeatures === true ? handleSpeakMessage : undefined
            }
            speakingMsgId={speakingMsgId}
            loadingAudioMsgId={loadingAudioMsgId}
          />
        ))}

        {ttsError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
            <span>{ttsError}</span>
            <button
              type="button"
              onClick={() => setTtsError('')}
              className="shrink-0 font-semibold text-amber-900 hover:underline"
            >
              {bn ? 'বন্ধ' : 'Dismiss'}
            </button>
          </div>
        )}

        {rolloverNotice && (
          <div className="rounded-xl border border-[rgba(180,123,43,0.28)] bg-white/80 px-3 py-2 text-[11px] text-[#635647]">
            {bn
              ? 'দ্রুত ও নির্ভুল উত্তরের জন্য একটি নতুন ধারাবাহিক সেশন চালু হয়েছে — আপনি নিশ্চিন্তে কথা চালিয়ে যেতে পারেন।'
              : 'Continuing in a fresh seamless session to keep responses fast — please keep chatting.'}
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Human Agent Ownership Banner */}
      {aiPaused && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-emerald-200 bg-emerald-50 px-4 py-2 text-[11px] font-medium text-emerald-950">
          <div className="flex items-center gap-2 min-w-0">
            <Headset className="h-3.5 w-3.5 shrink-0 text-emerald-800" />
            <span className="truncate">
              {bn
                ? `মানব প্রতিনিধি (${assignedAgentName || 'Desi Ghee Support'}) সাপোর্ট দিচ্ছেন · AI বিরতিতে`
                : `Human agent (${assignedAgentName || 'Desi Ghee Support'}) active · AI paused`}
            </span>
          </div>
          {activeTicketId && (
            <span className="shrink-0 font-mono text-[10px] font-semibold text-emerald-800">
              {activeTicketId}
            </span>
          )}
        </div>
      )}

      {/* Input Composer */}
      <div className="shrink-0 border-t border-[#E5DCCB] bg-white px-3 pt-2.5 pb-[max(0.65rem,env(safe-area-inset-bottom))]">
        {(pendingEvidence || evidenceError) && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-[rgba(180,123,43,0.3)] bg-[#FAF7F2] px-2.5 py-1.5 text-[11px]">
            {evidenceError ? (
              <span className="text-red-700">{evidenceError}</span>
            ) : (
              <span className="truncate font-medium text-[#1E1710]">
                {bn ? 'ছবি সংযুক্ত:' : 'Attached:'}{' '}
                <span className="font-mono text-[#8A5A17]">{pendingEvidence?.filename}</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setPendingEvidence(null);
                setEvidenceError('');
              }}
              aria-label={bn ? 'ছবি সরান' : 'Remove attachment'}
              className="shrink-0 text-[#635647] hover:text-[#1E1710]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              handleEvidenceFileSelected(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploadingEvidence || awaitingReply}
            onClick={() => fileInputRef.current?.click()}
            title={bn ? 'জার/পেমেন্ট ছবি সংযুক্ত করুন' : 'Attach damaged jar or payment photo'}
            aria-label={bn ? 'ছবি সংযুক্ত করুন' : 'Attach photo'}
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border border-[#E5DCCB] bg-[#FAF7F2] text-[#635647] transition-colors hover:border-[#B47B2B] hover:text-[#1E1710] disabled:opacity-45"
          >
            {uploadingEvidence ? (
              <Loader2 className="h-4 w-4 animate-spin text-[#B47B2B]" />
            ) : (
              <ImagePlus className="h-4 w-4" />
            )}
          </button>
          {chatbotConfig.enableVoiceFeatures === true && speechSupported && (
            <button
              type="button"
              disabled={awaitingReply}
              onClick={toggleVoiceDictation}
              title={
                isListening
                  ? bn
                    ? 'ভয়েস ইনপুট বন্ধ করুন'
                    : 'Stop voice dictation'
                  : bn
                    ? 'বাংলা বা ইংরেজিতে ভয়েসে লিখুন'
                    : 'Speak in Bangla or English'
              }
              aria-label={
                isListening
                  ? bn
                    ? 'ভয়েস ইনপুট বন্ধ করুন'
                    : 'Stop voice dictation'
                  : bn
                    ? 'ভয়েস ইনপুট শুরু করুন'
                    : 'Start voice dictation'
              }
              className={`inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border transition-colors disabled:opacity-45 ${
                isListening
                  ? 'border-red-500 bg-red-50 text-red-700'
                  : 'border-[#E5DCCB] bg-[#FAF7F2] text-[#635647] hover:border-[#B47B2B] hover:text-[#1E1710]'
              }`}
            >
              {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) =>
              setInput(e.target.value.slice(0, CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS))
            }
            onKeyDown={handleKeyDown}
            maxLength={CHATBOT_BUILD_CONFIG.MAX_MESSAGE_CHARS}
            placeholder={bn ? 'আপনার প্রশ্ন লিখুন...' : 'Type your question...'}
            className="max-h-28 min-h-[44px] flex-1 resize-none rounded-xl border border-[#DFD4C0] bg-[#FAF7F2] px-3 py-2.5 text-base sm:text-[13.5px] text-[#1E1710] placeholder:text-[#635647]/70 focus:border-[#155B3B] focus:bg-white focus:outline-none focus-visible:outline-none focus:ring-2 focus:ring-[#155B3B]/20 disabled:opacity-50"
          />
          <button
            type="button"
            disabled={
              (!input.trim() && !pendingEvidence) ||
              awaitingReply ||
              Boolean(confirmingOrderMsgId)
            }
            onClick={() => sendMessage(input || (bn ? 'ছবি সংযুক্ত করেছি' : 'Attached evidence photo'))}
            aria-label={bn ? 'মেসেজ পাঠান' : 'Send message'}
            style={{ backgroundColor: ui.accentColor }}
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl text-[#FFFDF9] shadow-xs transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {awaitingReply ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
        <p className="mt-1.5 text-center text-[10px] text-[#635647]">
          {bn
            ? 'তথ্য শুধু ডেলিভারি যাচাইয়ের জন্য ব্যবহৃত হয় · কখনোই PIN/OTP দেবেন না।'
            : 'Details used only for delivery verification · Never share PIN or OTP.'}
        </p>
      </div>
    </div>
  );
}
