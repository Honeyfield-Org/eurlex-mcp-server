import { AsyncLocalStorage } from 'node:async_hooks';

import { OPTIONAL_QUERY_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from '../constants.js';

// Carries the MCP request's signal down to fetch, retry and cache code without
// a signal parameter on every client method.
const storage = new AsyncLocalStorage<AbortSignal>();

export function runWithSignal<T>(signal: AbortSignal, fn: () => T): T {
  return storage.run(signal, fn);
}

export function currentSignal(): AbortSignal | undefined {
  return storage.getStore();
}

/**
 * Combines the current signal with another one. Not AbortSignal.any(), which
 * needs Node 20.3 while package.json allows 20.0.
 */
export function withCurrentSignal(other: AbortSignal): AbortSignal {
  const current = currentSignal();
  if (!current) return other;
  const controller = new AbortController();
  for (const source of [current, other]) {
    if (source.aborted) controller.abort(source.reason);
    else {
      source.addEventListener('abort', () => controller.abort(source.reason), {
        once: true,
        signal: controller.signal,
      });
    }
  }
  return controller.signal;
}

/**
 * Give optional data up to 15s, or as long as the required query takes.
 * Stop immediately when the caller cancels or the required query fails.
 */
export async function runOptionalQuery<T>(
  base: Promise<unknown>,
  query: () => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const cancel = (): void => controller.abort(new Error('Optional Cellar query cancelled'));
  const timer = setTimeout(() => void base.then(cancel, cancel), OPTIONAL_QUERY_TIMEOUT_MS);
  timer.unref();
  base.catch(cancel);
  try {
    return await runWithSignal(withCurrentSignal(controller.signal), query);
  } finally {
    clearTimeout(timer);
  }
}

/** Signal for one HTTP attempt: its own timeout plus cancellation by the caller. */
export function requestSignal(): AbortSignal {
  return withCurrentSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
}

/** Stops waiting for `promise` once the current signal aborts. The promise itself keeps running. */
export async function untilCancelled<T>(promise: Promise<T>): Promise<T> {
  const signal = currentSignal();
  if (!signal) return promise;
  let onAbort = (): void => undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = (): void => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
