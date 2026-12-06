'use client';

import { useState } from 'react';
import {
  DEFAULT_SURMI_AVATAR_URL,
  type AssistantAnimationsConfig,
  type AssistantOnlineStatus,
} from '../../lib/chatbot/assistantConfig';

export type SurmiAvatarState = 'idle' | 'greeting' | 'thinking' | 'speaking' | 'notify';

export interface SurmiAvatarProps {
  src?: string;
  alt: string;
  size?: number;
  onlineStatus?: AssistantOnlineStatus;
  showOnlineIndicator?: boolean;
  state?: SurmiAvatarState;
  animations?: AssistantAnimationsConfig;
  primaryColor?: string;
  accentColor?: string;
  className?: string;
}

const STATUS_DOT_COLOR: Record<AssistantOnlineStatus, string> = {
  online: '#16A34A',
  away: '#D97706',
  offline: '#9CA3AF',
};

export function SurmiAvatar({
  src,
  alt,
  size = 56,
  onlineStatus = 'online',
  showOnlineIndicator = true,
  state = 'idle',
  animations,
  primaryColor = '#155B3B',
  accentColor = '#B47B2B',
  className = '',
}: SurmiAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const resolvedSrc = !imgFailed && src ? src : DEFAULT_SURMI_AVATAR_URL;

  const animEnabled = animations ? animations.enabled : true;
  const isNormal = animations?.intensity === 'normal';

  const canGreet = animEnabled && (animations ? animations.greeting : true);
  const canThink = animEnabled && (animations ? animations.thinking : true);
  const canSpeak = animEnabled && (animations ? animations.speaking : true);
  const canNotify = animEnabled && (animations ? animations.notification : true);
  const canIdle = animEnabled && (animations ? animations.idle : true);

  let animClass = '';
  let showRing = false;

  if (state === 'thinking' && canThink) {
    animClass = 'surmi-anim-think';
    showRing = true;
  } else if (state === 'speaking' && canSpeak) {
    animClass = 'surmi-anim-speak';
    showRing = true;
  } else if (state === 'greeting' && canGreet) {
    animClass = 'surmi-anim-greet';
  } else if (state === 'notify' && canNotify) {
    animClass = 'surmi-anim-notify';
  } else if (state === 'idle' && canIdle) {
    animClass = isNormal ? 'surmi-anim-idle-normal' : 'surmi-anim-idle';
  }

  const showWaveBadge = state === 'greeting' && canGreet && size >= 42;
  const showThinkingBadge = state === 'thinking' && canThink;
  const showSpeakingBadge = state === 'speaking' && canSpeak;

  const dotSize = Math.max(9, Math.round(size * 0.22));
  const ringBorderColor = state === 'speaking' ? accentColor : primaryColor;

  return (
    <span
      data-avatar-state={state}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full select-none ${animClass} ${className}`}
      style={{ width: size, height: size }}
    >
      {showRing && (
        <span
          aria-hidden="true"
          className="surmi-ring-pulse pointer-events-none absolute inset-0 rounded-full"
          style={{ border: `2px solid ${ringBorderColor}` }}
        />
      )}

      <span
        className="relative flex h-full w-full overflow-hidden rounded-full bg-[#FAF7F2] shadow-[0_6px_18px_rgba(21,91,59,0.22)] transition-transform duration-200 group-hover:scale-[1.04]"
        style={{
          border: `2px solid ${accentColor}`,
        }}
      >
        {!imgFailed ? (
          <img
            src={resolvedSrc}
            alt={alt}
            width={size}
            height={size}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => {
              setImgFailed(true);
            }}
            className="h-full w-full object-cover object-top"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex h-full w-full items-center justify-center font-display text-sm font-bold text-[#FAF7F2]"
            style={{ backgroundColor: primaryColor }}
          >
            সু
          </span>
        )}
      </span>

      {/* Expressive Greeting Wave Gesture Badge */}
      {showWaveBadge && (
        <span
          aria-hidden="true"
          data-testid="surmi-wave-badge"
          className="pointer-events-none absolute -top-1 -left-1 inline-flex h-[22px] w-[22px] items-center justify-center rounded-full border border-[#E5DCCB] bg-[#FAF7F2] shadow-[0_3px_10px_rgba(30,23,16,0.16)]"
        >
          <svg
            viewBox="0 0 24 24"
            className="surmi-wave-hand h-3.5 w-3.5"
            fill="none"
            stroke={accentColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 11V6a2 2 0 0 0-4 0v4" />
            <path d="M14 10V4a2 2 0 0 0-4 0v6" />
            <path d="M10 10.5V5a2 2 0 0 0-4 0v9" />
            <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
          </svg>
        </span>
      )}

      {/* Expressive Thinking Dots Badge */}
      {showThinkingBadge && (
        <span
          aria-hidden="true"
          data-testid="surmi-thinking-badge"
          className="pointer-events-none absolute -top-1 -right-1 inline-flex items-center gap-[2px] rounded-full border border-[#E5DCCB] bg-[#FAF7F2] px-1.5 py-[3px] shadow-xs"
        >
          <span
            className="dg-typing-dot h-1 w-1 rounded-full"
            style={{ backgroundColor: primaryColor }}
          />
          <span
            className="dg-typing-dot dg-typing-dot-2 h-1 w-1 rounded-full"
            style={{ backgroundColor: primaryColor }}
          />
          <span
            className="dg-typing-dot dg-typing-dot-3 h-1 w-1 rounded-full"
            style={{ backgroundColor: primaryColor }}
          />
        </span>
      )}

      {/* Expressive Speaking Voice-Wave Badge */}
      {showSpeakingBadge && (
        <span
          aria-hidden="true"
          data-testid="surmi-speaking-badge"
          className="pointer-events-none absolute -bottom-0.5 -left-1 inline-flex h-[16px] items-end gap-[2px] rounded-full border border-[#E5DCCB] bg-[#FAF7F2] px-1.5 py-[3px] shadow-xs"
        >
          <span
            className="surmi-speak-bar-1 h-2 w-[2px] rounded-full"
            style={{ backgroundColor: accentColor }}
          />
          <span
            className="surmi-speak-bar-2 h-2.5 w-[2px] rounded-full"
            style={{ backgroundColor: primaryColor }}
          />
          <span
            className="surmi-speak-bar-3 h-2 w-[2px] rounded-full"
            style={{ backgroundColor: accentColor }}
          />
        </span>
      )}

      {showOnlineIndicator && (
        <span
          aria-hidden="true"
          className="absolute right-0 bottom-0 rounded-full border-2 border-[#FAF7F2] shadow-xs"
          style={{
            width: dotSize,
            height: dotSize,
            backgroundColor: STATUS_DOT_COLOR[onlineStatus] || STATUS_DOT_COLOR.online,
          }}
        />
      )}
    </span>
  );
}
