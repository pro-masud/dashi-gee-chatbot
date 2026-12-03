export interface NotificationAttemptLog {
  orderNumber: string;
  channel: string;
  status: 'sent' | 'skipped_unconfigured' | 'failed';
  detail: string;
  timestamp: string;
}

const globalStore = globalThis as unknown as {
  __deshiGeePhoneRateWindow?: Map<string, number[]>;
  __deshiGeeNotificationLogs?: NotificationAttemptLog[];
};

const rawPhoneRateWindow =
  globalStore.__deshiGeePhoneRateWindow ??
  (globalStore.__deshiGeePhoneRateWindow = new Map<string, number[]>());

const MAX_PHONE_RATE_KEYS = 2000;
const PHONE_RATE_TTL_MS = 2 * 60 * 60 * 1000;

export const phoneRateWindow: Map<string, number[]> = new Proxy(rawPhoneRateWindow, {
  get(target, prop, receiver) {
    if (prop === 'set') {
      return (key: string, value: number[]) => {
        const now = Date.now();
        if (target.size >= MAX_PHONE_RATE_KEYS) {
          for (const [k, hits] of target.entries()) {
            const latest = hits[hits.length - 1] ?? 0;
            if (now - latest > PHONE_RATE_TTL_MS) target.delete(k);
          }
          while (target.size >= MAX_PHONE_RATE_KEYS) {
            const oldest = target.keys().next().value;
            if (!oldest) break;
            target.delete(oldest);
          }
        }
        return target.set(key, value);
      };
    }
    const val = Reflect.get(target, prop, receiver);
    return typeof val === 'function' ? val.bind(target) : val;
  },
});

export const notificationLogs =
  globalStore.__deshiGeeNotificationLogs ??
  (globalStore.__deshiGeeNotificationLogs = []);

export const DEFAULT_WEIGHT_PRICES: Record<string, number> = {
  '500g': 1290,
  '1kg': 2480,
};

function sanitizeWebhookLogDetail(raw: string): string {
  return String(raw || '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/(token|key|secret|password|authorization)[=:\s]+[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, 160);
}

export async function dispatchWebhookWithRetry(
  url: string,
  channel: string,
  payload: Record<string, unknown>,
  maxRetries = 3
): Promise<NotificationAttemptLog> {
  let lastError = 'Unknown error';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.ok) {
        return {
          orderNumber: String(payload.orderNumber || ''),
          channel,
          status: 'sent',
          detail: `HTTP ${res.status}`,
          timestamp: new Date().toISOString(),
        };
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = sanitizeWebhookLogDetail(err instanceof Error ? err.message : 'Request failed');
    } finally {
      clearTimeout(timer);
    }
    if (attempt < maxRetries) {
      const delayMs = 300 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return {
    orderNumber: String(payload.orderNumber || ''),
    channel,
    status: 'failed',
    detail: lastError,
    timestamp: new Date().toISOString(),
  };
}
