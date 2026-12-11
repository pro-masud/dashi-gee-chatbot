import {
  fetchPhase5AttributionAnalyticsSnapshot,
} from '../../../../src/lib/chatbot/firestoreRest';
import { isAdminAuthUnavailableReason, verifyAdminWithAccess } from '../../../../src/lib/server/adminApi';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization');
  const adminCheck = await verifyAdminWithAccess(authHeader, { permission: 'finance.view' });
  if (!adminCheck.ok) {
    if (isAdminAuthUnavailableReason(adminCheck.reason)) {
      return Response.json(
        { ok: false, code: 'admin_sdk_unavailable', error: 'Server database access is unavailable.' },
        { status: 503, headers: NO_STORE }
      );
    }
    return Response.json(
      { ok: false, error: 'Admin authentication required.' },
      { status: 401, headers: NO_STORE }
    );
  }

  const adminToken = authHeader ? authHeader.slice(7).trim() : undefined;
  const analytics = await fetchPhase5AttributionAnalyticsSnapshot(adminToken);

  return Response.json(
    {
      ok: true,
      analytics,
      channelIntegration: {
        metaVerifyConfigured: Boolean(String(process.env.META_VERIFY_TOKEN || '').trim()),
        metaWebhookSecretConfigured: Boolean(String(process.env.META_APP_SECRET || '').trim()),
        metaPageTokenConfigured: Boolean(String(process.env.META_PAGE_ACCESS_TOKEN || '').trim()),
        whatsappSecretConfigured: Boolean(
          String(process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || '').trim()
        ),
        whatsappTokenConfigured: Boolean(
          String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim() &&
            String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim()
        ),
      },
    },
    { headers: NO_STORE }
  );
}
