import { after } from 'next/server';
import { isTestProcessRuntime } from './runtimeGuards';

type AfterScheduler = (callback: () => Promise<void> | void) => void;

/**
 * Schedules non-critical post-response work (lead conversion, Meta CAPI,
 * owner webhook/SMS/email dispatch) to run after the HTTP response is sent
 * via Next.js `after()`.
 *
 * Inside a real Next.js request scope, `after()` registers the callback
 * synchronously so this function resolves immediately without delaying the
 * customer's response, while Vercel/Next.js keeps the function alive until
 * the callback finishes.
 *
 * Outside a Next.js request scope (e.g., direct unit-test calls to route
 * handlers), `after()` throws synchronously: in test runtimes we await the
 * task so tests deterministically observe side effects without leaking
 * background promises; in non-test runtimes we run it detached.
 */
export async function scheduleAfterResponse(
  task: () => Promise<void> | void,
  afterImpl: AfterScheduler = after
): Promise<{ mode: 'after' | 'awaited_in_test' | 'detached' }> {
  const safeRun = async () => {
    try {
      await task();
    } catch {
      // Best-effort post-response tasks must never crash or trigger unhandled rejections.
    }
  };

  try {
    afterImpl(safeRun);
    return { mode: 'after' };
  } catch {
    if (isTestProcessRuntime()) {
      await safeRun();
      return { mode: 'awaited_in_test' };
    }
    void safeRun();
    return { mode: 'detached' };
  }
}
