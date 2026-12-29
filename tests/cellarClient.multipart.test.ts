import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CellarClient } from '../src/services/cellarClient.js'

const celex = '52021PC0206'
const base =
  'http://publications.europa.eu/resource/cellar/e0649735-a372-11eb-9585-01aa75ed71a1.0001.03'
const part = (n: number) => base + '/DOC_' + n
const alternate = part(9).replace('.03/', '.01/')
const xhtml = 'application/xhtml+xml; charset=UTF-8'
const html = 'text/html; type=simplified'
const head = (mime: string) => new Response(null, { headers: { 'Content-Type': mime } })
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
  [part(1), part(2), alternate],
  [part(2), alternate, alternate.replace('.01/', '.04/')],
  [part(1), part(2) + '?variant=other'],
  [part(1), part(2) + '/../other'],
])('rejects ambiguous choices without returning a partial document %#', async (...links) => {
  fetchMock.mockResolvedValueOnce(choices(...links))
  await expect(client.fetchDocument(celex, 'ENG')).rejects.toThrow(
    /52021PC0206.*HTTP 300.*eur-lex.europa.eu/,
  )
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it.each([true, false])('selects only the XHTML rendition, XHTML first: %s (#134)', async (first) => {
  const links = first ? [alternate, part(2)] : [part(2), alternate]
  fetchMock
    .mockResolvedValueOnce(choices(...links))
    .mockResolvedValueOnce(head(first ? xhtml : html))
    .mockResolvedValueOnce(head(first ? html : xhtml))
    .mockResolvedValueOnce(new Response('<p>Judgment</p>', { headers: { 'Content-Type': xhtml } }))
  const id = '62011TJ0237'
  expect(await client.fetchDocument(id, 'ENG')).toBe('<p>Judgment</p>')
  expect(await client.fetchDocument(id, 'ENG', 'plain')).toContain('Judgment')
  expect(fetchMock.mock.calls.slice(1).map(([url, init]) => [url, init.method ?? 'GET'])).toEqual([
    ...links.map((url) => [url.replace('http:', 'https:'), 'HEAD']),
    [alternate.replace('http:', 'https:'), 'GET'],
  ])
  for (const [, init] of fetchMock.mock.calls.slice(1)) {
    expect(init.redirect).toBe('manual')
    expect(init.headers['Accept-Language']).toBe('en')
    expect(init.signal).toBe(fetchMock.mock.calls[0][1].signal)
  }
})

it.each([
  [xhtml, xhtml, 200],
  [html, html, 200],
  [xhtml, html, 302],
  [xhtml, html, 404],
] as const)('rejects unclear alternatives %# without downloading either', async (a, b, status) => {
  fetchMock
    .mockResolvedValueOnce(choices(alternate, part(2)))
    .mockResolvedValueOnce(head(a))
    .mockResolvedValueOnce(new Response(null, { status, headers: { 'Content-Type': b } }))
  await expect(client.fetchDocument('62011TJ0237', 'ENG')).rejects.toThrow(/HTTP 300/)
  expect(fetchMock).toHaveBeenCalledTimes(3)
})

it.each([202, 503])('retries the rendition on HEAD status %i', async (status) => {
  fetchMock
    .mockResolvedValueOnce(choices(alternate, part(2)))
    .mockResolvedValueOnce(head(xhtml))
    .mockResolvedValueOnce(new Response(null, { status }))
    .mockResolvedValueOnce(new Response('Judgment'))
  expect(await client.fetchDocument('62011TJ0237', 'ENG')).toBe('Judgment')
  expect(fetchMock.mock.calls[3][0]).toBe(fetchMock.mock.calls[0][0])
})

it('rejects an item that switches to simplified HTML after the HEAD check', async () => {
  fetchMock
    .mockResolvedValueOnce(choices(alternate, part(2)))
    .mockResolvedValueOnce(head(xhtml))
    .mockResolvedValueOnce(head(html))
    .mockResolvedValueOnce(new Response('Simplified', { headers: { 'Content-Type': html } }))
  await expect(client.fetchDocument('62011TJ0237', 'ENG')).rejects.toThrow(/DOC_9/)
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
