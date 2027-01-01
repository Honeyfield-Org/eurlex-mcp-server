import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest'
import http from 'node:http'
import { text } from 'node:stream/consumers'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createApp } from '../src/http.js'
import * as server from '../src/server.js'
import { currentSignal } from '../src/services/cancellation.js'
import { sharedCellarClient } from '../src/services/cellarClient.js'

/** Start Express app on a random port, return base URL + close fn + internals */
function startServer() {
  const { app, transports, lastSeen } = createApp()
  const server = http.createServer(app)

  return new Promise<{
    baseUrl: string
    close: () => Promise<void>
    transports: typeof transports
    lastSeen: typeof lastSeen
  }>((resolve) => {
    server.listen(0, () => {
      const addr = server.address() as { port: number }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        }),
        transports,
        lastSeen,
      })
    })
  })
}

const INIT_BODY = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1.0.0' },
  },
}

/**
 * Parse a POST /mcp response body into its JSON-RPC message. The
 * StreamableHTTPServerTransport replies either as a plain JSON body or as an
 * SSE stream of `data: <json>` lines, depending on transport config — this
 * handles both.
 */
async function parseJsonRpcResponse(res: Response): Promise<{ result?: unknown }> {
  const contentType = res.headers.get('content-type') ?? ''
  const text = await res.text()
  if (contentType.includes('application/json')) {
    return JSON.parse(text)
  }
  const dataLines = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice('data: '.length))
  return JSON.parse(dataLines[dataLines.length - 1] ?? '{}')
}

describe('HTTP transport', () => {
  let close: (() => Promise<void>) | undefined

  afterEach(async () => {
    if (close) {
      await close()
      close = undefined
    }
  })

  // --- SESSION_TTL_MS ---

  test('SESSION_TTL_MS is exported from constants', async () => {
    const { SESSION_TTL_MS } = await import('../src/constants.js')
    expect(SESSION_TTL_MS).toBeGreaterThan(0)
  })

  // --- createApp shape ---

  test('createApp returns app, transports, and lastSeen', () => {
    const result = createApp()
    expect(result.app).toBeDefined()
    expect(result.transports).toBeInstanceOf(Map)
    expect(result.lastSeen).toBeInstanceOf(Map)
    expect(result.transports.size).toBe(0)
  })

  // --- GET /health ---

  test('GET /health returns 200 with status ok', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', service: 'eurlex-mcp-server', activeSessions: 0 })
  })

  // --- POST /mcp errors ---

  test('malformed JSON returns a JSON-RPC parse error without input or stack details', async () => {
    const srv = await startServer()
    close = srv.close
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"private-input":}',
    })
    const body = await res.text()
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(JSON.parse(body)).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } })
    expect(body).not.toMatch(/private-input|stack|node_modules|http\.ts/)
  })

  test('oversized JSON still returns 413', async () => {
    const srv = await startServer()
    close = srv.close
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(102_400) }),
    })
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({
      jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid HTTP request' },
    })
  })

  test('POST /mcp without initialize request returns 400', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/initialize/i)
  })

  test('POST /mcp with an unknown session ID and a non-initialize body returns 404', async () => {
    const srv = await startServer()
    close = srv.close
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': 'stale-session-from-previous-deploy',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
    })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({
      error:
        'Unknown or expired session ID — start a new session with an initialize request and no Mcp-Session-Id header',
    })
  })

  test('POST /mcp with a stale session ID but an initialize body starts a new session', async () => {
    const srv = await startServer()
    close = srv.close
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': 'stale-session-from-previous-deploy',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(INIT_BODY),
    })
    expect(res.status).toBe(200)
    const newId = res.headers.get('mcp-session-id')
    expect(newId).toBeTruthy()
    expect(newId).not.toBe('stale-session-from-previous-deploy')
    expect(srv.transports.has(newId!)).toBe(true)
  })

  test('unrecognized session IDs share the stateless IP rate limit', async () => {
    const srv = await startServer()
    close = srv.close
    for (let i = 0; i < 60; i++) {
      const res = await fetch(`${srv.baseUrl}/mcp`, { headers: { 'mcp-session-id': `expired-${i}` } })
      expect(res.status).toBe(404)
      await res.json()
    }
    const limited = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'server/discover', id: 1 }),
    })
    expect(limited.status).toBe(429)
  })

  // --- POST /mcp initialize ---

  test('POST /mcp with initialize returns 200 and session ID', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(INIT_BODY),
    })
    expect(res.status).toBe(200)

    const sessionId = res.headers.get('mcp-session-id')
    expect(sessionId).toBeTruthy()
    expect(srv.transports.size).toBe(1)
    expect(srv.lastSeen.size).toBe(1)
  })

  // --- POST /mcp session reuse ---

  test('POST /mcp reuses existing session and updates lastSeen', async () => {
    const srv = await startServer()
    close = srv.close

    // Initialize
    const initRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(INIT_BODY),
    })
    const sessionId = initRes.headers.get('mcp-session-id')!

    // Send initialized notification
    await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': sessionId,
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })

    const firstSeen = srv.lastSeen.get(sessionId)
    expect(firstSeen).toBeDefined()

    // Reuse session
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': sessionId,
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 2 }),
    })
    expect(res.status).toBe(200)
    expect(srv.lastSeen.get(sessionId)).toBeGreaterThanOrEqual(firstSeen!)
  })

  test('2026 discovery, listing, calling and cancellation need no session', async () => {
    const srv = await startServer()
    close = srv.close
    const client = new Client(
      { name: 'modern', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', srv.baseUrl))
    const search = vi.spyOn(sharedCellarClient, 'sparqlQuery')
    try {
      await client.connect(transport)
      expect((await client.listTools()).tools).toHaveLength(13)
      const guide = await client.callTool({ name: 'eurlex_guide', arguments: {} })
      expect(guide.structuredContent).toBeDefined()
      expect(transport.sessionId).toBeUndefined()
      expect(srv.transports.size).toBe(0)
      expect(srv.lastSeen.size).toBe(0)

      // Aborting a 2026 HTTP request closes its stream and must stop Cellar work.
      let signal: AbortSignal | undefined
      search.mockImplementationOnce(async () => {
        signal = currentSignal()
        await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()))
        throw signal?.reason
      })
      const controller = new AbortController()
      const pending = client.callTool(
        { name: 'eurlex_search', arguments: { query: 'example' } },
        { signal: controller.signal },
      )
      await vi.waitFor(() => expect(signal?.aborted).toBe(false))
      controller.abort()
      await expect(pending).rejects.toThrow()
      await vi.waitFor(() => expect(signal?.aborted).toBe(true))
    } finally {
      search.mockRestore()
      await client.close()
    }
  })

  test('slow 2026 tools/call sends an SSE keepalive before its result', async () => {
    const srv = await startServer()
    close = srv.close
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const search = vi.spyOn(sharedCellarClient, 'sparqlQuery').mockImplementationOnce(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
      return { results: [], sparql: '' }
    })
    try {
      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          'Mcp-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'eurlex_search',
        },
        body: JSON.stringify({
          jsonrpc: '2.0', method: 'tools/call', id: 1,
          params: {
            name: 'eurlex_search', arguments: { query: 'example' },
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientInfo': INIT_BODY.params.clientInfo,
              'io.modelcontextprotocol/clientCapabilities': {},
            },
          },
        }),
      })
      const body = await res.text()
      expect(search).toHaveBeenCalledOnce()
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      expect(body).toMatch(/^: keepalive\n\n[\s\S]*data: /)
      expect(JSON.parse(body.split('data: ').at(-1)!)).toMatchObject({
        id: 1, result: { structuredContent: { results: [], total: 0 } },
      })
    } finally {
      search.mockRestore()
      vi.useRealTimers()
    }
  })

  test('modern server factory failure logs the cause only on the server', async () => {
    const cause = new Error('test factory failure')
    const factory = vi.spyOn(server, 'createServer').mockImplementationOnce(() => { throw cause })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const srv = await startServer()
      close = srv.close
      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          'Mcp-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify({
          jsonrpc: '2.0', method: 'tools/list', id: 1,
          params: { _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': INIT_BODY.params.clientInfo,
            'io.modelcontextprotocol/clientCapabilities': {},
          } },
        }),
      })
      expect(factory).toHaveBeenCalledOnce()
      expect(res.status).toBe(500)
      expect(await res.text()).not.toContain(cause.message)
      expect(log.mock.calls.flat().map(String).join(' ')).toContain(cause.message)
    } finally {
      log.mockRestore()
      factory.mockRestore()
    }
  })

  test('modern claims without required metadata are not dispatched as legacy requests', async ({ onTestFinished }) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { log.mockRestore() })
    const srv = await startServer()
    close = srv.close
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', method: 'tools/list', id: 1,
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
      }),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ id: 1, error: { code: -32602 } })
    expect(srv.transports.size).toBe(0)
    expect(log).not.toHaveBeenCalled()
  })

  test('legacy tools/list uses the default or explicit JSON Schema 2020-12 dialect (#49)', async () => {
    const srv = await startServer()
    close = srv.close

    // Initialize
    const initRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(INIT_BODY),
    })
    const sessionId = initRes.headers.get('mcp-session-id')!

    // Send initialized notification
    await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': sessionId,
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })

    // tools/list
    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': sessionId,
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    })
    expect(res.status).toBe(200)

    const body = await parseJsonRpcResponse(res)
    const tools = (body.result as { tools: Array<Record<string, unknown>> }).tools

    expect(tools).toHaveLength(13)
    for (const tool of tools) {
      const inputSchema = tool.inputSchema as Record<string, unknown> | undefined
      const outputSchema = tool.outputSchema as Record<string, unknown> | undefined

      for (const schema of [inputSchema, outputSchema]) {
        expect(schema).toBeDefined()
        expect([undefined, 'https://json-schema.org/draft/2020-12/schema']).toContain(schema?.$schema)
      }
    }
  })

  // --- GET /mcp errors ---

  test('GET /mcp without session ID returns 400', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/mcp`)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Missing session ID' })
  })

  test('GET /mcp with an unknown session ID returns 404', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/mcp`, {
      headers: { 'mcp-session-id': 'nonexistent' },
    })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Unknown or expired session ID' })
  })

  // --- DELETE /mcp ---

  test('DELETE /mcp clears the legacy session and its expiry timestamp', async () => {
    const srv = await startServer()
    close = srv.close
    const init = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT_BODY),
    })
    const sid = init.headers.get('mcp-session-id')!
    expect(srv.transports.has(sid)).toBe(true)
    const deleted = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'DELETE', headers: { 'mcp-session-id': sid },
    })
    expect(deleted.ok).toBe(true)
    expect(srv.transports.has(sid)).toBe(false)
    expect(srv.lastSeen.has(sid)).toBe(false)
  })

  test('DELETE /mcp without session ID returns 400', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/mcp`, { method: 'DELETE' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Missing session ID' })
  })

  test('DELETE /mcp with an unknown session ID returns 404', async () => {
    const srv = await startServer()
    close = srv.close

    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'DELETE',
      headers: { 'mcp-session-id': 'nonexistent' },
    })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Unknown or expired session ID' })
  })

  // --- DNS rebinding protection (MCP_ALLOWED_HOSTS / MCP_ALLOWED_ORIGINS) ---

  describe('DNS rebinding protection', () => {
    let originalAllowedHosts: string | undefined
    let originalAllowedOrigins: string | undefined
    let warnSpy: ReturnType<typeof vi.spyOn> | undefined

    beforeEach(() => {
      originalAllowedHosts = process.env.MCP_ALLOWED_HOSTS
      originalAllowedOrigins = process.env.MCP_ALLOWED_ORIGINS
      delete process.env.MCP_ALLOWED_HOSTS
      delete process.env.MCP_ALLOWED_ORIGINS
    })

    afterEach(() => {
      if (originalAllowedHosts === undefined) delete process.env.MCP_ALLOWED_HOSTS
      else process.env.MCP_ALLOWED_HOSTS = originalAllowedHosts
      if (originalAllowedOrigins === undefined) delete process.env.MCP_ALLOWED_ORIGINS
      else process.env.MCP_ALLOWED_ORIGINS = originalAllowedOrigins
      warnSpy?.mockRestore()
      warnSpy = undefined
    })

    /**
     * Discovers a free port first, then builds the app with MCP_ALLOWED_HOSTS derived
     * from that port — needed because the allowed host list must match the real
     * host:port the test server ends up listening on.
     */
    function startServerWithAllowedHost(computeAllowedHosts: (port: number) => string) {
      return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
        let handler: ReturnType<typeof createApp>['app'] | undefined
        const server = http.createServer((req, res) => handler!(req, res))
        server.listen(0, () => {
          const addr = server.address() as { port: number }
          process.env.MCP_ALLOWED_HOSTS = computeAllowedHosts(addr.port)
          const built = createApp()
          handler = built.app
          resolve({
            baseUrl: `http://127.0.0.1:${addr.port}`,
            close: () => new Promise<void>((r) => server.close(() => r())),
          })
        })
      })
    }

    test('malformed Host without an allow-list returns a JSON-RPC 400 without a stack', async () => {
      const srv = await startServer()
      close = srv.close
      // fetch normalizes Host, so set the raw header with node:http.
      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        http.request(`${srv.baseUrl}/mcp`, {
          method: 'POST', headers: { Host: 'a b', 'Content-Type': 'application/json' },
        }, resolve).on('error', reject).end(JSON.stringify(INIT_BODY))
      })
      const body = await text(res)
      expect(res.statusCode).toBe(400)
      expect(res.headers['content-type']).toContain('application/json')
      expect(JSON.parse(body)).toMatchObject({ jsonrpc: '2.0', error: { code: expect.any(Number) } })
      expect(body).not.toMatch(/stack|node_modules|http\.ts/)
    })

    test('logs a one-line startup warning when MCP_ALLOWED_HOSTS is not set', () => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      createApp()

      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0]?.[0]).toMatch(/MCP_ALLOWED_HOSTS not set/i)
    })

    test('does not log a warning when MCP_ALLOWED_HOSTS is set', () => {
      process.env.MCP_ALLOWED_HOSTS = 'mcp.honeyfield.at'
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      createApp()

      expect(warnSpy).not.toHaveBeenCalled()
    })

    test('unset MCP_ALLOWED_HOSTS: initialize still works (unchanged behavior)', async () => {
      const srv = await startServer()
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(INIT_BODY),
      })
      expect(res.status).toBe(200)
    })

    test('rejects POST /mcp init with a non-allowed Host header', async () => {
      process.env.MCP_ALLOWED_HOSTS = 'mcp.honeyfield.at'
      const srv = await startServer()
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(INIT_BODY),
      })

      expect(res.status).toBe(403)
      const body = await res.json()
      expect(body.error.message).toMatch(/host/i)
      expect(srv.transports.size).toBe(0)
    })

    test('accepts POST /mcp init with an allowed Host header (exact host:port match)', async () => {
      const srv = await startServerWithAllowedHost((port) => `127.0.0.1:${port}`)
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(INIT_BODY),
      })

      expect(res.status).toBe(200)
      expect(res.headers.get('mcp-session-id')).toBeTruthy()
    })

    test('rejects when the allowed host omits the port the server listens on (exact match required)', async () => {
      // Pins down that allowedHosts must match the Host header verbatim, including
      // the port — this is what makes the README's MCP_ALLOWED_HOSTS=mcp.honeyfield.at
      // example correct only because production runs on the default HTTPS port (443),
      // which browsers omit from the Host header.
      const srv = await startServerWithAllowedHost(() => '127.0.0.1')
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(INIT_BODY),
      })

      expect(res.status).toBe(403)
    })

    test('parses comma-separated MCP_ALLOWED_HOSTS entries and trims whitespace', async () => {
      const srv = await startServerWithAllowedHost((port) => `  example.com , 127.0.0.1:${port}  `)
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(INIT_BODY),
      })

      expect(res.status).toBe(200)
    })

    test('rejects a non-allowed Origin header when MCP_ALLOWED_ORIGINS is set', async () => {
      process.env.MCP_ALLOWED_ORIGINS = 'https://allowed.example'
      const srv = await startServerWithAllowedHost((port) => `127.0.0.1:${port}`)
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify(INIT_BODY),
      })

      expect(res.status).toBe(403)
      const body = await res.json()
      expect(body.error.message).toMatch(/origin/i)
    })

    test('accepts a matching Origin header when MCP_ALLOWED_ORIGINS is set', async () => {
      process.env.MCP_ALLOWED_ORIGINS = 'https://allowed.example'
      const srv = await startServerWithAllowedHost((port) => `127.0.0.1:${port}`)
      close = srv.close

      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Origin: 'https://allowed.example',
        },
        body: JSON.stringify(INIT_BODY),
      })

      expect(res.status).toBe(200)
    })

    test.each([
      'null', 'malformed', 'https://untrusted.example',
      'https://allowed.example:444', 'http://allowed.example',
    ])(
      'rejects Origin %s before routing modern requests',
      async (origin) => {
        process.env.MCP_ALLOWED_ORIGINS = 'https://allowed.example'
        const srv = await startServerWithAllowedHost((port) => `127.0.0.1:${port}`)
        close = srv.close
        const res = await fetch(`${srv.baseUrl}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: origin },
          body: JSON.stringify({
            jsonrpc: '2.0', method: 'server/discover', id: 1,
            params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
          }),
        })
        expect(res.status).toBe(403)
      },
    )
  })
})
