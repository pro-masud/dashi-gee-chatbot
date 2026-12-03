import { NextResponse } from 'next/server';
import { AdminSdkUnavailableError } from '../../../../src/lib/firebaseAdmin';
import {
  buildVerifiedReorderPayload,
  checkAndIncrementFirestoreRateLimit,
} from '../../../../src/lib/chatbot/firestoreRest';
import { normalizeBangladeshPhone } from '../../../../src/lib/chatbot/orderToken';
import { extractClientIp, hashIdentifier } from '../../../../src/lib/chatbot/rateLimit';
import {
  readJsonObjectBody,
  verifySameOriginAndCsrf,
} from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const csrf = verifySameOriginAndCsrf(request);
  if (!csrf.ok) {
    return NextResponse.json(
      {
        ok: false,
        code: csrf.reason,
        error: 'Invalid request origin header.',
        messageEn: 'Invalid request origin header.',
        messageBn: 'অবৈধ রিকোয়েস্ট হেডার।',
      },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) {
    return NextResponse.json(
      {
        ok: false,
        code: parsedBody.code,
        error: parsedBody.error,
        messageEn: parsedBody.error,
        messageBn: 'অবৈধ JSON অনুরোধ।',
      },
      { status: parsedBody.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const body = parsedBody.body;
  const uiLang = body.uiLang === 'bn' ? 'bn' : 'en';

  const ipHash = hashIdentifier(`reorder_ip:${extractClientIp(request)}`);
  const rl = await checkAndIncrementFirestoreRateLimit(`ord_reord_${ipHash}`, 15, 300_000);
  if (!rl.allowed) {
    const messageEn = 'Too many reorder attempts. Please wait a few minutes.';
    const messageBn = 'অনেকবার রিঅর্ডার চেষ্টা করা হয়েছে। কয়েক মিনিট পর আবার চেষ্টা করুন।';
    return NextResponse.json(
      {
        ok: false,
        code: 'rate_limited',
        error: uiLang === 'bn' ? messageBn : messageEn,
        messageEn,
        messageBn,
      },
      { status: 429, headers: { 'Retry-After': String(Math.max(15, rl.retryAfterSec)), 'Cache-Control': 'no-store' } }
    );
  }

  let res: Awaited<ReturnType<typeof buildVerifiedReorderPayload>>;
  try {
    res = await buildVerifiedReorderPayload(
      String(body.orderNumber || ''),
      normalizeBangladeshPhone(String(body.phone || ''))
    );
  } catch (err) {
    if (err instanceof AdminSdkUnavailableError) {
      return NextResponse.json(
        {
          ok: false,
          code: err.code,
          error: uiLang === 'bn' ? err.customerMessageBn : err.customerMessageEn,
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    throw err;
  }

  const statusCode = res.ok
    ? 200
    : res.code === 'order_not_found'
      ? 404
      : res.code === 'out_of_stock'
        ? 409
        : 400;

  return NextResponse.json(
    {
      ...res,
      ...(!res.ok ? { error: uiLang === 'bn' ? res.messageBn : res.messageEn } : {}),
    },
    {
      status: statusCode,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}
