import { resolveDeliveryZoneForDistrict } from '../lib/orders/deliveryZone';

export type Lang = 'en' | 'bn';

export const ALL_64_BANGLADESH_DISTRICTS = [
  'Dhaka',
  'Chattogram',
  'Gazipur',
  'Narayanganj',
  'Sylhet',
  'Rajshahi',
  'Khulna',
  'Barishal',
  'Rangpur',
  'Mymensingh',
  'Cumilla',
  'Bogura',
  'Pabna',
  'Sirajganj',
  'Jashore',
  'Cox’s Bazar',
  'Tangail',
  'Narsingdi',
  'Faridpur',
  'Dinajpur',
  'Noakhali',
  'Feni',
  'Kushtia',
  'Brahmanbaria',
  'Bagerhat',
  'Bandarban',
  'Barguna',
  'Bhola',
  'Chandpur',
  'Chapainawabganj',
  'Chuadanga',
  'Gaibandha',
  'Gopalganj',
  'Habiganj',
  'Jamalpur',
  'Jhalokati',
  'Jhenaidah',
  'Joypurhat',
  'Khagrachhari',
  'Kishoreganj',
  'Kurigram',
  'Lakshmipur',
  'Lalmonirhat',
  'Madaripur',
  'Magura',
  'Manikganj',
  'Meherpur',
  'Moulvibazar',
  'Munshiganj',
  'Naogaon',
  'Narail',
  'Natore',
  'Netrokona',
  'Nilphamari',
  'Panchagarh',
  'Patuakhali',
  'Pirojpur',
  'Rajbari',
  'Rangamati',
  'Satkhira',
  'Shariatpur',
  'Sherpur',
  'Sunamganj',
  'Thakurgaon',
] as const;

export const BANGLADESH_DISTRICTS: string[] = [...ALL_64_BANGLADESH_DISTRICTS];

export function clientResolveZoneFromDistrictAndArea(
  district: string,
  area = '',
  address = ''
): 'dhaka' | 'suburban' | 'nationwide' | 'remote' {
  return resolveDeliveryZoneForDistrict(String(district || '').trim(), `${area} ${address}`);
}

export function clientAssessAddressCompleteness(
  address: string,
  area = '',
  district = ''
): { complete: boolean; reason?: 'too_short' | 'placeholder_only' | 'missing_detail' } {
  const clean = String(address || '').trim();
  if (clean.length < 6) return { complete: false, reason: 'too_short' };
  const lower = clean.toLowerCase();
  const areaLower = area.trim().toLowerCase();
  const distLower = district.trim().toLowerCase();
  const singleGeneric = new Set([
    'dhaka',
    'mirpur',
    'uttara',
    'dhanmondi',
    'gulshan',
    'banani',
    'savar',
    'chattogram',
    'chittagong',
    'sylhet',
    'rajshahi',
    'khulna',
    'test',
    'na',
    'n/a',
    areaLower,
    distLower,
  ]);
  if (singleGeneric.has(lower)) {
    return { complete: false, reason: 'placeholder_only' };
  }
  const hasDetailKeyword =
    /(\d|house|h#|road|rd|r#|flat|floor|apt|sector|block|lane|avenue|holding|village|gram|bazar|para|বাড়ি|বাড়ি|রোড|সড়ক|সড়ক|ফ্ল্যাট|সেক্টর|ব্লক|গ্রাম|বাজার|হোল্ডিং)/i.test(
      clean
    );
  const tokens = clean.split(/[\s,/#-]+/).filter((t) => t.length >= 2);
  if (!hasDetailKeyword && tokens.length < 2) {
    return { complete: false, reason: 'missing_detail' };
  }
  return { complete: true };
}

/** Bangla display names; the stored value of a district is always its English name. */
const DISTRICT_NAMES_BN: Record<string, string> = {
  Dhaka: 'ঢাকা',
  Chattogram: 'চট্টগ্রাম',
  Gazipur: 'গাজীপুর',
  Narayanganj: 'নারায়ণগঞ্জ',
  Sylhet: 'সিলেট',
  Rajshahi: 'রাজশাহী',
  Khulna: 'খুলনা',
  Barishal: 'বরিশাল',
  Rangpur: 'রংপুর',
  Mymensingh: 'ময়মনসিংহ',
  Cumilla: 'কুমিল্লা',
  Bogura: 'বগুড়া',
  Pabna: 'পাবনা',
  Sirajganj: 'সিরাজগঞ্জ',
  Jashore: 'যশোর',
  'Cox’s Bazar': 'কক্সবাজার',
  Tangail: 'টাঙ্গাইল',
  Narsingdi: 'নরসিংদী',
  Faridpur: 'ফরিদপুর',
  Dinajpur: 'দিনাজপুর',
  Noakhali: 'নোয়াখালী',
  Feni: 'ফেনী',
  Kushtia: 'কুষ্টিয়া',
  Brahmanbaria: 'ব্রাহ্মণবাড়িয়া',
  Bagerhat: 'বাগেরহাট',
  Bandarban: 'বান্দরবান',
  Barguna: 'বরগুনা',
  Bhola: 'ভোলা',
  Chandpur: 'চাঁদপুর',
  Chapainawabganj: 'চাঁপাইনবাবগঞ্জ',
  Chuadanga: 'চুয়াডাঙ্গা',
  Gaibandha: 'গাইবান্ধা',
  Gopalganj: 'গোপালগঞ্জ',
  Habiganj: 'হবিগঞ্জ',
  Jamalpur: 'জামালপুর',
  Jhalokati: 'ঝালকাঠি',
  Jhenaidah: 'ঝিনাইদহ',
  Joypurhat: 'জয়পুরহাট',
  Khagrachhari: 'খাগড়াছড়ি',
  Kishoreganj: 'কিশোরগঞ্জ',
  Kurigram: 'কুড়িগ্রাম',
  Lakshmipur: 'লক্ষ্মীপুর',
  Lalmonirhat: 'লালমনিরহাট',
  Madaripur: 'মাদারীপুর',
  Magura: 'মাগুরা',
  Manikganj: 'মানিকগঞ্জ',
  Meherpur: 'মেহেরপুর',
  Moulvibazar: 'মৌলভীবাজার',
  Munshiganj: 'মুন্সীগঞ্জ',
  Naogaon: 'নওগাঁ',
  Narail: 'নড়াইল',
  Natore: 'নাটোর',
  Netrokona: 'নেত্রকোণা',
  Nilphamari: 'নীলফামারী',
  Panchagarh: 'পঞ্চগড়',
  Patuakhali: 'পটুয়াখালী',
  Pirojpur: 'পিরোজপুর',
  Rajbari: 'রাজবাড়ী',
  Rangamati: 'রাঙ্গামাটি',
  Satkhira: 'সাতক্ষীরা',
  Shariatpur: 'শরীয়তপুর',
  Sherpur: 'শেরপুর',
  Sunamganj: 'সুনামগঞ্জ',
  Thakurgaon: 'ঠাকুরগাঁও',
};

export function districtLabel(district: string, lang: Lang): string {
  return lang === 'bn' ? DISTRICT_NAMES_BN[district] || district : district;
}

export function formatBdt(amount: number): string {
  return `৳ ${Math.round(amount).toLocaleString('en-US')}`;
}

export function toBengaliDigits(num: number | string): string {
  const bnDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(num).replace(/\d/g, (d) => bnDigits[Number(d)] ?? d);
}

