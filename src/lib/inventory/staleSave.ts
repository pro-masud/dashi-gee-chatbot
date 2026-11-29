// Rules for saving an admin form that may be stale. Pure and browser-safe.
//
// Customer orders keep reducing stock while an admin page is open, so writing the whole
// form back would restore sold jars. Only what the admin actually changed may be written.

export type StockWrite = { ok: true; stock: number } | { ok: false; live: number };

/**
 * @param opened stock shown when the form was loaded
 * @param entered stock in the form now
 * @param live stock in the database at the moment of saving
 */
export function resolveStockWrite(opened: number, entered: number, live: number): StockWrite {
  if (entered === opened) return { ok: true, stock: live };
  if (live !== opened && live !== entered) return { ok: false, live };
  return { ok: true, stock: entered };
}

const STOCK_KEYS = new Set(['stock250g', 'stock500g', 'stock1kg']);

export interface StockConflict {
  key: string;
  opened: number;
  live: number;
}

export type SettingsMerge =
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; conflicts: StockConflict[] };

/**
 * Field-by-field merge of a settings form into the live document:
 * untouched fields keep their live value, changed fields take the entered value,
 * and a changed stock number is refused if the live stock moved in the meantime.
 */
export function mergeSettingsForSave(
  keys: Iterable<string>,
  entered: Record<string, unknown>,
  opened: Record<string, unknown>,
  live: Record<string, unknown> | null
): SettingsMerge {
  const values: Record<string, unknown> = {};
  const conflicts: StockConflict[] = [];

  for (const key of keys) {
    let value = entered[key];
    if (live) {
      const liveValue = live[key];
      if (STOCK_KEYS.has(key) && typeof liveValue === 'number') {
        const write = resolveStockWrite(Number(opened[key]), Number(entered[key]), liveValue);
        if (write.ok) value = write.stock;
        else conflicts.push({ key, opened: Number(opened[key]), live: write.live });
      } else if (entered[key] === opened[key] && liveValue !== undefined) {
        value = liveValue;
      }
    }
    if (value !== undefined) values[key] = value;
  }

  return conflicts.length > 0 ? { ok: false, conflicts } : { ok: true, values };
}
