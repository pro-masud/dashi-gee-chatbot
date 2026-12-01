export const TYPING_FRAME_INTERVAL_MS = 26;

type GraphemeSegmenterLike = {
  segment(input: string): Iterable<{ segment: string }>;
};

let cachedSegmenter: GraphemeSegmenterLike | null | undefined;

function getGraphemeSegmenter(): GraphemeSegmenterLike | null {
  if (cachedSegmenter !== undefined) {
    return cachedSegmenter;
  }
  try {
    const IntlWithSegmenter = Intl as typeof Intl & {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity: 'grapheme' | 'word' | 'sentence' }
      ) => GraphemeSegmenterLike;
    };
    if (typeof IntlWithSegmenter?.Segmenter === 'function') {
      cachedSegmenter = new IntlWithSegmenter.Segmenter('bn', { granularity: 'grapheme' });
      return cachedSegmenter;
    }
  } catch {
    // Fallback to Array.from below
  }
  cachedSegmenter = null;
  return null;
}

/**
 * Splits text into user-perceived grapheme clusters so Bangla vowel signs (কার)
 * and conjuncts (যুক্তবর্ণ) are never sliced mid-cluster during typing animation.
 */
export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  const segmenter = getGraphemeSegmenter();
  if (segmenter) {
    const out: string[] = [];
    for (const seg of segmenter.segment(text)) {
      out.push(seg.segment);
    }
    return out;
  }
  return Array.from(text);
}

/**
 * Computes how many grapheme clusters to reveal on the next animation tick.
 * Keeps pacing smooth and readable while streaming, and catches up smoothly
 * on larger bursts or once the server stream has completed.
 */
export function computeTypingStepChars(
  backlogGraphemes: number,
  streamEnded: boolean
): number {
  if (backlogGraphemes <= 0) return 0;

  if (!streamEnded) {
    if (backlogGraphemes <= 14) return 1;
    if (backlogGraphemes <= 36) return 2;
    if (backlogGraphemes <= 80) return 4;
    if (backlogGraphemes <= 160) return 6;
    return Math.min(18, Math.ceil(backlogGraphemes / 16));
  }

  if (backlogGraphemes <= 12) return 2;
  if (backlogGraphemes <= 40) return 3;
  if (backlogGraphemes <= 100) return 5;
  if (backlogGraphemes <= 200) return 8;
  return Math.min(24, Math.ceil(backlogGraphemes / 14));
}
