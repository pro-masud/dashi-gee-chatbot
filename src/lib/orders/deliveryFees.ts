// The four delivery charges as the admin edits them. A charge of 0 means "not set" unless the
// owner explicitly marked that zone as free. Browser-safe.

import { getConfirmedDeliveryFeeForZone, type DeliveryZone, type StoreSettingsDoc } from '../storeTypes';

export type DeliveryFeeField =
  | 'insideDhakaFee'
  | 'dhakaSuburbanFee'
  | 'outsideDhakaFee'
  | 'remoteDistrictFee';

export const DELIVERY_FEE_FIELDS: readonly { field: DeliveryFeeField; zone: DeliveryZone; label: string }[] = [
  { field: 'insideDhakaFee', zone: 'dhaka', label: 'Dhaka city' },
  { field: 'dhakaSuburbanFee', zone: 'suburban', label: 'Dhaka suburban' },
  { field: 'outsideDhakaFee', zone: 'nationwide', label: 'Nationwide' },
  { field: 'remoteDistrictFee', zone: 'remote', label: 'Remote districts' },
];

/** Labels of the zones whose orders are refused because no charge is set. */
export function unsetDeliveryZones(settings: StoreSettingsDoc): string[] {
  return DELIVERY_FEE_FIELDS.filter(
    ({ zone }) => getConfirmedDeliveryFeeForZone(settings, zone) === null
  ).map(({ label }) => label);
}

export function isZoneMarkedFree(settings: StoreSettingsDoc, field: DeliveryFeeField): boolean {
  return settings[field] === 0 && settings.ownerConfirmedFields?.[field] === true;
}

/**
 * The free-zone marks to store with a settings save. A mark the form did not touch keeps its
 * live state, and a mark only survives while the saved charge is 0.
 */
export function resolveFreeZones(params: {
  entered: StoreSettingsDoc;
  opened: StoreSettingsDoc;
  live: Record<string, unknown> | null;
  saved: Record<string, unknown>;
}): Partial<Record<DeliveryFeeField, true>> {
  const { entered, opened, live, saved } = params;
  const liveMarks = (live?.ownerConfirmedFields || {}) as Record<string, boolean>;
  const marks: Partial<Record<DeliveryFeeField, true>> = {};
  for (const { field } of DELIVERY_FEE_FIELDS) {
    const wanted = isZoneMarkedFree(entered, field);
    const untouched = wanted === isZoneMarkedFree(opened, field);
    const marked = untouched && live ? liveMarks[field] === true : wanted;
    if (marked && saved[field] === 0) marks[field] = true;
  }
  return marks;
}
