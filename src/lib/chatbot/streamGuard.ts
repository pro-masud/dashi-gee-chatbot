import { convertBanglaDigitsToEnglish } from './domain-guard';

export interface SafeStreamDeltaResult {
  delta: string;
  nextFlushedLen: number;
  hold: boolean;
}

const STREAM_HARD_HOLD_RX =
  /(?:\b(?:a2|organic|bsti|lab[\s-]?(?:test|tested|verified)|certified|cures?|treats?|heals?|diagnose|diabetes|cancer|100\s*%)\b|(?:অর্গানিক|ডায়াবেটিস|ডায়েবেটিস|ক্যান্সার|রোগ\s*সার|১০০\s*%|বিএসটিআই|ল্যাব[\s-]*(?:টেস্ট|ভেরিফাইড|পরীক্ষিত)|সার্টিফাইড)|(?:\+?88)?01[3-9]\d{8}\b|<script|GEMINI_API_KEY|ORDER_TOKEN_SECRET|AIzaSy|PROTECTED\s+CORE|SANDBOXED\s+ADMIN|buildSystemPrompt)/i;

const MONETARY_PATTERNS: RegExp[] = [
  /৳\s*([0-9][0-9,]*)/gi,
  /([0-9][0-9,]*)\s*(?:টাকা|taka|bdt|\btk\b)/gi,
  /\b(?:bdt|tk)\.?\s*([0-9][0-9,]*)/gi,
];

const SAFE_DELIMITER_RX = /[\s।.,!?;:\n—–)]/;

const TRAILING_CURRENCY_PREFIX_RX = /(?:৳|\btk\.?|\bbdt|\blab|\b100)\s*$/i;
const TRAILING_BARE_NUMBER_RX = /(?:^|[\s(])([0-9][0-9,]{2,})\s*$/;

function extractMonetaryNumbers(normalizedText: string): number[] {
  const nums: number[] = [];
  for (const pattern of MONETARY_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(normalizedText)) !== null) {
      const parsed = Number.parseInt(match[1].replace(/,/g, ''), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        nums.push(parsed);
      }
    }
  }
  return nums;
}

function findLastSafeBoundary(text: string, minIndex: number): number {
  for (let i = text.length - 1; i >= minIndex; i -= 1) {
    if (SAFE_DELIMITER_RX.test(text[i])) {
      return i + 1;
    }
  }
  return minIndex;
}

/**
 * Computes the largest safe-to-stream delta from the accumulated Gemini output.
 * Holds back unapproved claims, secret/PII leaks, and unverified monetary amounts
 * while allowing verified prices, weights (250g/500g/1kg), and normal Bangla/English
 * prose to stream immediately at word/punctuation boundaries.
 */
export function extractSafeStreamDelta(
  accumulated: string,
  flushedLen: number,
  verifiedAmounts: ReadonlySet<number>
): SafeStreamDeltaResult {
  if (!accumulated || flushedLen >= accumulated.length) {
    return { delta: '', nextFlushedLen: flushedLen, hold: false };
  }

  const normalizedAll = convertBanglaDigitsToEnglish(accumulated);
  if (STREAM_HARD_HOLD_RX.test(normalizedAll)) {
    return { delta: '', nextFlushedLen: flushedLen, hold: true };
  }

  // Check any complete monetary amounts already present anywhere in accumulated text
  const allMonetary = extractMonetaryNumbers(normalizedAll);
  for (const amount of allMonetary) {
    if (!verifiedAmounts.has(amount)) {
      return { delta: '', nextFlushedLen: flushedLen, hold: true };
    }
  }

  // Flush only up to the last completed word/punctuation boundary so partial tokens stay buffered
  let safeEnd = findLastSafeBoundary(accumulated, flushedLen);
  if (safeEnd <= flushedLen) {
    return { delta: '', nextFlushedLen: flushedLen, hold: false };
  }

  // If the boundary ends right after a currency symbol/prefix (e.g. "৳ ") or an unverified
  // 3+ digit bare number (e.g. "9999 " before "টাকা" arrives), back off before that token.
  const candidateSlice = accumulated.slice(flushedLen, safeEnd);
  const normalizedCandidate = convertBanglaDigitsToEnglish(candidateSlice);

  if (TRAILING_CURRENCY_PREFIX_RX.test(normalizedCandidate)) {
    const trimmedBack = candidateSlice.replace(/(?:৳|\btk\.?|\bbdt|\blab|\b100)\s*$/i, '');
    safeEnd = flushedLen + trimmedBack.length;
  } else {
    const bareNumMatch = TRAILING_BARE_NUMBER_RX.exec(normalizedCandidate);
    if (bareNumMatch) {
      const bareNum = Number.parseInt(bareNumMatch[1].replace(/,/g, ''), 10);
      if (Number.isFinite(bareNum) && bareNum > 0 && !verifiedAmounts.has(bareNum)) {
        safeEnd = flushedLen + bareNumMatch.index;
      }
    }
  }

  if (safeEnd <= flushedLen) {
    return { delta: '', nextFlushedLen: flushedLen, hold: false };
  }

  return {
    delta: accumulated.slice(flushedLen, safeEnd),
    nextFlushedLen: safeEnd,
    hold: false,
  };
}
