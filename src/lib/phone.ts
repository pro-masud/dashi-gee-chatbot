// Bangladesh mobile numbers. Browser-safe and dependency-free: the checkout forms and the
// APIs must accept exactly the same input (Bangla digits, spaces, +880 prefix).

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

export function toAsciiDigits(raw: string): string {
  return String(raw || '').replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

/** Returns the local 11-digit form (01XXXXXXXXX) when the input is a Bangladesh number. */
export function normalizeBangladeshPhone(raw: string): string {
  return toAsciiDigits(raw)
    .replace(/[\s\-+()]/g, '')
    .replace(/^880/, '0')
    .replace(/^88(?=01)/, '');
}

export function isValidBangladeshPhone(phone: string): boolean {
  return /^01[3-9]\d{8}$/.test(phone);
}
