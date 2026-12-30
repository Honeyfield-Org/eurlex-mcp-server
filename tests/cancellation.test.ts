import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createServer } from '../src/server.js'

// Real server, tool handlers and shared Cellar client. Only fetch is mocked (audit A18).
const mockFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
let client: Client

beforeEach(async () => {
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  client = new Client({ name: 'test', version: '1' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([createServer().connect(serverSide), client.connect(clientSide)])
  vi.useFakeTimers()
})

afterEach(async () => {
  vi.useRealTimers()
  await client.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Like real fetch: stays pending until its signal aborts. */
function hang(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init.signal as AbortSignal
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
  })
}

function call(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const result = client.callTool({ name, arguments: args }, undefined, { signal })
  result.catch(() => undefined)
  return result
}

const flush = () => vi.advanceTimersByTimeAsync(0)
const signalOf = (index: number) => mockFetch.mock.calls[index][1].signal as AbortSignal
const isSparql = (init: RequestInit) => init.method === 'POST'
const metadataRow = () =>
  Response.json({
    results: { bindings: [{ title: { type: 'literal', value: 'Base act' } }] },
  })

describe('optional metadata', () => {
  it('returns the base data before the client timeout when the notice hangs', async () => {
    mockFetch.mockImplementation(async (url, init) =>
      isSparql(init) ? metadataRow() : hang(url, init),
    )
    const result = call('eurlex_metadata', { celex_id: '32000R0001' })
    let settled = false
    void result.then(() => (settled = true), () => (settled = true))

    await vi.advanceTimersByTimeAsync(15_000)
    expect(settled).toBe(true)
    expect((await result).structuredContent).toMatchObject({ title: 'Base act', dates_effect: [] })

    const calls = mockFetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockFetch).toHaveBeenCalledTimes(calls)
  })

  it('keeps waiting for optional data while the base query is still running', async () => {
    let answerBase = (_response: Response): void => undefined
    let answerNotice = (_response: Response): void => undefined
    mockFetch.mockImplementation(
      (_url, init) =>
        new Promise((resolve) => {
          if (isSparql(init)) answerBase = resolve
          else answerNotice = resolve
        }),
    )
    const result = call('eurlex_metadata', { celex_id: '32000R0002' })
    await vi.advanceTimersByTimeAsync(20_000)
    const notice = mockFetch.mock.calls.findIndex(([, init]) => !isSparql(init))
    expect(signalOf(notice).aborted).toBe(false)
    answerNotice(new Response('<NOTICE/>'))
    await flush()
    answerBase(metadataRow())
    expect((await result).structuredContent).toMatchObject({ title: 'Base act' })
    expect(console.error).not.toHaveBeenCalled()
  })

  it('stops optional requests when the base query fails', async () => {
    mockFetch.mockImplementation(async (url, init) =>
      isSparql(init) ? new Response('', { status: 400 }) : hang(url, init),
    )
    const result = await call('eurlex_metadata', { celex_id: '32000R0003' })
    await flush()
    expect(result.isError).toBe(true)
    const notice = mockFetch.mock.calls.findIndex(([, init]) => !isSparql(init))
    expect(signalOf(notice).aborted).toBe(true)
  })
})

it('returns the NIM page with an unknown total and aborts a hanging COUNT', async () => {
  const celex = '72022L2555DEU_202500123'
  const isCount = (init: RequestInit) => String(init.body).includes('COUNT(')
  mockFetch.mockImplementation(async (url, init) => {
    if (isCount(init)) return hang(url, init)
    return Response.json({
      results: { bindings: [{ celex: { value: celex }, cc: { value: 'DEU' } }] },
    })
  })
  const result = call('eurlex_transposition', { celex_id: '32022L2555' })
  await vi.advanceTimersByTimeAsync(15_000)
  const count = mockFetch.mock.calls.findIndex(([, init]) => isCount(init))
  expect(count).toBeGreaterThanOrEqual(0)
  expect.soft(signalOf(count).aborted).toBe(true)
  const response = await Promise.race([result, undefined])
  expect(response?.structuredContent).toMatchObject({
    returned: 1,
    results: [{ celex, country: 'DE' }],
    total_found: null,
  })
})

describe('MCP cancellation', () => {
  it.each([
    ['eurlex_search', { query: 'cancelled search' }],
    ['eurlex_fetch', { celex_id: '32000R0010' }],
    ['eurlex_metadata', { celex_id: '32000R0011' }],
    ['eurlex_citations', { celex_id: '32000R0012' }],
    ['eurlex_preparatory', { celex_id: '32000R0013' }],
    ['eurlex_by_eurovoc', { concept: 'cancelled concept' }],
    ['eurlex_consolidated', { doc_type: 'reg', year: 2000, number: 14 }],
    ['eurlex_case_law', { related_celex: '32000R0015' }],
    ['eurlex_transposition', { celex_id: '32000L0016' }],
    ['eurlex_structure', { celex_id: '32000R0017' }],
    ['eurlex_summary', { celex_id: '32000R0018' }],
    ['eurlex_sparql', { query: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 1' }],
  ])('%s aborts its requests and does not retry', async (name, args) => {
    mockFetch.mockImplementation(hang)
    const controller = new AbortController()
    const result = call(name, args, controller.signal)
    await flush()
    const calls = mockFetch.mock.calls.length
    expect(calls).toBeGreaterThan(0)

    controller.abort()
    await expect(result).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mockFetch).toHaveBeenCalledTimes(calls)
    for (let i = 0; i < calls; i++) expect(signalOf(i).aborted).toBe(true)
  })

  it('starts no further attempt when cancelled during backoff', async () => {
    mockFetch.mockImplementation(async () => new Response('', { status: 503 }))
    const controller = new AbortController()
    void call('eurlex_search', { query: 'backoff' }, controller.signal)
    await vi.advanceTimersByTimeAsync(100)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    controller.abort()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it.each([0, 1])('detaches only cancelled reader %i from a shared download', async (cancelled) => {
    let answer = (_response: Response): void => undefined
    mockFetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const controllers = [new AbortController(), new AbortController()]
    const args = { celex_id: `32000R002${cancelled}` }
    const readers = controllers.map(({ signal }) => call('eurlex_fetch', args, signal))
    await flush()
    expect(mockFetch).toHaveBeenCalledTimes(1)

    controllers[cancelled].abort()
    await expect(readers[cancelled]).rejects.toThrow()
    await flush()
    expect(signalOf(0).aborted).toBe(false)

    answer(new Response('<p>Shared text</p>'))
    const survivor = await readers[1 - cancelled]
    expect(JSON.stringify(survivor.structuredContent)).toContain('Shared text')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('stops a shared download without readers and lets the next caller start again', async () => {
    mockFetch.mockImplementation(hang)
    const controllers = [new AbortController(), new AbortController()]
    const args = { celex_id: '32000R0030' }
    for (const { signal } of controllers) void call('eurlex_fetch', args, signal)
    await flush()
    controllers.forEach((controller) => controller.abort())
    await flush()
    expect(signalOf(0).aborted).toBe(true)

    mockFetch.mockImplementation(async () => new Response('<p>Fresh text</p>'))
    const result = await call('eurlex_fetch', args)
    expect(JSON.stringify(result.structuredContent)).toContain('Fresh text')
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})
