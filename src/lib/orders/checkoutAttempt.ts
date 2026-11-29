// One id per distinct checkout attempt. Retrying an unchanged order reuses the id, so the
// server can answer with the order it already saved instead of failing or saving it twice.
// Kept in sessionStorage so the retry still matches after a reload.

const STORAGE_KEY = 'deshi_gee_checkout_attempt_v1';
const REUSE_MS = 30 * 60 * 1000;

interface CheckoutAttempt {
  /** Fingerprint of the order; the order itself is never stored. */
  signature: string;
  requestId: string;
  createdAt: number;
}

let inMemory: CheckoutAttempt | null = null;

function readAttempt(): CheckoutAttempt | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as CheckoutAttempt;
  } catch {
    // Storage can be blocked; the in-memory copy still covers retries on this page.
  }
  return inMemory;
}

/** 64-bit FNV-1a style hash: enough to tell two orders from one browser apart. */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length}`;
}

export function checkoutRequestId(
  orderPayload: Record<string, unknown>,
  now: number = Date.now()
): string {
  // The interface language does not change the order, so switching it must not create a new id.
  const signature = fingerprint(JSON.stringify({ ...orderPayload, uiLang: undefined }));
  const previous = readAttempt();
  if (previous?.signature === signature && now - previous.createdAt < REUSE_MS) {
    return previous.requestId;
  }
  // getRandomValues also works on plain http (randomUUID does not).
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const requestId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  inMemory = { signature, requestId, createdAt: now };
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(inMemory));
  } catch {
    // In-memory copy only.
  }
  return requestId;
}

/** Call once the order is confirmed, so ordering the same thing again is a new order. */
export function clearCheckoutAttempt(): void {
  inMemory = null;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}
