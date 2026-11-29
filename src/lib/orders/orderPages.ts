// Page sizes of the admin lists, and joining two pages of orders. Browser-safe.

export const ORDER_PAGE = 500;
export const SUBSCRIBER_PAGE = 500;

/** `first` followed by the rows of `rest` that it does not already contain. */
export function mergeOrderPages<T extends { orderNumber: string }>(first: T[], rest: T[]): T[] {
  const seen = new Set(first.map((o) => o.orderNumber));
  return [...first, ...rest.filter((o) => !seen.has(o.orderNumber))];
}
