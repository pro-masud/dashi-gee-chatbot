import { NextResponse } from 'next/server';
import {
  fetchServerOrderForAdmin,
  manageServerOrder,
} from '../../../../src/lib/chatbot/firestoreRest';
import { bookCourierParcel } from '../../../../src/lib/integrations/courierApi';
import { handleAdminError, requireAdmin } from '../../../../src/lib/server/adminApi';
import { readJsonObjectBody } from '../../../../src/lib/server/requestSecurity';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const inFlightCourierBookings = new Set<string>();

export async function POST(request: Request) {
  const auth = await requireAdmin(request, { mutation: true, permission: 'orders.update' });
  if ('response' in auth) return auth.response;

  const authHeader = request.headers.get('authorization');

  const parsedBody = await readJsonObjectBody(request);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { ok: false, code: parsedBody.code, error: parsedBody.error },
      { status: parsedBody.status, headers: NO_STORE }
    );
  }
  const body = parsedBody.body as {
    orderNumber?: string;
    partner?: string;
    markShipped?: boolean;
    note?: string;
    recipientCityId?: number;
    recipientZoneId?: number;
    deliveryAreaId?: number;
  };

  const orderNumber = String(body.orderNumber || '').trim().toUpperCase();
  if (!/^DG-[0-9]{4,8}$/.test(orderNumber)) {
    return NextResponse.json(
      { ok: false, error: 'Valid Desi Ghee orderNumber (e.g. DG-10421) is required.' },
      { status: 400, headers: NO_STORE }
    );
  }
  const partnerRaw = String(body.partner || '').trim().toLowerCase();
  if (partnerRaw !== 'steadfast' && partnerRaw !== 'pathao' && partnerRaw !== 'redx') {
    return NextResponse.json(
      { ok: false, error: 'Live API booking supports steadfast, pathao, or redx.' },
      { status: 400, headers: NO_STORE }
    );
  }

  const adminIdToken = authHeader ? authHeader.slice(7).trim() : '';
  let order: Awaited<ReturnType<typeof fetchServerOrderForAdmin>>;
  try {
    order = await fetchServerOrderForAdmin(orderNumber, adminIdToken);
  } catch (err) {
    return handleAdminError(err);
  }
  if (!order) {
    return NextResponse.json(
      { ok: false, error: `Order ${orderNumber} not found.` },
      { status: 404, headers: NO_STORE }
    );
  }

  if (order.status === 'cancelled' || order.status === 'delivered') {
    return NextResponse.json(
      { ok: false, error: `Cannot book courier for ${order.status} order.` },
      { status: 409, headers: NO_STORE }
    );
  }

  // S0-07: Idempotent booking — never call the carrier API a second time if a consignment already exists.
  if (order.consignmentId && String(order.consignmentId).trim().length > 0) {
    const existingPartner = order.courierPartner || partnerRaw;
    return NextResponse.json(
      {
        ok: true,
        idempotentReplay: true,
        partner: existingPartner,
        consignmentId: order.consignmentId,
        courierTrackingUrl: order.courierTrackingUrl || '',
        dispatchedAtIso: order.dispatchedAtIso || '',
        nextStatus: order.status,
        messageEn: `Already booked via ${String(existingPartner).toUpperCase()} · Consignment ${order.consignmentId} (no duplicate parcel created).`,
        messageBn: `${String(existingPartner).toUpperCase()}-এ ইতিমধ্যেই বুক করা আছে · কনসাইনমেন্ট ${order.consignmentId}।`,
      },
      { status: 200, headers: NO_STORE }
    );
  }

  if (inFlightCourierBookings.has(orderNumber)) {
    return NextResponse.json(
      {
        ok: false,
        code: 'booking_in_progress',
        error: `Courier booking for ${orderNumber} is already in progress.`,
      },
      { status: 409, headers: NO_STORE }
    );
  }

  inFlightCourierBookings.add(orderNumber);
  try {
    const weightGrams =
      (Number(order.qty500g || 0) * 500 + Number(order.qty1kg || 0) * 1000) || 500;
    const codAmountBdt = order.paymentStatus === 'verified' ? 0 : Number(order.totalBdt || 0);

    const booking = await bookCourierParcel({
      partner: partnerRaw,
      orderNumber: order.orderNumber,
      recipientName: order.customerName,
      recipientPhone: order.phone,
      recipientAddress: order.address,
      recipientDistrict: order.district,
      recipientArea: order.area,
      codAmountBdt,
      weightGrams,
      note: body.note || order.note,
      recipientCityId:
        typeof body.recipientCityId === 'number' ? body.recipientCityId : undefined,
      recipientZoneId:
        typeof body.recipientZoneId === 'number' ? body.recipientZoneId : undefined,
      deliveryAreaId:
        typeof body.deliveryAreaId === 'number' ? body.deliveryAreaId : undefined,
    });

    if (!booking.ok || !booking.consignmentId) {
      const errStatus =
        booking.code === 'courier_not_configured'
          ? 503
          : booking.code === 'pathao_location_ids_required' ||
              booking.code === 'redx_area_id_required'
            ? 400
            : 502;
      return NextResponse.json(booking, { status: errStatus, headers: NO_STORE });
    }

    const persisted = await manageServerOrder({
      action: 'admin_update_courier',
      orderNumber: order.orderNumber,
      courierPartner: partnerRaw,
      consignmentId: booking.consignmentId,
      courierTrackingUrl: booking.courierTrackingUrl,
      markShipped: body.markShipped !== false,
      adminIdToken,
      actorEmail: auth.actor.email,
    });

    if (!persisted.ok) {
      return NextResponse.json(
        {
          ok: false,
          needsManualLink: true,
          partner: partnerRaw,
          consignmentId: booking.consignmentId,
          courierTrackingUrl: booking.courierTrackingUrl,
          error:
            'Parcel booked at courier, but failed to persist consignment ID in database. Link consignment ID manually instead of re-booking.',
        },
        { status: 500, headers: NO_STORE }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        idempotentReplay: false,
        partner: partnerRaw,
        consignmentId: booking.consignmentId,
        courierTrackingUrl: booking.courierTrackingUrl || persisted.courierTrackingUrl,
        dispatchedAtIso: persisted.dispatchedAtIso,
        nextStatus: persisted.nextStatus,
        rawStatus: booking.rawStatus,
        messageEn: `Booked via ${partnerRaw.toUpperCase()} API · Consignment ${booking.consignmentId}`,
        messageBn: `${partnerRaw.toUpperCase()} API-এ পার্সেল বুক হয়েছে · কনসাইনমেন্ট ${booking.consignmentId}`,
      },
      { status: 200, headers: NO_STORE }
    );
  } finally {
    inFlightCourierBookings.delete(orderNumber);
  }
}
