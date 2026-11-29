import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { partialCountsSince } from '../src/lib/dashboard/stats';
import { readAllDocs } from '../src/lib/server/readPages';

/** An ordered query over the numbers 1..total that records the size of every page it serves. */
function numberQuery(total: number) {
  const pages: number[] = [];
  const from = (after: number) => ({
    startAfter: (cursor: number) => from(cursor),
    limit: (count: number) => ({
      get: async () => {
        const docs = Array.from({ length: Math.min(count, total - after) }, (_, i) => after + i + 1);
        pages.push(docs.length);
        return { docs };
      },
    }),
  });
  return { query: from(0), pages };
}

describe('Report reads', () => {
  it('report_pages [unit]: every row is read, page after page', async () => {
    const { query, pages } = numberQuery(2500);
    const result = await readAllDocs(query, 20_000, 1000);
    assert.equal(result.truncated, false);
    assert.deepEqual([result.docs.length, result.docs[0], result.docs.at(-1)], [2500, 1, 2500]);
    assert.equal(new Set(result.docs).size, 2500);
    assert.deepEqual(pages, [1000, 1000, 500]);
  });

  it('report_exact_ceiling [unit]: exactly the ceiling is complete, one more is not', async () => {
    const exact = await readAllDocs(numberQuery(2000).query, 2000, 1000);
    assert.deepEqual([exact.docs.length, exact.truncated], [2000, false]);

    const over = await readAllDocs(numberQuery(2001).query, 2000, 1000);
    assert.deepEqual([over.docs.length, over.truncated], [2000, true]);

    const uneven = await readAllDocs(numberQuery(5000).query, 1500, 1000);
    assert.deepEqual([uneven.docs.length, uneven.truncated], [1500, true]);
  });

  it('report_empty [unit]: an empty query is complete', async () => {
    const result = await readAllDocs(numberQuery(0).query, 100);
    assert.deepEqual(result, { docs: [], truncated: false });
  });

  it('overview_partial [unit]: the overview warns only when a period reaches unloaded orders', () => {
    // 20:00 UTC is already the next day in Dhaka.
    const oldest = '2026-11-09T20:00:00Z';
    assert.equal(partialCountsSince(oldest, '2026-11-01'), '2026-11-10');
    assert.equal(partialCountsSince(oldest, '2026-11-10'), '2026-11-10');
    assert.equal(partialCountsSince(oldest, '2026-11-11'), null);
    // Nothing is unloaded.
    assert.equal(partialCountsSince(undefined, '2026-11-01'), null);
  });
});
