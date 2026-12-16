import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CellarClient } from '../src/services/cellarClient.js'

const celex = '52021PC0206'
const base =
  'http://publications.europa.eu/resource/cellar/e0649735-a372-11eb-9585-01aa75ed71a1.0001.03'
const part = (n: number) => base + '/DOC_' + n
const choices = (...urls: string[]) =>
  new Response(
    '<ul>' +
      urls.map((url) => '<li title="item"><a href="' + url + '">doc</a></li>').join('') +
      '</ul>',
    { status: 300 },
  )
const fetchMock = vi.fn()
let client: CellarClient

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock.mockReset())
  client = new CellarClient({ retryDelayFn: async () => {} })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

it('loads non-contiguous parts once in numeric order and shares them across formats', async () => {
  fetchMock
    .mockResolvedValueOnce(choices(part(10), part(1), part(3), part(3)))
    .mockResolvedValueOnce(new Response('<p>Proposal</p>'))
    .mockResolvedValueOnce(new Response('<p>Annex A</p>'))
    .mockResolvedValueOnce(new Response('<p>Annex B</p>'))
  const [plain, raw] = await Promise.all([
    client.fetchDocument(celex, 'ENG', 'plain'),
    client.fetchDocument(celex, 'ENG'),
  ])
  expect(plain).toMatch(/Proposal\s+Annex A\s+Annex B/)
  expect(raw).toContain('<p>Annex B</p>')
  expect(fetchMock.mock.calls.slice(1).map(([url]) => url)).toEqual(
    [1, 3, 10].map((n) => part(n).replace('http:', 'https:')),
  )
  for (const [, init] of fetchMock.mock.calls.slice(1)) {
    expect(init.redirect).toBe('manual')
    expect(init.headers['Accept-Language']).toBe('en')
  }
})

it.each([
  [],
  [part(3)],
  [part(1), part(2).replace('europa.eu', 'europa.eu.example.org')],
  [part(1), part(2).replace('.0001.', '.0002.')],
  [part(1), part(2) + '?variant=other'],
  [part(1), part(2) + '/../other'],
])('rejects ambiguous choices without returning a partial document %#', async (...links) => {
  fetchMock.mockResolvedValueOnce(choices(...links))
  await expect(client.fetchDocument(celex, 'ENG')).rejects.toThrow(
    /52021PC0206.*HTTP 300.*eur-lex.europa.eu/,
  )
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it.each([200, 202, 503])(
  'retries the whole rendition after an empty or transient annex response (HTTP %i)',
  async (status) => {
    fetchMock
      .mockResolvedValueOnce(choices(part(1), part(3)))
      .mockResolvedValueOnce(new Response('First draft'))
      .mockResolvedValueOnce(new Response('  ', { status }))
      .mockResolvedValueOnce(choices(part(1), part(3)))
      .mockResolvedValueOnce(new Response('Final draft'))
      .mockResolvedValueOnce(new Response('Annex'))
    const text = await client.fetchDocument(celex, 'ENG')
    expect(text).toMatch(/Final draft\s+Annex/)
    expect(text).not.toContain('First draft')
    expect(fetchMock).toHaveBeenCalledTimes(6)
  },
)

it.each([300, 302, 404, 406])(
  'identifies an unavailable part (HTTP %i) without misreporting a missing work',
  async (status) => {
    fetchMock
      .mockResolvedValueOnce(choices(part(1), part(3)))
      .mockResolvedValueOnce(new Response('Proposal'))
      .mockResolvedValueOnce(new Response('', { status }))
    await expect(client.fetchDocument(celex, 'ENG')).rejects.toThrow(
      /52021PC0206.*DOC_3.*eur-lex.europa.eu/,
    )
    expect(fetchMock).toHaveBeenCalledTimes(3)
  },
)

it('rejects binary items instead of caching their bytes as document text', async () => {
  fetchMock
    .mockResolvedValueOnce(choices(part(1), part(3)))
    .mockResolvedValueOnce(new Response('Proposal'))
    .mockResolvedValueOnce(new Response('PDF', { headers: { 'Content-Type': 'application/pdf' } }))
  await expect(client.fetchDocument(celex, 'ENG')).rejects.toThrow(/52021PC0206.*DOC_3/)
})
