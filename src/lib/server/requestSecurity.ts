import crypto from 'node:crypto';
import { isTestProcessRuntime } from './runtimeGuards';

const DEV_EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
const INTERNAL_MANUAL_ORDER_TOKEN = crypto.randomBytes(24).toString('hex');

export function getInternalManualOrderToken(): string {
  return INTERNAL_MANUAL_ORDER_TOKEN;
}

export function isValidInternalManualOrderToken(request: Request): boolean {
  const token = String(request.headers.get('x-internal-manual-order-token') || '').trim();
  if (!token) return false;
  return timingSafeSecretHashEqual(token, INTERNAL_MANUAL_ORDER_TOKEN);
}

export function getServerHmacSecret(envVarName: 'ORDER_TOKEN_SECRET' | 'CHANNEL_SESSION_SECRET' | 'TRACKING_TOKEN_SECRET'): string {
  const explicit = String(process.env[envVarName] || '').trim();
  if (explicit.length >= 16) return explicit;
  const fallbackOrderSecret = String(process.env.ORDER_TOKEN_SECRET || '').trim();
  if (fallbackOrderSecret.length >= 16) return fallbackOrderSecret;
  const fallbackSessionSecret = String(process.env.CHAT_SESSION_SECRET || '').trim();
  if (fallbackSessionSecret.length >= 16) return fallbackSessionSecret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `[SECURITY_FATAL] Missing ${envVarName} (or ORDER_TOKEN_SECRET) in production environment.`
    );
  }
  return DEV_EPHEMERAL_SECRET;
}

/**
 * Generates a 192-bit CSPRNG tracking token and its keyed HMAC-SHA256 hash (Decision D14).
 */
export function generateTrackingTokenPair(): {
  trackingToken: string;
  trackingTokenHash: string;
} {
  const trackingToken = crypto.randomBytes(24).toString('base64url'); // 192 bits entropy
  const trackingTokenHash = hashTrackingToken(trackingToken);
  return { trackingToken, trackingTokenHash };
}

export function hashTrackingToken(token: string): string {
  const clean = String(token || '').trim();
  const secret = getServerHmacSecret('TRACKING_TOKEN_SECRET');
  return crypto.createHmac('sha256', secret).update(`track:${clean}`).digest('hex');
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Keyed HMAC-SHA256 for order duplicate fingerprints & channel session IDs (Decision D16 / Stage 3.2).
 */
export function computeKeyedHmacDigest(
  namespace: string,
  parts: string[],
  envVarName: 'ORDER_TOKEN_SECRET' | 'CHANNEL_SESSION_SECRET' = 'ORDER_TOKEN_SECRET'
): string {
  const secret = getServerHmacSecret(envVarName);
  const payload = [namespace, ...parts.map((p) => String(p || '').trim().toLowerCase())].join('|');
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export interface OriginCsrfResult {
  ok: boolean;
  reason?: string;
}

/**
 * Verifies same-origin when Origin/Referer is supplied, without requiring X-Requested-With.
 * Useful for Bearer-authenticated admin mutation routes whose UI clients do not send custom CSRF headers.
 */
export function verifySameOriginIfPresent(request: Request): OriginCsrfResult {
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  if (!origin && !referer) {
    return { ok: true };
  }

  const reqUrl = new URL(request.url);
  const reqHost = reqUrl.host.toLowerCase();
  const isProd = process.env.NODE_ENV === 'production';
  const runtimePort = String(process.env.PORT || '').trim();
  const allowedHosts = new Set<string>([reqHost]);
  const isLoopbackReqHost =
    reqHost === 'localhost' ||
    reqHost.startsWith('localhost:') ||
    reqHost === '127.0.0.1' ||
    reqHost.startsWith('127.0.0.1:') ||
    reqHost === '0.0.0.0' ||
    reqHost.startsWith('0.0.0.0:') ||
    reqHost === '[::1]' ||
    reqHost.startsWith('[::1]:') ||
    reqHost === '[::]' ||
    reqHost.startsWith('[::]:');

  const forwardedHost = (request.headers.get('x-forwarded-host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const kService = String(process.env.K_SERVICE || '').trim().toLowerCase();
  const isCloudRunServiceHost =
    Boolean(kService) &&
    Boolean(forwardedHost) &&
    forwardedHost.startsWith(`${kService}-`) &&
    forwardedHost.endsWith('.run.app');

  if (!isProd) {
    allowedHosts.add('localhost:3000');
    allowedHosts.add('127.0.0.1:3000');
    allowedHosts.add('localhost:3001');
    allowedHosts.add('127.0.0.1:3001');
    allowedHosts.add('localhost');
    if (runtimePort) {
      allowedHosts.add(`localhost:${runtimePort}`);
      allowedHosts.add(`127.0.0.1:${runtimePort}`);
    }
  }

  if (
    forwardedHost &&
    (process.env.TRUST_FORWARDED_HOST === '1' ||
      isCloudRunServiceHost ||
      (!isProd && isLoopbackReqHost))
  ) {
    allowedHosts.add(forwardedHost);
  }

  const runtimeAllowedHosts = String(process.env.NG_ALLOWED_HOSTS || '').trim();
  if (runtimeAllowedHosts) {
    for (const rawHost of runtimeAllowedHosts.split(',')) {
      const cleanHost = rawHost.trim().toLowerCase();
      if (cleanHost) allowedHosts.add(cleanHost);
    }
  }

  const siteUrl = String(process.env.NEXT_PUBLIC_SITE_URL || '').trim();
  if (siteUrl) {
    try {
      allowedHosts.add(new URL(siteUrl).host.toLowerCase());
    } catch {
      // ignore invalid site URL
    }
  }

  const extraOrigins = String(process.env.ALLOWED_ORIGINS || '').trim();
  if (extraOrigins) {
    for (const rawOrigin of extraOrigins.split(',')) {
      const candidate = rawOrigin.trim();
      if (!candidate) continue;
      try {
        allowedHosts.add(new URL(candidate).host.toLowerCase());
      } catch {
        allowedHosts.add(candidate.toLowerCase());
      }
    }
  }

  const checkHeaderUrl = (raw: string | null): boolean => {
    if (!raw) return true;
    try {
      const parsed = new URL(raw);
      return allowedHosts.has(parsed.host.toLowerCase());
    } catch {
      return false;
    }
  };

  if (!checkHeaderUrl(origin) || !checkHeaderUrl(referer)) {
    return { ok: false, reason: 'cross_origin_rejected' };
  }

  return { ok: true };
}

/**
 * Stage 2.6: Verifies X-Requested-With CSRF header and enforces same-origin when Origin/Referer is supplied.
 */
export function verifySameOriginAndCsrf(request: Request): OriginCsrfResult {
  if (request.headers.get('x-requested-with') !== 'DeshiGeeStorefront') {
    return { ok: false, reason: 'missing_csrf_header' };
  }

  return verifySameOriginIfPresent(request);
}

export function timingSafeSecretHashEqual(provided: string, expected: string): boolean {
  const a = String(provided || '');
  const b = String(expected || '');
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export async function readJsonObjectBody(
  request: Request,
  options?: { maxBytes?: number; allowEmpty?: boolean }
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; code: string; error: string }
> {
  const maxBytes = options?.maxBytes ?? 64 * 1024;
  const declaredLen = Number(request.headers.get('content-length') || '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: 'payload_too_large',
      error: `Request body exceeds ${maxBytes} bytes.`,
    };
  }

  let raw = '';
  try {
    raw = await request.text();
  } catch {
    return { ok: false, status: 400, code: 'invalid_json', error: 'Unable to read request body.' };
  }

  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: 'payload_too_large',
      error: `Request body exceeds ${maxBytes} bytes.`,
    };
  }

  if (!raw.trim()) {
    if (options?.allowEmpty) {
      return { ok: true, body: {} };
    }
    return { ok: false, status: 400, code: 'invalid_json', error: 'Malformed JSON body.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, code: 'invalid_json', error: 'Malformed JSON body.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_json',
      error: 'Request body must be a JSON object.',
    };
  }

  return { ok: true, body: parsed as Record<string, unknown> };
}

export interface AppCheckVerifyResult {
  ok: boolean;
  enforced: boolean;
  reason?: string;
}

/**
 * Optional App Check hook (no-op after migration off Firebase).
 */
export async function verifyOptionalAppCheck(_request: Request): Promise<AppCheckVerifyResult> {
  void _request;
  return { ok: true, enforced: false };
}

/**
 * Combined guard for public mutating API endpoints.
 */
export async function enforcePublicMutationGuards(
  request: Request
): Promise<{ ok: true } | { ok: false; status: number; code: string; error: string }> {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return {
      ok: false,
      status: 403,
      code: csrf.reason || 'invalid_origin',
      error: 'Invalid request origin header.',
    };
  }
  const appCheck = await verifyOptionalAppCheck(request);
  if (!appCheck.ok) {
    return {
      ok: false,
      status: 401,
      code: appCheck.reason || 'app_check_failed',
      error: 'App verification required. Please reload the page and try again.',
    };
  }
  return { ok: true };
}

export const ALLOWED_COURIER_TRACKING_DOMAINS = [
  'steadfast.com.bd',
  'packzy.com',
  'pathao.com',
  'redx.com.bd',
  'paperfly.com.bd',
  'ecourier.com.bd',
  'sundarbancourierltd.com',
] as const;

/**
 * 4-04: Strict allowlist for customer-clickable courier tracking URLs.
 * Blocks javascript:, data:, http:, and arbitrary phishing domains.
 */
export function isSafeCourierTrackingUrl(rawUrl: string | undefined | null): boolean {
  const clean = String(rawUrl || '').trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_COURIER_TRACKING_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`)
    );
  } catch {
    return false;
  }
}

/**
 * Validates raster base64 data URLs (PNG/JPEG/WebP only) using magic bytes so
 * executable SVG (`data:image/svg+xml`) and arbitrary corrupted strings are rejected.
 */
export function validateRasterImageDataUrl(
  raw: unknown,
  maxChars = 180_000
): { ok: true; dataUrl: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, dataUrl: '' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Image must be a base64 data URL string.' };
  }
  const clean = raw.trim();
  if (!clean) return { ok: true, dataUrl: '' };
  if (clean.length > maxChars) {
    return { ok: false, error: `Image exceeds maximum length (${maxChars} characters).` };
  }
  const match = clean.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) {
    return { ok: false, error: 'Only PNG, JPEG, or WebP base64 images are allowed.' };
  }
  const subtype = match[1].toLowerCase();
  const b64 = match[2];
  let head: Buffer;
  try {
    head = Buffer.from(b64.slice(0, 32), 'base64');
  } catch {
    return { ok: false, error: 'Invalid base64 image encoding.' };
  }
  if (subtype === 'png') {
    if (
      head.length < 8 ||
      head[0] !== 0x89 ||
      head[1] !== 0x50 ||
      head[2] !== 0x4e ||
      head[3] !== 0x47
    ) {
      return { ok: false, error: 'Image bytes do not match PNG header.' };
    }
  } else if (subtype === 'jpeg' || subtype === 'jpg') {
    if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
      return { ok: false, error: 'Image bytes do not match JPEG header.' };
    }
  } else if (subtype === 'webp') {
    if (
      head.length < 12 ||
      head.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      head.subarray(8, 12).toString('ascii') !== 'WEBP'
    ) {
      return { ok: false, error: 'Image bytes do not match WebP header.' };
    }
  }
  return { ok: true, dataUrl: clean };
}
