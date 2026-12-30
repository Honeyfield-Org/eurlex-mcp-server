import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { DOCUMENT_CACHE_TTL_MS, IDENTIFIER_CACHE_TTL_MS } from '../src/constants.js'
import { CellarClient } from '../src/services/cellarClient.js'
import * as utils from '../src/utils.js'

const celex = '32016R0679'
const version = '02016R0679-20160504'
const raw = '<p>Article 1</p>\n<p>Scope &amp; &lt;literal&gt;</p>'
const fetchMock = vi.fn()
const lookup = (id: string) => Response.json({ results: { bindings: [{ celex: { value: id } }] } })
let now: number
let client: CellarClient

beforeEach(() => {
  now = 0
  client = new CellarClient({ now: () => now, retryDelayFn: async () => {} })
  vi.stubGlobal('fetch', fetchMock.mockReset())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// The handlers import a process-wide client. Reload them together so tests
// can serve different fixtures for the same document without sharing cached text.
async function freshHandlers() {
  vi.resetModules()
  const { handleEurlexFetch } = await import('../src/tools/fetch.js')
  const { handleEurlexStructure } = await import('../src/tools/structure.js')
  const utilities = await import('../src/utils.js')
  return { handleEurlexFetch, handleEurlexStructure, utilities }
}

it.each([
  [celex, '32016R0679'],
  ['12016E/TXT', '12016E%2FTXT'],
  ['52016XC0719(05)', '52016XC0719%2805%29'],
  ['52016XC0317(01)R(01)', '52016XC0317%2801%29R%2801%29'],
])('encodes %s in downloads, notices and source links', async (id, segment) => {
  const { handleEurlexFetch, handleEurlexStructure } = await freshHandlers()
  const input = { celex_id: id, language: 'ENG' }
  const expected = `https://publications.europa.eu/resource/celex/${segment}`
  fetchMock.mockResolvedValueOnce(new Response(raw))
  const page = await handleEurlexFetch({ ...input, format: 'plain', max_chars: 1000, offset: 0 })
  const structure = await handleEurlexStructure(input)
  fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
  await client.effectDatesQuery(id)
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([expected, expected])
  expect(page.structuredContent).toMatchObject({ celex_id: id, source_url: expected })
  expect(structure.structuredContent).toMatchObject({ celex_id: id, source_url: expected })
})

it('shares a lazy plain rendition across outline and pagination without decoding twice', async () => {
  const { handleEurlexFetch, handleEurlexStructure, utilities } = await freshHandlers()
  const strip = vi.spyOn(utilities, 'stripHtml')
  fetchMock.mockImplementation(async () => new Response(raw))
  const input = { celex_id: celex, language: 'ENG', max_chars: 1000, offset: 0 }
  const xhtml = await handleEurlexFetch({ ...input, format: 'xhtml' })
  expect(xhtml.structuredContent?.content).toBe(raw)
  expect(strip).not.toHaveBeenCalled()
  const outline = await handleEurlexStructure({ celex_id: celex, language: 'ENG' })
  const offset = outline.structuredContent!.outline[0].offset
  const page = await handleEurlexFetch({ ...input, offset, format: 'plain' })
  expect(page.structuredContent?.content).toBe('Article 1\nScope & <literal>')
  expect(page.structuredContent?.total_chars).toBe(outline.structuredContent!.total_chars)
  expect(strip).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('uses a fresh handler cache for the same CELEX and jumps to a nonzero offset', async () => {
  const { handleEurlexFetch, handleEurlexStructure } = await freshHandlers()
  const html = '<p>Intro &amp; context</p>\n<p>Article 5</p>\n<p>Principles</p>'
  fetchMock.mockResolvedValueOnce(new Response(html))
  const input = { celex_id: celex, language: 'ENG' }
  const outline = await handleEurlexStructure(input)
  const offset = outline.structuredContent!.outline[0].offset
  expect(offset).toBe('Intro & context\n'.length)
  const page = await handleEurlexFetch({ ...input, offset, format: 'plain', max_chars: 1000 })
  expect(page.structuredContent?.content).toBe('Article 5\nPrinciples')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('a reader joining during the final backoff shares only the remaining attempt', async () => {
  fetchMock.mockImplementation(async () => new Response('', { status: 503 }))
  let late!: Promise<string>
  const reader = new CellarClient({
    retryDelayFn: async () => {
      if (fetchMock.mock.calls.length === 2) {
        late = reader.fetchDocument(celex, 'ENG', 'plain')
      }
    },
  })
  await expect(reader.fetchDocument(celex, 'ENG')).rejects.toThrow('Fetch error: 503')
  await expect(late).rejects.toThrow('Fetch error: 503')
  expect(fetchMock).toHaveBeenCalledTimes(3)
})

it.each([404, 406])('keeps the original HTTP %i error as the cause', async (status) => {
  fetchMock.mockResolvedValueOnce(new Response('', { status }))
  await expect(client.fetchDocument(celex, 'ENG')).rejects.toMatchObject({
    status,
    cause: expect.objectContaining({
      status,
      message: `Fetch error: ${status}`,
      stack: expect.any(String),
    }),
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('separates languages and versions, and expires raw and plain together', async () => {
  fetchMock.mockImplementation(
    async () => new Response('<p>' + fetchMock.mock.calls.length + '</p>'),
  )
  expect(await client.fetchDocument(celex, 'ENG', 'plain')).toBe('1')
  expect(await client.fetchDocument(celex, 'DEU', 'plain')).toBe('2')
  expect(await client.fetchDocument(version, 'ENG', 'plain')).toBe('3')
  now = DOCUMENT_CACHE_TTL_MS - 1
  expect(await client.fetchDocument(celex, 'ENG')).toBe('<p>1</p>')
  now++
  expect(await client.fetchDocument(celex, 'ENG', 'plain')).toBe('4')
  expect(await client.fetchDocument(celex, 'ENG')).toBe('<p>4</p>')
})

it('shares a download and its retry sequence across formats, but forgets failure', async () => {
  fetchMock.mockImplementation(async () => new Response('', { status: 503 }))
  const reads = [client.fetchDocument(celex, 'ENG'), client.fetchDocument(celex, 'ENG', 'plain')]
  for (const result of await Promise.allSettled(reads)) expect(result.status).toBe('rejected')
  expect(fetchMock).toHaveBeenCalledTimes(3)
  fetchMock.mockResolvedValueOnce(new Response(raw))
  expect(await client.fetchDocument(celex, 'ENG')).toBe(raw)
  expect(fetchMock).toHaveBeenCalledTimes(4)
})

it('reuses a dated document across consolidated and direct reads', async () => {
  fetchMock.mockResolvedValueOnce(lookup(version)).mockResolvedValueOnce(new Response(raw))
  const result = await client.fetchConsolidated('reg', 2016, 679, 'ENG', '2020-01-01', 'plain')
  expect(result.content).toBe(utils.stripHtml(raw))
  expect(await client.fetchDocument(version, 'ENG')).toBe(raw)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('coalesces canonical ELI and OJ variants, keeping dates distinct and expiring mappings', async () => {
  const short = 'reg/2016/679'
  const full = 'https://data.europa.eu/eli/reg/2016/679/oj'
  fetchMock.mockImplementation(async () => lookup(celex))
  expect(
    await Promise.all([client.resolveEliToCelex(short), client.resolveEliToCelex(full)]),
  ).toEqual([celex, celex])
  await client.resolveEliToCelex(full)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  fetchMock.mockResolvedValueOnce(lookup(version))
  expect(await client.resolveEliToCelex(short + '/2016-05-04')).toBe(version)
  const oj = 'OJ:L_202401689'
  fetchMock.mockImplementation(async () => lookup('32024R1689'))
  await Promise.all([client.resolveOjRefToCelex(oj), client.resolveOjRefToCelex(oj.toLowerCase())])
  expect(await client.resolveOjRefToCelex(oj)).toBe('32024R1689')
  expect(fetchMock).toHaveBeenCalledTimes(3)
  now = IDENTIFIER_CACHE_TTL_MS
  await client.resolveOjRefToCelex(oj)
  await client.resolveEliToCelex(short)
  expect(fetchMock).toHaveBeenCalledTimes(5)
})

it('does not cache unresolved identifiers or transport errors', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    .mockResolvedValueOnce(new Response('', { status: 400 }))
    .mockResolvedValueOnce(lookup(celex))
  const resolve = () => client.resolveEliToCelex('reg/2016/679')
  await expect(resolve()).rejects.toThrow('Could not resolve')
  await expect(resolve()).rejects.toThrow('400')
  expect(await resolve()).toBe(celex)
})

it('coalesces existing metadata and notice misses without sharing mutable results', async () => {
  fetchMock.mockImplementation(async (_url, init) =>
    init.method === 'POST'
      ? Response.json({ results: { bindings: [{ authors: { value: 'A' } }] } })
      : new Response('', { status: 404 }),
  )
  const read = () =>
    Promise.all([client.metadataQuery(celex, 'ENG'), client.effectDatesQuery(celex)])
  const [a, b] = await Promise.all([read(), read()])
  a[0].authors.push('B')
  expect(b[0].authors).toEqual(['A'])
  expect((await read())[0].authors).toEqual(['A'])
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it.each(['direct', 'consolidated'])(
  'strips scripts, styles and tags from %s plain text',
  async (kind) => {
    const html =
      '<html><script>if (a > b) { alert("x") }</script><p>Hello</p><style>.foo > .bar { color: red }</style></html>'
    if (kind === 'consolidated') fetchMock.mockResolvedValueOnce(lookup(version))
    fetchMock.mockResolvedValueOnce(new Response(html))
    const text =
      kind === 'direct'
        ? await client.fetchDocument(celex, 'ENG', 'plain')
        : (await client.fetchConsolidated('reg', 2016, 679, 'ENG', '2020-01-01', 'plain')).content
    expect(text).toBe('Hello')
  },
)

it('preserves caller-specific diagnostics on a shared 404 and permits a fresh fetch', async () => {
  fetchMock.mockResolvedValueOnce(lookup(version))
  await client.listConsolidatedCelexes('reg', 2016, 679)
  let finish!: (response: Response) => void
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  const direct = client.fetchDocument(version, 'ENG')
  const consolidated = client.fetchConsolidated('reg', 2016, 679, 'ENG', '2020-01-01')
  // Let the consolidated path finish its cached version selection.
  await new Promise((resolve) => setImmediate(resolve))
  finish(new Response('', { status: 404 }))
  await Promise.all([
    expect(direct).rejects.toThrow('Document not found'),
    expect(consolidated).rejects.toThrow('No consolidated version available'),
  ])
  expect(fetchMock).toHaveBeenCalledTimes(2)
  fetchMock.mockResolvedValueOnce(new Response(raw))
  expect(await client.fetchDocument(version, 'ENG')).toBe(raw)
})

it('shares unresolved aliases but reports each caller’s original identifier', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
  const short = 'reg/1800/999'
  const full = 'https://data.europa.eu/eli/reg/1800/999/oj'
  await Promise.all(
    [short, full].map((eli) =>
      expect(client.resolveEliToCelex(eli)).rejects.toThrow('ELI "' + eli + '"'),
    ),
  )
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('coalesces EuroVoc fallback and version lists and isolates the returned lists', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    .mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    .mockResolvedValueOnce(
      Response.json({ results: { bindings: [{ concept: { value: 'uri' }, name: { value: 'data protection' } }] } }),
    )
    .mockResolvedValueOnce(lookup(version))
  const label = () => client.resolveEurovocLabel('data protection', 'DEU')
  expect(await Promise.all([label(), label()])).toEqual(['uri', 'uri'])
  const versions = () => client.listConsolidatedCelexes('reg', 2016, 679)
  const [a, b] = await Promise.all([versions(), versions()])
  a.pop()
  expect(b).toEqual([version])
  expect(await versions()).toEqual([version])
  expect(fetchMock).toHaveBeenCalledTimes(4)
})
