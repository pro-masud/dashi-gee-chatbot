// Reading a whole report query in pages, so a total is never cut short without saying so.

interface PageableQuery<Doc> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  startAfter(cursor: any): PageableQuery<Doc>;
  limit(count: number): { get(): Promise<{ docs: Doc[] }> };
}

export const REPORT_PAGE_SIZE = 1000;

/** Up to `maxDocs` rows of an ordered query; `truncated` is true only when more rows exist. */
export async function readAllDocs<Doc>(
  query: PageableQuery<Doc>,
  maxDocs: number,
  pageSize = REPORT_PAGE_SIZE
): Promise<{ docs: Doc[]; truncated: boolean }> {
  const docs: Doc[] = [];
  let next = query;
  while (docs.length < maxDocs) {
    const wanted = Math.min(pageSize, maxDocs - docs.length);
    const page = (await next.limit(wanted).get()).docs;
    docs.push(...page);
    if (page.length < wanted) return { docs, truncated: false };
    next = query.startAfter(page[page.length - 1]);
  }
  const extra = (await next.limit(1).get()).docs;
  return { docs, truncated: extra.length > 0 };
}
