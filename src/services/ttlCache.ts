import { currentSignal, runWithSignal, untilCancelled } from './cancellation.js';

interface PendingLoad<V> {
  request: Promise<V>;
  controller: AbortController;
  readers: number;
}

/**
 * Small in-memory TTL cache with FIFO (insertion-order) eviction beyond
 * `maxEntries`. Expiry is checked lazily on `get()` only — there is no
 * background timer/interval, so it never keeps the stdio process alive.
 *
 * Insertion-ordered `Map` gives FIFO for free: re-assigning an *existing* key
 * keeps its original position, so eviction always removes the entry that was
 * first inserted (not the least-recently-used one).
 */
export class TtlCache<V> {
  private readonly store = new Map<string, { value: V; expiresAt: number; bytes: number }>();
  private readonly pending = new Map<string, PendingLoad<V>>();
  private bytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
    private readonly budget?: { maxBytes: number; sizeOf: (value: V) => number },
  ) {}

  /**
   * Returns the cached value, or `undefined` on a miss (never stored, or
   * expired). A cached `undefined`-vs-`V` distinction is up to the caller —
   * this cache stores whatever `V` is, including `null`, and only ever
   * returns `undefined` to signal "not in cache".
   */
  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;

    if (this.now() >= entry.expiresAt) {
      this.bytes -= entry.bytes;
      this.store.delete(key);
      return undefined;
    }

    return entry.value;
  }

  /**
   * Share one load per key. A caller joining during backoff inherits only
   * the remaining attempts. Cache null as a result, but share undefined
   * and rejections only with current callers so later calls can retry.
   * The load has its own signal: a cancelled caller only stops waiting, and the
   * load is aborted once no caller is left.
   */
  async getOrLoad(key: string, load: () => Promise<V>): Promise<V> {
    currentSignal()?.throwIfAborted();
    const cached = this.get(key);
    if (cached !== undefined) return cached;

    const entry = this.pending.get(key) ?? this.startLoad(key, load);
    entry.readers++;
    try {
      return await untilCancelled(entry.request);
    } finally {
      if (--entry.readers === 0) {
        this.forget(key, entry);
        entry.controller.abort();
      }
    }
  }

  private startLoad(key: string, load: () => Promise<V>): PendingLoad<V> {
    const controller = new AbortController();
    const request = runWithSignal(controller.signal, load).then((value) => {
      // An abandoned load can finish after a replacement has populated the cache.
      if (!controller.signal.aborted && value !== undefined) this.set(key, value);
      return value;
    });
    const entry = { request, controller, readers: 0 };
    this.pending.set(key, entry);
    // Also handles the rejection when every caller has already left.
    const settled = (): void => this.forget(key, entry);
    request.then(settled, settled);
    return entry;
  }

  /** An abandoned load may settle after a new one started under the same key. */
  private forget(key: string, entry: PendingLoad<V>): void {
    if (this.pending.get(key) === entry) this.pending.delete(key);
  }

  set(key: string, value: V): void {
    const bytes = this.budget?.sizeOf(value) ?? 0;
    const limit = this.budget?.maxBytes ?? Infinity;
    this.bytes -= this.store.get(key)?.bytes ?? 0;
    // One large response must not flush the rest of the cache.
    if (bytes > limit) {
      this.store.delete(key);
      return;
    }
    this.store.set(key, { value, expiresAt: this.now() + this.ttlMs, bytes });
    this.bytes += bytes;

    while (this.store.size > this.maxEntries || this.bytes > limit) {
      const oldest = this.store.entries().next().value;
      if (!oldest) break;
      this.bytes -= oldest[1].bytes;
      this.store.delete(oldest[0]);
    }
  }
}
