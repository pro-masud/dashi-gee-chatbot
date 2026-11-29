// Single source of truth for delivery-zone rules. Client-safe (no server imports):
// the checkout forms and the order APIs must resolve the same zone from the same address,
// otherwise the customer is quoted one delivery charge and billed another.

import type { DeliveryZone } from '../storeTypes';

export const DHAKA_SUBURBAN_DISTRICTS = new Set([
  'Gazipur',
  'Narayanganj',
  'Manikganj',
  'Munshiganj',
  'Narsingdi',
]);

export const REMOTE_DISTRICTS = new Set([
  'Bandarban',
  'Rangamati',
  'Khagrachhari',
  'Cox’s Bazar',
  'Bhola',
]);

export const DHAKA_SUBURBAN_AREA_KEYWORDS = [
  'savar',
  'সাভার',
  'ashulia',
  'আশুলিয়া',
  'আশুলিয়া',
  'keraniganj',
  'কেরানীগঞ্জ',
  'tongi',
  'টঙ্গী',
  'gazipur',
  'গাজীপুর',
  'narayanganj',
  'নারায়ণগঞ্জ',
  'নারায়ণগঞ্জ',
  'dhamrai',
  'ধামরাই',
  'dohar',
  'দোহার',
  'nawabganj',
  'নবাবগঞ্জ',
  'fatullah',
  'ফতুল্লা',
  'siddhirganj',
  'সিদ্ধিরগঞ্জ',
  'demra',
  'ডেমরা',
  'rupganj',
  'রূপগঞ্জ',
  'sonargaon',
  'সোনারগাঁও',
];

/**
 * @param district canonical English district name (e.g. "Dhaka")
 * @param areaOrAddress free text; outskirts keywords only count inside Dhaka district,
 *   so "Chapainawabganj" in an address is not mistaken for Dhaka's Nawabganj.
 */
export function resolveDeliveryZoneForDistrict(
  district: string,
  areaOrAddress = '',
  options: { suburbanFromAlias?: boolean; zoneHint?: string } = {}
): DeliveryZone {
  if (REMOTE_DISTRICTS.has(district)) return 'remote';

  const hint = String(options.zoneHint || '').toLowerCase();
  const text = areaOrAddress.toLowerCase();
  const isDhakaOutskirts =
    district === 'Dhaka' && DHAKA_SUBURBAN_AREA_KEYWORDS.some((kw) => text.includes(kw));

  if (
    options.suburbanFromAlias ||
    isDhakaOutskirts ||
    DHAKA_SUBURBAN_DISTRICTS.has(district) ||
    hint === 'suburban'
  ) {
    return 'suburban';
  }
  if (district === 'Dhaka') return 'dhaka';
  return hint === 'remote' ? 'remote' : 'nationwide';
}
