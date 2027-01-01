import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from '../src/http.js'

afterEach(() => vi.unstubAllEnvs())

it.each([
  [undefined, 58],
  ['192.0.2.1', 58],
  ['192.0.2.1, 127.0.0.0/8', 59],
] as const)('limits callers by the first untrusted IP with MCP_TRUSTED_PROXIES=%s', async (proxies, second) => {
  vi.stubEnv('MCP_TRUSTED_PROXIES', proxies)
  vi.stubEnv('MCP_ALLOWED_HOSTS', undefined)
  const server = createApp().app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    async function remaining(forwarded: string) {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        headers: { 'X-Forwarded-For': forwarded },
      })
      await res.text()
      expect(res.status).toBe(400) // no session, so only the IP limit applies
      return Number(res.headers.get('RateLimit')?.match(/remaining=(\d+)/)?.[1])
    }

    expect(await remaining('198.51.100.1')).toBe(59)
    expect(await remaining('198.51.100.2')).toBe(second)
    // A forged leftmost address must never create a fresh quota.
    expect(await remaining('203.0.113.1, 198.51.100.2')).toBe(second - 1)
  } finally {
    server.close()
  }
})

it.each(['1', 'true', '127.0.0.1, bad-address', '192.0.2.1/33'])(
  'rejects invalid MCP_TRUSTED_PROXIES=%s at startup',
  (value) => {
    vi.stubEnv('MCP_TRUSTED_PROXIES', value)
    expect(() => createApp()).toThrow()
  },
)
