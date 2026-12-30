import { describe, it, expect, vi } from 'vitest'

import { runWithSignal } from '../src/services/cancellation.js'
import { TtlCache } from '../src/services/ttlCache.js'

describe('TtlCache', () => {
  it('TC1 – returns undefined for a key that was never set', () => {
    const cache = new TtlCache<string>(10, 1000)
    expect(cache.get('missing')).toBeUndefined()
  })

  it('TC2 – returns a value that was just set', () => {
    const cache = new TtlCache<string>(10, 1000)
    cache.set('a', 'value-a')
    expect(cache.get('a')).toBe('value-a')
  })

  it('TC3 – caches a legitimate `null` value distinctly from a cache miss', () => {
    const cache = new TtlCache<string | null>(10, 1000)
    cache.set('not-found', null)
    // A hit that resolves to `null` must be returned as `null`, not `undefined`.
    expect(cache.get('not-found')).toBeNull()
    expect(cache.get('not-found')).not.toBeUndefined()
  })

  it('TC4 – expires an entry once the injected clock reaches expiresAt (now + ttlMs)', () => {
    let now = 0
    const clock = (): number => now
    const cache = new TtlCache<string>(10, 1000, clock)

    cache.set('a', 'value-a')

    now = 999
    expect(cache.get('a')).toBe('value-a')

    now = 1000
    expect(cache.get('a')).toBeUndefined()
  })

  it('TC5 – re-set of an existing key refreshes its TTL', () => {
    let now = 0
    const clock = (): number => now
    const cache = new TtlCache<string>(10, 1000, clock)

    cache.set('a', 'value-a')
    now = 900
    cache.set('a', 'value-a-updated')
    now = 1500 // would be expired relative to the first set, not the second
    expect(cache.get('a')).toBe('value-a-updated')
  })

  it('TC6 – evicts the oldest (first-inserted) entry once maxEntries is exceeded (FIFO)', () => {
    const cache = new TtlCache<string>(2, 100_000)
    cache.set('a', '1')
    cache.set('b', '2')
    cache.set('c', '3') // exceeds maxEntries=2, must evict 'a' (oldest)

    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBe('2')
    expect(cache.get('c')).toBe('3')
  })

  it('TC7 – eviction is insertion-order (FIFO), not access-order (LRU)', () => {
    const cache = new TtlCache<string>(2, 100_000)
    cache.set('a', '1')
    cache.set('b', '2')
    cache.get('a') // touch 'a' — must NOT protect it from FIFO eviction
    cache.set('c', '3')

    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBe('2')
    expect(cache.get('c')).toBe('3')
  })

  it('TC8 – defaults the clock to Date.now when none is injected', () => {
    const cache = new TtlCache<string>(10, 100_000)
    cache.set('a', '1')
    expect(cache.get('a')).toBe('1')
  })

  it('TC9 – never schedules a timer/interval (expiry is checked on read only)', () => {
    vi.useFakeTimers()
    try {
      const timerCountBefore = vi.getTimerCount()
      const cache = new TtlCache<string>(10, 1000)
      cache.set('a', '1')
      cache.get('a')
      cache.get('missing')
      expect(vi.getTimerCount()).toBe(timerCountBefore)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('TtlCache size and in-flight limits', () => {
  it('keeps the fresh value when an abandoned load ignores cancellation and finishes last', async () => {
    const cache = new TtlCache<string>(5, 1000, () => 0)
    const reader = new AbortController()
    let finish!: (value: string) => void
    const oldLoad = new Promise<string>(resolve => { finish = resolve })
    const first = runWithSignal(reader.signal, () => cache.getOrLoad('key', () => oldLoad))
    reader.abort()
    await expect(first).rejects.toBe(reader.signal.reason)

    await expect(cache.getOrLoad('key', async () => 'fresh')).resolves.toBe('fresh')
    finish('stale')
    await oldLoad
    expect(cache.get('key')).toBe('fresh')
  })

  it('accounts for replacement, eviction and expiry and skips oversized values', () => {
    let now = 0
    const cache = new TtlCache<string>(5, 10, () => now, { maxBytes: 5, sizeOf: s => s.length })
    cache.set('a', '1234')
    cache.set('a', '12')
    now = 1
    cache.set('b', '345')
    cache.set('huge', '123456')
    expect(cache.get('huge')).toBeUndefined()
    expect(cache.get('a')).toBe('12')
    now = 10
    expect(cache.get('a')).toBeUndefined()
    cache.set('c', '12')
    expect(cache.get('b')).toBe('345')
    cache.set('d', '123')
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('c')).toBe('12')
    expect(cache.get('d')).toBe('123')
  })

  it('shares an oversized value only until the request settles', async () => {
    const cache = new TtlCache<string>(5, 10, Date.now, { maxBytes: 1, sizeOf: s => s.length })
    const load = vi.fn(async () => 'large')
    const get = () => cache.getOrLoad('key', load)
    expect(await Promise.all([get(), get()])).toEqual(['large', 'large'])
    expect(load).toHaveBeenCalledTimes(1)
    await get()
    expect(load).toHaveBeenCalledTimes(2)
  })
})
