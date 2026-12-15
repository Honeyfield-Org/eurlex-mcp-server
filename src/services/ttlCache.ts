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
  private readonly pending = new Map<string, Promise<V>>();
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
   */
  async getOrLoad(key: string, load: () => Promise<V>): Promise<V> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const pending = this.pending.get(key);
    if (pending) return pending;

    const request = load().then((value) => {
      if (value !== undefined) this.set(key, value);
      return value;
    });
    this.pending.set(key, request);
    try {
      return await request;
    } finally {
      this.pending.delete(key);
    }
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
