import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer } from '../src/server.js'
import { CellarClient } from '../src/services/cellarClient.js'

const mockFetch = vi.fn()

beforeEach(() => {
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
})

describe('buildEurovocQuery()', () => {
  it('E4 – only accepts URIs, no longer contains label resolution logic', () => {
    const client = new CellarClient()
    // buildEurovocQuery now only accepts URIs — passing a label should throw
    expect(() => {
      client.buildEurovocQuery('artificial intelligence', 'any', 'ENG', 10)
    }).toThrow()
  })

  it('E5 – uses a direct EuroVoc concept URI', () => {
    const client = new CellarClient()
    const sparql = client.buildEurovocQuery('http://eurovoc.europa.eu/4424', 'any', 'ENG', 10)

    expect(sparql).toContain('http://eurovoc.europa.eu/4424')
    expect(sparql).not.toContain('skos:prefLabel')
    expect(sparql).not.toContain('CONTAINS')
  })

  it('E6 – applies resource_type filter when not any', () => {
    const client = new CellarClient()
    const sparql = client.buildEurovocQuery('http://eurovoc.europa.eu/4424', 'REG', 'DEU', 10)

    expect(sparql).toContain('resource-type/REG')
  })

  it('E12 – rejects URI with SPARQL injection characters', () => {
    const client = new CellarClient()
    const maliciousUri = 'http://evil.example.org/concept> . ?x ?y ?z . <http://foo'

    expect(() => {
      client.buildEurovocQuery(maliciousUri, 'any', 'ENG', 10)
    }).toThrow()
  })
})

describe('resolveEurovocLabel()', () => {
  it('sends a lightweight SPARQL query to resolve label to URI', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [{ concept: { type: 'uri', value: 'http://eurovoc.europa.eu/4424' } }],
        },
      }),
    })

    const client = new CellarClient()
    const uri = await client.resolveEurovocLabel('artificial intelligence', 'ENG')

    expect(uri).toBe('http://eurovoc.europa.eu/4424')

    const sparqlSent = mockFetch.mock.calls[0][1].body as string
    expect(sparqlSent).toContain('"artificial intelligence"@en')
    expect(sparqlSent).toContain('skos:prefLabel')
    expect(sparqlSent).toContain('LIMIT 2')
    expect(sparqlSent).not.toContain('CONTAINS')
    expect(sparqlSent).toContain('STRSTARTS(STR(?concept), "http://eurovoc.europa.eu/")')
    // Should NOT contain document-related predicates
    expect(sparqlSent).not.toContain('work_is_about_concept_eurovoc')
  })

  it('propagates a timeout error instead of silently returning null (no catch-all)', async () => {
    // AbortError/TimeoutError is retryable; mock it for every attempt so retries
    // are exhausted (1 initial + 2 retries) and the actionable timeout error surfaces.
    mockFetch.mockRejectedValue(new DOMException('The operation was aborted', 'AbortError'))

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.resolveEurovocLabel('something slow', 'DEU')).rejects.toThrow(
      /SPARQL query timed out/,
    )
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('propagates a network error instead of silently returning null (no catch-all)', async () => {
    mockFetch.mockRejectedValue(new TypeError('fetch failed'))

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.resolveEurovocLabel('something', 'DEU')).rejects.toThrow('fetch failed')
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('propagates a 5xx SPARQL error instead of silently returning null (no catch-all)', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, statusText: 'Internal Server Error' })

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.resolveEurovocLabel('something', 'DEU')).rejects.toThrow(
      'SPARQL endpoint error: 500',
    )
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('returns null when no concept matches the label (in either the request language or the cross-language fallback)', async () => {
    // Exact, local substring and cross-language substring all miss.
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })

    const client = new CellarClient()
    const uri = await client.resolveEurovocLabel('xyznonexistent123', 'DEU')

    expect(uri).toBeNull()
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('escapes special characters in the label (in both the request-language and fallback query)', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })

    const client = new CellarClient()
    await client.resolveEurovocLabel('data "protection', 'DEU')

    expect(mockFetch).toHaveBeenCalledTimes(3)
    for (const [, init] of mockFetch.mock.calls) {
      expect(init.body).toContain('data \\"protection')
      expect(init.body).not.toContain('data "protection')
    }
  })
})

// ===========================================================================
// resolveEurovocLabel() cross-language fallback (Task 7b)
//
// Live-smoke finding: concept="data protection" with the DEU default returned
// a silent 0 because the request-language-only query only matches German
// labels. EuroVoc concept URIs are language-independent, so a label match in
// ANY official language resolves the exact same concept — the fallback below
// removes the false "concept doesn't exist" impression for a plain language
// mismatch.
// ===========================================================================
describe('resolveEurovocLabel() cross-language fallback', () => {
  it('falls back to a language-unfiltered query when the request language has no match, and returns that hit', async () => {
    // Both exact and substring attempts in German miss.
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
    // Cross-language fallback, no LANG filter — finds the English label.
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: { bindings: [{ concept: { type: 'uri', value: 'http://eurovoc.europa.eu/5181' }, name: { value: 'data protection' } }] },
      }),
    })

    const client = new CellarClient()
    const uri = await client.resolveEurovocLabel('data protection', 'DEU')

    expect(uri).toBe('http://eurovoc.europa.eu/5181')
    expect(mockFetch).toHaveBeenCalledTimes(3)

    const firstQuery = mockFetch.mock.calls[1][1].body as string
    const secondQuery = mockFetch.mock.calls[2][1].body as string

    expect(mockFetch.mock.calls[0][1].body).toContain('"data protection"@de')
    // After an exact miss, try a substring in the request language first.
    expect(firstQuery).toContain('a <http://eurovoc.europa.eu/schema#ThesaurusConcept>')
    expect(secondQuery).toContain('a <http://eurovoc.europa.eu/schema#ThesaurusConcept>')
    expect(firstQuery).toContain('FILTER(LANG(?label) = "de")')

    // The fallback must NOT filter by language at all...
    expect(secondQuery).not.toContain('FILTER(LANG(')
    // ...but must keep the EuroVoc namespace filter, the label match, and the
    // same exact-match-preferred ORDER BY as the local substring query.
    expect(secondQuery).toContain('STRSTARTS(STR(?concept), "http://eurovoc.europa.eu/")')
    expect(secondQuery).toContain('CONTAINS(LCASE(STR(?label)), LCASE("data protection"))')
    expect(secondQuery).toContain('ORDER BY DESC(MAX(IF(LCASE(STR(?label)) = LCASE("data protection"), 1, 0))) ?concept')
  })

  it('does not fall back when the request-language query already finds a match (only 1 fetch call)', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: { bindings: [{ concept: { type: 'uri', value: 'http://eurovoc.europa.eu/5181' } }] },
      }),
    })

    const client = new CellarClient()
    const uri = await client.resolveEurovocLabel('Datenschutz', 'DEU')

    expect(uri).toBe('http://eurovoc.europa.eu/5181')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('caches the fallback result under the plain label|language key: a repeat call does not re-fetch', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: { bindings: [{ concept: { type: 'uri', value: 'http://eurovoc.europa.eu/5181' }, name: { value: 'data protection' } }] },
      }),
    })

    const client = new CellarClient()
    const first = await client.resolveEurovocLabel('data protection', 'DEU')
    expect(mockFetch).toHaveBeenCalledTimes(3)

    const second = await client.resolveEurovocLabel('data protection', 'DEU')

    expect(first).toBe('http://eurovoc.europa.eu/5181')
    expect(second).toBe('http://eurovoc.europa.eu/5181')
    // The fallback result was cached.
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('propagates an error from the fallback attempt instead of swallowing it (no catch-all)', async () => {
    // Both local requests return legitimate empty results...
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
    // ...the cross-language fallback fails on every retry.
    mockFetch.mockRejectedValue(new TypeError('fetch failed'))

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.resolveEurovocLabel('something', 'DEU')).rejects.toThrow('fetch failed')
    // 2 misses + 1 initial + 2 retries = 5 calls total.
    expect(mockFetch).toHaveBeenCalledTimes(5)
  })
})

describe('eurovocQuery()', () => {
  it('E7 – label-based query: resolves label first, then queries documents with URI', async () => {
    // First call: resolveEurovocLabel
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [{ concept: { type: 'uri', value: 'http://eurovoc.europa.eu/4424' } }],
        },
      }),
    })

    // Second call: document query with resolved URI
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [{
            work: { type: 'uri', value: 'http://publications.europa.eu/resource/cellar/uuid1' },
            celex: { type: 'literal', value: '32024R1689' },
            title: { type: 'literal', value: 'AI Act' },
            date: { type: 'literal', value: '2024-06-13' },
            resType: { type: 'literal', value: 'REG' },
          }],
        },
      }),
    })

    const client = new CellarClient()
    const results = await client.eurovocQuery('artificial intelligence', 'any', 'ENG', 10)

    expect(results).toHaveLength(1)
    expect(results[0].celex).toBe('32024R1689')

    // Should have made 2 fetch calls: label resolution + document query
    expect(mockFetch).toHaveBeenCalledTimes(2)

    // Second call (document query) should use the resolved URI, not the label
    const docQuery = mockFetch.mock.calls[1][1].body as string
    expect(docQuery).toContain('http://eurovoc.europa.eu/4424')
    expect(docQuery).not.toContain('artificial intelligence')
  })

  it('URI-based query: skips label resolution, queries documents directly', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [{
            work: { type: 'uri', value: 'http://publications.europa.eu/resource/cellar/uuid1' },
            celex: { type: 'literal', value: '32024R1689' },
            title: { type: 'literal', value: 'AI Act' },
            date: { type: 'literal', value: '2024-06-13' },
            resType: { type: 'literal', value: 'REG' },
          }],
        },
      }),
    })

    const client = new CellarClient()
    const results = await client.eurovocQuery('http://eurovoc.europa.eu/4424', 'any', 'ENG', 10)

    expect(results).toHaveLength(1)
    // Should have made only 1 fetch call (no label resolution needed)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('E8 – returns empty array when label resolves to no concept in either the request language or the fallback (non-existent label)', async () => {
    // All three label lookups miss.
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })

    const client = new CellarClient()
    const results = await client.eurovocQuery('xyznonexistent123', 'any', 'DEU', 10)

    expect(results).toEqual([])
    // Should have made only 3 label-resolution calls, no document query
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })
})

describe('buildEurovocQuery() – URI validation', () => {
  it('throws on URI with angle brackets', () => {
    const client = new CellarClient()
    expect(() => client.buildEurovocQuery('<malicious>', 'any', 'DEU', 10))
      .toThrow(/invalid/i)
  })

  it('throws on URI with spaces', () => {
    const client = new CellarClient()
    expect(() => client.buildEurovocQuery('http://example.com/has space', 'any', 'DEU', 10))
      .toThrow(/invalid/i)
  })
})

// ===========================================================================
// resolveEurovocLabel() caching (Task 6)
// ===========================================================================
describe('resolveEurovocLabel() caching', () => {
  function mockConceptResponse(uri: string) {
    return {
      ok: true,
      json: async () => ({
        results: { bindings: [{ concept: { type: 'uri', value: uri } }] },
      }),
    }
  }

  function mockEmptyResponse() {
    return { ok: true, json: async () => ({ results: { bindings: [] } }) }
  }

  it('CACHE-E1 – caches a successful resolution: two identical calls hit fetch once', async () => {
    mockFetch.mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/4424'))

    const client = new CellarClient()
    const first = await client.resolveEurovocLabel('artificial intelligence', 'ENG')
    const second = await client.resolveEurovocLabel('artificial intelligence', 'ENG')

    expect(first).toBe('http://eurovoc.europa.eu/4424')
    expect(second).toBe('http://eurovoc.europa.eu/4424')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CACHE-E2 – cache key is case-insensitive on the label', async () => {
    mockFetch.mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/4424'))

    const client = new CellarClient()
    await client.resolveEurovocLabel('Artificial Intelligence', 'ENG')
    await client.resolveEurovocLabel('artificial intelligence', 'ENG')
    await client.resolveEurovocLabel('ARTIFICIAL INTELLIGENCE', 'ENG')

    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CACHE-E3 – caches a legitimate `null` ("not found") result: second call does not hit fetch', async () => {
    // Both the request-language attempt and the cross-language fallback come up empty.
    mockFetch.mockImplementation(async () => mockEmptyResponse())

    const client = new CellarClient()
    const first = await client.resolveEurovocLabel('xyznonexistent', 'DEU')
    const second = await client.resolveEurovocLabel('xyznonexistent', 'DEU')

    expect(first).toBeNull()
    expect(second).toBeNull()
    // 3 calls for the first (request-language + fallback) attempt, 0 more for the cached repeat.
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('CACHE-E4 – does NOT cache an error: the second call retries against fetch', async () => {
    // Persistent rejection so all 3 retry attempts (not just the first) fail.
    mockFetch.mockRejectedValue(new TypeError('fetch failed'))

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.resolveEurovocLabel('something', 'DEU')).rejects.toThrow('fetch failed')
    // 1 initial + 2 retries = 3 calls for the first (failed) attempt
    expect(mockFetch).toHaveBeenCalledTimes(3)

    mockFetch.mockReset()
    mockFetch.mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/9999'))
    const second = await client.resolveEurovocLabel('something', 'DEU')

    expect(second).toBe('http://eurovoc.europa.eu/9999')
    // mockReset() above cleared the call count too — a single successful
    // fetch call here proves the prior error was not served from cache.
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CACHE-E5 – a different language produces a different cache entry', async () => {
    mockFetch
      .mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/4424'))
      .mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/5555'))

    const client = new CellarClient()
    await client.resolveEurovocLabel('protection', 'DEU')
    await client.resolveEurovocLabel('protection', 'ENG')

    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('CACHE-E6 – expires after the injected clock advances past the 24h TTL', async () => {
    let now = 0
    mockFetch
      .mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/4424'))
      .mockResolvedValueOnce(mockConceptResponse('http://eurovoc.europa.eu/4424'))

    const client = new CellarClient({ now: () => now })
    await client.resolveEurovocLabel('artificial intelligence', 'ENG')

    now += 24 * 60 * 60 * 1000 // exactly 24h later — TTL boundary, must be expired
    await client.resolveEurovocLabel('artificial intelligence', 'ENG')

    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})

describe('EuroVoc identifiers and multi-type works', () => {
  it('uses the canonical HTTP URI and groups before LIMIT, binding only the requested type', () => {
    const query = new CellarClient().buildEurovocQuery(
      'https://eurovoc.europa.eu/c_123abc',
      'REG',
      'ENG',
      2,
    )
    expect(query).toContain('<http://eurovoc.europa.eu/c_123abc>')
    expect(query).toContain('(MAX(STR(?dateRaw)) AS ?date)')
    expect(query).toContain('BIND("REG" AS ?resType')
    expect(query).not.toContain('?resTypeUri')
    expect(query).toMatch(/GROUP BY \?celex[\s\S]*LIMIT 2/)
  })

  it('deduplicates CELEX rows and keeps the newest first even on an unordered response', async () => {
    const row = (celex: string, date: string, type: string) => ({
      celex: { value: celex },
      title: { value: celex },
      date: { value: date },
      resType: { value: type },
    })
    mockFetch.mockResolvedValueOnce(
      Response.json({
        results: {
          bindings: [
            row('A', '2020-01-01', 'DIR'),
            row('B', '2021-01-01', 'REG'),
            row('B', '2021-01-01', 'REG_IMPL'),
          ],
        },
      }),
    )
    const hits = await new CellarClient().eurovocQuery(
      'https://eurovoc.europa.eu/3030',
      'any',
      'ENG',
      2,
    )
    expect(hits.map((hit) => hit.celex)).toEqual(['B', 'A'])
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('treats a label starting with http as text', async () => {
    mockFetch
      .mockResolvedValueOnce(
        Response.json({
          results: { bindings: [{ concept: { value: 'http://eurovoc.europa.eu/3030' } }] },
        }),
      )
      .mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    await new CellarClient().eurovocQuery('http protocol', 'REG', 'ENG', 10)
    expect(mockFetch.mock.calls[0][1].body).toContain('"http protocol"@en')
  })
})

describe('EuroVoc concept resolution through MCP', () => {
  const binding = (id: string, label: string) => ({
    concept: { value: 'http://eurovoc.europa.eu/' + id },
    name: { value: label },
    label: { value: label },
  })

  it('does not present an unlabelled fallback row as an exact match', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
      .mockResolvedValueOnce(Response.json({ results: { bindings: [{ concept: { value: 'http://eurovoc.europa.eu/5172' } }] } }))
    expect(await new CellarClient().resolveEurovocConcept('AI', 'ENG')).toBeNull()
  })

  it('keeps a unique partial label and isolates it from cache mutations', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
      .mockResolvedValueOnce(Response.json({ results: { bindings: [binding('3030', 'artificial intelligence')] } }))
    const client = new CellarClient()
    const first = await client.resolveEurovocConcept('artificial intell', 'ENG')
    expect(first?.match).toBe('substring')
    first!.label = 'changed'
    expect(await client.resolveEurovocConcept('ARTIFICIAL INTELL', 'ENG')).toEqual({
      uri: 'http://eurovoc.europa.eu/3030', label: 'artificial intelligence', match: 'substring',
    })
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('groups Regionalpolitik by concept before limiting cross-language candidates', async () => {
    mockFetch.mockImplementation(async () => Response.json({ results: { bindings: [] } }))
    await new CellarClient().resolveEurovocConcept('Regionalpolitik', 'ENG')
    const query = mockFetch.mock.calls[2][1].body as string
    // Both "Regionalpolitik" and "regionalpolitik" refer to concept 2515.
    expect(query).toMatch(/GROUP BY\s+\?concept\s+(?:ORDER BY[\s\S]*?)?LIMIT 2\b/i)
  })

  it('prefers a complete cross-language label to a longer partial match', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
      .mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
      .mockResolvedValueOnce(Response.json({ results: { bindings: [
        binding('5181', 'data protection'), binding('7927', 'European Data Protection Supervisor'),
      ] } }))
    expect(await new CellarClient().resolveEurovocConcept('Data Protection', 'DEU')).toEqual({
      uri: 'http://eurovoc.europa.eu/5181', label: 'data protection', match: 'cross_language_exact',
    })
  })

  it('declines tied exact concepts and accepts exact short labels', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [binding('1', 'ABC'), binding('2', 'ABC')] } }))
      .mockResolvedValueOnce(Response.json({ results: { bindings: [binding('1', 'ABC')] } }))
    expect(await new CellarClient().resolveEurovocConcept('ABC', 'ENG')).toBeNull()
    expect(await new CellarClient().resolveEurovocConcept('ABC', 'ENG')).toMatchObject({ match: 'exact', label: 'ABC' })
  })

  it('keeps a direct URI without a preferred label in the requested language', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    expect(await new CellarClient().resolveEurovocConcept('https://eurovoc.europa.eu/123', 'ENG')).toEqual({
      uri: 'http://eurovoc.europa.eu/123', label: null, match: 'uri',
    })
  })

  async function search(concept: string) {
    const server = createServer()
    const client = new Client({ name: 'test-client', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(b)
    await client.connect(a)
    try {
      return await client.callTool({ name: 'eurlex_by_eurovoc', arguments: { concept, language: 'ENG', limit: 3 } })
    } finally {
      await client.close()
      await server.close()
    }
  }

  it('does not silently search AIDS for AI, even if it is the only substring returned', async () => {
    mockFetch.mockImplementation(async (_, init) => Response.json({
      results: { bindings: init.body.includes('CONTAINS') ? [binding('5172', 'AIDS')] : [] },
    }))
    const result = await search('AI')
    expect(mockFetch.mock.calls.some(([, init]) => init.body.includes('work_is_about_concept_eurovoc'))).toBe(false)
    expect(result.structuredContent).toEqual({ results: [], total: 0 })
    expect(result.content).toEqual([expect.objectContaining({ text: expect.stringMatching(/full.*label|more specific/i) })])
  })

  it('asks for clarification if multiple partial labels match', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
      .mockImplementation(async () => Response.json({ results: {
        bindings: [binding('5181', 'data protection'), binding('7927', 'European Data Protection Supervisor')],
      } }))
    const result = await search('protection')
    expect(result.structuredContent).toEqual({ results: [], total: 0 })
    expect(mockFetch.mock.calls.some(([, init]) => init.body.includes('work_is_about_concept_eurovoc'))).toBe(false)
  })

  it.each([
    ['artificial intelligence', 'exact'],
    ['https://eurovoc.europa.eu/3030', 'uri'],
  ])('reports the selected concept for %s even with no documents', async (input, match) => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [binding('3030', 'artificial intelligence')] } }))
      .mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    const result = await search(input)
    expect(result.structuredContent).toEqual({
      concept: { uri: 'http://eurovoc.europa.eu/3030', label: 'artificial intelligence', match },
      results: [], total: 0,
    })
  })
})
