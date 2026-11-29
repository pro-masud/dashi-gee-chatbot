// CSV safety shared by every export. Browser-safe and dependency-free.

/**
 * Spreadsheets run a cell that starts with = + - @ (or a tab / carriage return) as a formula.
 * Exported names and campaign tags come from the public, so such text gets a leading quote.
 */
export function neutralizeCsvFormula(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** An always-quoted cell. Only text is neutralized, so negative numbers stay numbers. */
export function quotedCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = typeof value === 'string' ? neutralizeCsvFormula(raw) : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}
