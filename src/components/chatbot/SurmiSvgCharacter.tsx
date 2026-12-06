'use client';

import type { SurmiAvatarState } from './SurmiAvatar';

export interface SurmiSvgCharacterProps {
  state: SurmiAvatarState;
  animationsEnabled: boolean;
  primaryColor?: string;
  accentColor?: string;
}

/**
 * Custom illustrated SVG female Bangladeshi shopping assistant (Surmi)
 * styled after the original portrait (sleek parted dark hair, warm almond eyes,
 * mandarin-collar emerald kurti with twin golden vertical trims) with
 * independently animatable facial expressions, blinking, speaking, and waving.
 */
export function SurmiSvgCharacter({
  state,
  animationsEnabled,
  primaryColor = '#155B3B',
  accentColor = '#B47B2B',
}: SurmiSvgCharacterProps) {
  const isSpeaking = state === 'speaking';
  const isThinking = state === 'thinking';
  const isWinking = state === 'wink';
  const isGreeting = state === 'greeting';
  const isCelebrating = state === 'celebrate';
  const isCheering = state === 'cheer';
  const isHeadTilt = state === 'headtilt';
  const isListening = state === 'listening';
  const isCurious = isThinking || isListening || state === 'peek';
  const isOpenSmile =
    isCheering || isCelebrating || isWinking || isGreeting || state === 'sparkle';

  const headAnimClass = !animationsEnabled
    ? ''
    : isHeadTilt
      ? 'surmi-svg-head-tilt'
      : isListening
        ? 'surmi-svg-head-listen'
        : isCheering || isCelebrating || isSpeaking
          ? 'surmi-svg-head-nod'
          : '';

  const browAnimClass = animationsEnabled && isCurious ? 'surmi-svg-brows-curious' : '';
  const eyeLeftClass = animationsEnabled ? 'surmi-svg-eye' : '';
  const eyeRightClass = !animationsEnabled
    ? ''
    : isWinking
      ? 'surmi-svg-eye-wink'
      : 'surmi-svg-eye';

  const showWaveArm = isGreeting || isCelebrating;

  return (
    <svg
      viewBox="0 0 100 100"
      className="h-full w-full"
      role="img"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="surmiBgGrad" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stopColor="#FFFDF8" />
          <stop offset="70%" stopColor="#FBF3E2" />
          <stop offset="100%" stopColor="#F3E4C8" />
        </radialGradient>
        <linearGradient id="surmiSkinGrad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#E6B28A" />
          <stop offset="65%" stopColor="#DCA177" />
          <stop offset="100%" stopColor="#CC8D62" />
        </linearGradient>
        <linearGradient id="surmiHairGrad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#2B1F1B" />
          <stop offset="100%" stopColor="#16100E" />
        </linearGradient>
        <linearGradient id="surmiKurtiGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={primaryColor} />
          <stop offset="100%" stopColor="#0E422A" />
        </linearGradient>
      </defs>

      {/* Soft warm ivory radial background */}
      <rect width="100" height="100" fill="url(#surmiBgGrad)" />

      {/* Subtle golden sparkles when celebrating or sparkling */}
      {(isCelebrating || state === 'sparkle') && (
        <g fill={accentColor} opacity="0.9">
          <path d="M17 20 L18.8 25 L23.8 26.8 L18.8 28.6 L17 33.6 L15.2 28.6 L10.2 26.8 L15.2 25 Z" />
          <path d="M83 18 L84.3 22 L88.3 23.3 L84.3 24.6 L83 28.6 L81.7 24.6 L77.7 23.3 L81.7 22 Z" />
        </g>
      )}

      {/* Shoulders & emerald mandarin-collar kurti with twin vertical golden trims */}
      <g>
        {/* Kurti torso */}
        <path
          d="M17 102 C19 80, 31 72, 50 72 C69 72, 81 80, 83 102 Z"
          fill="url(#surmiKurtiGrad)"
        />
        {/* Subtle shoulder shading */}
        <path
          d="M23 102 C25 85, 34 77, 43 75 L43 102 Z"
          fill="#0B3521"
          opacity="0.22"
        />
        {/* Neck */}
        <path d="M43.5 60 L56.5 60 L57 74 C53 77, 47 77, 43 74 Z" fill="#D2956B" />
        {/* Neck shadow under chin */}
        <path d="M44 62 Q50 67 56 62 L56 66 Q50 70 44 66 Z" fill="#B5754C" opacity="0.45" />

        {/* Mandarin stand-up collar */}
        <path
          d="M41.5 70 C43 76, 57 76, 58.5 70 L57.5 75.5 C53 80, 47 80, 42.5 75.5 Z"
          fill={primaryColor}
          stroke="#0C3824"
          strokeWidth="0.6"
        />
        {/* Golden collar edge */}
        <path
          d="M42.2 70.5 Q50 76.8 57.8 70.5"
          fill="none"
          stroke={accentColor}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        {/* Twin vertical golden embroidered placket lines (matching original kurti) */}
        <line
          x1="46.2"
          y1="76.5"
          x2="44.2"
          y2="101"
          stroke={accentColor}
          strokeWidth="1.25"
          strokeDasharray="1.8 1.2"
          strokeLinecap="round"
          opacity="0.92"
        />
        <line
          x1="53.8"
          y1="76.5"
          x2="55.8"
          y2="101"
          stroke={accentColor}
          strokeWidth="1.25"
          strokeDasharray="1.8 1.2"
          strokeLinecap="round"
          opacity="0.92"
        />
        <line
          x1="50"
          y1="77.5"
          x2="50"
          y2="101"
          stroke="#0A301E"
          strokeWidth="0.9"
          opacity="0.55"
        />
      </g>

      {/* Waving hand (visible in greeting & celebrate states) */}
      {showWaveArm && (
        <g className={animationsEnabled ? 'surmi-svg-arm-wave' : ''}>
          <path
            d="M21 86 C15 77, 14 66, 18 57"
            fill="none"
            stroke={primaryColor}
            strokeWidth="7.2"
            strokeLinecap="round"
          />
          <path
            d="M17 61 L20 58"
            stroke={accentColor}
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <circle cx="18.5" cy="54.5" r="4.6" fill="url(#surmiSkinGrad)" />
          <path
            d="M15.4 52.2 L14.2 47.6 M18.2 51 L17.9 46.2 M21 52 L21.7 47.4"
            stroke="#D69970"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </g>
      )}

      {/* Head group (tilts, listens, nods) */}
      <g className={headAnimClass}>
        {/* Back hair / neat low hair silhouette */}
        <ellipse cx="50" cy="41" rx="21.5" ry="23.5" fill="url(#surmiHairGrad)" />
        <path
          d="M30 46 C28 57, 33 64, 39 65 L61 65 C67 64, 72 57, 70 46 Z"
          fill="#17110F"
        />

        {/* Neat ears tucked behind hair */}
        <ellipse cx="32.2" cy="46.5" rx="2.7" ry="4.4" fill="#D5966C" />
        <ellipse cx="67.8" cy="46.5" rx="2.7" ry="4.4" fill="#D5966C" />
        <circle cx="32.2" cy="50.4" r="1.25" fill={accentColor} />
        <circle cx="67.8" cy="50.4" r="1.25" fill={accentColor} />

        {/* Graceful oval South Asian face */}
        <path
          d="M32.5 39.5 C32.5 25, 67.5 25, 67.5 39.5 C67.5 54, 59.5 64.5, 50 65.2 C40.5 64.5, 32.5 54, 32.5 39.5 Z"
          fill="url(#surmiSkinGrad)"
        />

        {/* Sleek parted hair framing forehead (matching original portrait) */}
        <path
          d="M31.2 43 C30.5 24, 44 17.5, 52 18.2 C62 18.8, 69.5 26, 68.8 43 C66.2 33.5, 58.5 27.5, 48.5 28.5 C43.5 29, 35.5 33.5, 31.2 43 Z"
          fill="url(#surmiHairGrad)"
        />
        {/* Subtle hair shine */}
        <path
          d="M38 25.5 Q47 21.5 57 24.2"
          fill="none"
          stroke="#4A3831"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.6"
        />

        {/* Soft natural cheek blush */}
        <ellipse cx="39" cy="49.5" rx="3.8" ry="1.8" fill="#DF7D64" opacity="0.22" />
        <ellipse cx="61" cy="49.5" rx="3.8" ry="1.8" fill="#DF7D64" opacity="0.22" />

        {/* Natural curved eyebrows */}
        <g className={browAnimClass}>
          <path
            d="M37 38.6 Q41.2 36.6 45.4 38.4"
            fill="none"
            stroke="#221815"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M54.6 38.4 Q58.8 36.6 63 38.6"
            fill="none"
            stroke="#221815"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </g>

        {/* Warm almond eyes with sclera, dark iris, lash line, and white catchlight */}
        <g>
          <g className={eyeLeftClass}>
            <ellipse cx="41.4" cy="43.2" rx="3.5" ry="2.4" fill="#FFFDF9" />
            <circle cx="41.6" cy="43.2" r="1.95" fill="#221612" />
            <circle cx="42.2" cy="42.5" r="0.65" fill="#FFFFFF" />
            <path
              d="M37.7 42.6 Q41.4 40.2 45.1 42.7"
              fill="none"
              stroke="#1C1310"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </g>
          <g className={eyeRightClass}>
            <ellipse cx="58.6" cy="43.2" rx="3.5" ry="2.4" fill="#FFFDF9" />
            <circle cx="58.4" cy="43.2" r="1.95" fill="#221612" />
            <circle cx="59.0" cy="42.5" r="0.65" fill="#FFFFFF" />
            <path
              d="M54.9 42.7 Q58.6 40.2 62.3 42.6"
              fill="none"
              stroke="#1C1310"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </g>
        </g>

        {/* Subtle nose contour */}
        <path
          d="M50 43.2 L49.6 49.4 Q50.5 50.6 51.6 49.8"
          fill="none"
          stroke="#B97850"
          strokeWidth="1.15"
          strokeLinecap="round"
        />

        {/* Expressive lips & smile */}
        {isSpeaking ? (
          <ellipse
            cx="50"
            cy="55.8"
            rx="4.2"
            ry="2.6"
            fill="#9B453F"
            className={animationsEnabled ? 'surmi-svg-mouth-speak' : ''}
          />
        ) : isThinking ? (
          <path
            d="M46.2 55.6 Q50 54.6 53.8 55.6"
            fill="none"
            stroke="#9C4B44"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        ) : isOpenSmile ? (
          <g>
            <path
              d="M43.8 54.2 Q50 60.4 56.2 54.2 Z"
              fill="#9B453F"
              stroke="#8B3D37"
              strokeWidth="0.7"
            />
            <path d="M45.4 54.8 Q50 57.1 54.6 54.8 Z" fill="#FFFDF9" />
          </g>
        ) : (
          <path
            d="M44.2 54.6 Q50 58.6 55.8 54.6"
            fill="none"
            stroke="#A44D46"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        )}
      </g>
    </svg>
  );
}
